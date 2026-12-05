import assert from 'node:assert/strict'
import { startPilot } from './harness.mjs'

const uuidV7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

const kind = (id, name, workflow, fieldBindings = [], isTask = false) => ({
  id, key: id, name, workflowIds: [workflow], defaultWorkflowId: workflow, fieldBindings, roleIds: [], isTask,
})
const workflow = (id, name) => ({
  id, key: id, name, initialStatusId: 'todo', statuses: [{ id: 'todo', name: '待开始', category: 'todo' }], transitions: [],
})

const pilot = await startPilot('template-import')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ suffix, api, page }) {
  const alphaSpace = await api('POST', '/spaces', { name: `资产来源 ${suffix}` })
  const targetSpace = await api('POST', '/spaces', { name: `联合交付 ${suffix}` })
  const alphaName = `资产模板 ${suffix}`
  const betaName = `交付模板 ${suffix}`
  const targetName = `组合模板 ${suffix}`

  async function createSource(space, name, definitions, configuration) {
    const template = await api('POST', '/templates', {
      spaceId: space.id, name, draftOnly: true,
    })
    const path = `/templates/${template.id}/draft`
    const blank = await api('GET', path)
    const draft = await api('PUT', path, {
      name, draftRevision: blank.draftRevision,
      definition: { ...blank.definition, ...definitions }, ...configuration,
    })
    const release = await api('POST', path + ':publish', { draftRevision: draft.draftRevision })
    assert.equal(release.revision, 1)
    return { ...template, draft, path }
  }

  const alpha = await createSource(alphaSpace, alphaName, {
    types: [kind('asset', '资产', 'asset-track', [{ fieldId: 'score' }])],
    fields: [{ id: 'score', key: 'score', name: '评分', kind: 'number' }],
    workflows: [workflow('asset-track', '资产流程')],
  }, {
    modules: [{ id: 'assets-module', name: '资产清单', typeId: 'asset', defaultViewId: 'assets-view' }],
    sharedViews: [{ sourceId: 'assets-view', typeId: 'asset', name: '待制作资产', visibility: 'shared', mode: 'list', statusId: 'todo', columns: ['score'], descending: false }],
  })
  const alphaSecond = await api('PUT', alpha.path, {
    name: alphaName, draftRevision: alpha.draft.draftRevision,
    definition: {
      ...alpha.draft.definition,
      types: [{ ...alpha.draft.definition.types[0], name: '新版资产' }],
    },
  })
  assert.equal((await api('POST', alpha.path + ':publish', { draftRevision: alphaSecond.draftRevision })).revision, 2)

  const numbering = [{ id: 'delivery-series', prefix: 'DLV', typeIds: ['delivery', 'delivery-task'] }]
  const beta = await createSource(targetSpace, betaName, {
    types: [
      kind('delivery', '交付单', 'delivery-track', [{ fieldId: 'score' }]),
      kind('delivery-task', '交付任务', 'delivery-track', [{ fieldId: 'score' }], true),
    ],
    fields: [{ id: 'score', key: 'score', name: '评分', kind: 'text' }],
    workflows: [workflow('delivery-track', '交付流程')],
    relations: [{ id: 'delivery-tasks', name: '交付任务关联', reverseName: '所属交付单', sourceTypeId: 'delivery', targetTypeId: 'delivery-task' }],
  }, {
    recordNumberSeries: numbering,
    taskTemplates: [{ id: 'delivery-pack', name: '交付工序', parentTypeId: 'delivery', items: [{
      id: 'deliver', title: '提交交付件', typeId: 'delivery-task', values: { score: '待验收' },
      initialLinks: [{ relationId: 'delivery-tasks', direction: 'reverse' }],
    }] }],
    automationTemplates: [{ id: 'auto-delivery', name: '自动标记交付', trigger: { eventType: 'work_item.created', typeId: 'delivery' },
      conditions: [{ fieldId: 'score', equals: '通过' }], action: { kind: 'set_fields', values: { score: '通过审核' } } }],
  })

  const admin = await page('admin')
  await admin.navigate()
  await admin.click('main button', '配置项目模板')
  await admin.pick('当前空间', targetSpace.name)
  await admin.click('button', '新建模板')
  await admin.field('模板名称', targetName)
  await admin.click('button', '创建模板草稿')
  await admin.hasText(`编辑模板草稿 · ${targetName}`)
  const target = (await api('GET', '/templates/drafts')).items.find(item => item.name === targetName)
  assert.ok(target)
  const draftPath = `/templates/${target.id}/draft`

  await admin.field('模板说明', '从指定版本引入资产与交付配置。')
  await admin.waitFor(() => [...document.querySelectorAll('button')].some(button =>
    button.getClientRects().length && button.innerText.trim() === '从已发布模板导入' && button.disabled))
  await admin.click('button', '保存草稿')
  await admin.hasText('已保存草稿修订')
  const before = await api('GET', draftPath)
  assert.deepEqual(before.definition.types, [])

  async function chooseSource(space, name, revision) {
    await admin.click('button', '从已发布模板导入')
    await admin.hasText('导入配置到模板草稿')
    await admin.pick('来源空间', space.name)
    await admin.pick('来源模板', name)
    await admin.pick('来源模板版本', `版本 ${revision}`, true)
  }
  const chooseComponent = (name, prefix = false) => admin.pick('模板配置项', name, prefix)
  const preview = () => admin.click('button', '预览导入')
  const confirm = () => admin.click('button', '写入模板草稿')
  const waitForRevision = async revision => {
    await admin.waitFor(() => ![...document.querySelectorAll('[role="dialog"]')].some(dialog =>
      dialog.getClientRects().length && dialog.innerText.includes('导入配置到模板草稿')))
    const current = await api('GET', draftPath)
    assert.equal(current.draftRevision, revision)
    return current
  }

  await chooseSource(alphaSpace, alphaName, 2)
  await chooseComponent('资产清单', true)
  await preview()
  await admin.hasText('新版资产')
  await admin.pick('来源模板版本', '版本 1', true)
  await admin.waitFor(() => [...document.querySelectorAll('button')].some(button =>
    button.getClientRects().length && button.innerText.trim() === '写入模板草稿' && button.disabled))
  await chooseComponent('资产清单', true)
  await preview()
  await admin.hasText('待制作资产')
  assert.equal((await api('GET', draftPath)).draftRevision, before.draftRevision)
  await confirm()
  const first = await waitForRevision(before.draftRevision + 1)
  assert.deepEqual(first.definition.types.map(item => item.name), ['资产'])
  assert.equal(first.configuration.modules[0].defaultViewId, first.sharedViews[0].sourceId)
  assert.equal(first.sharedViews[0].statusId, 'todo')
  assert.deepEqual(first.sharedViews[0].columns, ['score'])

  await chooseSource(targetSpace, betaName, 1)
  await chooseComponent('交付工序', true)
  await chooseComponent('自动标记交付', true)
  await preview()
  await admin.hasText('评分 的目标名称')
  await admin.waitFor(() => [...document.querySelectorAll('button')].some(button =>
    button.getClientRects().length && button.innerText.trim() === '写入模板草稿' && button.disabled))
  assert.deepEqual(await api('GET', draftPath), first)
  await admin.field('评分 的目标键', 'delivery_score')
  await admin.field('评分 的目标名称', '交付评分')
  await preview()
  await confirm()
  const combined = await waitForRevision(first.draftRevision + 1)
  const field = combined.definition.fields.find(item => item.key === 'delivery_score')
  assert.ok(field)
  assert.deepEqual(combined.definition.types.map(item => item.name).sort(), ['交付任务', '交付单', '资产'].sort())
  assert.equal(combined.definition.fields.find(item => item.id === 'score').kind, 'number')
  assert.equal(combined.definition.types.find(item => item.id === 'delivery').fieldBindings[0].fieldId, field.id)
  assert.equal(combined.configuration.taskTemplates[0].items[0].values[field.id], '待验收')
  assert.equal(combined.configuration.automationTemplates[0].conditions[0].fieldId, field.id)
  assert.equal(combined.configuration.automationTemplates[0].action.values[field.id], '通过审核')
  const betaRelease = await api('GET', `/templates/${beta.id}/releases/1`)
  assert.equal(betaRelease.definition.fields[0].id, 'score')
  assert.deepEqual(betaRelease.configuration.recordNumberSeries, numbering)

  await admin.click('button', '发布预检')
  await admin.hasText('发布预检通过')
  await admin.click('button', '发布模板')
  await admin.click('button', '确认发布')
  await admin.hasText(`已发布「${targetName}」版本 1`)
  const projectInput = {
    name: `组合模板项目 ${suffix}`, spaceId: targetSpace.id, templateId: target.id, templateRevision: 1,
    templateParts: ['modules', 'sharedViews', 'taskTemplates', 'automationTemplates'],
  }
  const projectPreview = await api('POST', '/projects:preview', projectInput)
  assert.equal(projectPreview.canCreate, true)
  const createProject = () => api('POST', '/projects', { ...projectInput, previewHash: projectPreview.previewHash }, {
    headers: { 'Idempotency-Key': `${suffix}-project` },
  })
  const project = await createProject()
  assert.match(project.id, uuidV7)
  assert.equal((await createProject()).id, project.id)
  const config = await api('GET', `/projects/${project.id}/configuration`)
  assert.equal(config.modules[0].typeId, 'asset')
  const views = (await api('GET', `/projects/${project.id}/views`)).items
  assert.equal(views.find(item => item.id === config.modules[0].defaultViewId)?.name, '待制作资产')
  assert.equal(config.taskTemplates[0].items[0].values[field.id], '待验收')
  assert.equal(config.automationTemplates[0].action.values[field.id], '通过审核')
  const projectPath = `/projects/${project.id}`
  const numberedConfig = await api('PUT', `${projectPath}/configuration`, { ...config, recordNumberSeries: numbering })
  assert.deepEqual(numberedConfig.recordNumberSeries, numbering)
  const createDelivery = () => api('POST', `${projectPath}/records`, { typeId: 'delivery', title: '验收交付单' }, {
    headers: { 'Idempotency-Key': `${suffix}-delivery` },
  })
  const delivery = await createDelivery()
  assert.match(delivery.id, uuidV7)
  assert.equal(delivery.displayCode, 'DLV-1')
  const replayedDelivery = await createDelivery()
  assert.equal(replayedDelivery.id, delivery.id)
  assert.equal(replayedDelivery.displayCode, delivery.displayCode)
  const tasks = await api('POST', `${projectPath}/records/${delivery.id}/task-templates/delivery-pack:apply`, {})
  assert.equal(tasks.items.length, 1)
  const [task] = tasks.items
  assert.match(task.id, uuidV7)
  assert.equal(task.displayCode, 'DLV-2')
  assert.equal(task.values[field.id], '待验收')
  const matches = await api('POST', `${projectPath}/records:query`, { displayCode: 'DLV-2' })
  assert.deepEqual(matches.items.map(item => [item.id, item.displayCode]), [[task.id, task.displayCode]])
  await api('POST', `${projectPath}/records:query`, { displayCode: 'DLV-02' }, { status: 400 })
  const links = await api('GET', `${projectPath}/records/${task.id}/links`)
  assert.ok(links.items.some(item => item.relationId === 'delivery-tasks' && item.record.id === delivery.id))
  assert.deepEqual((await api('GET', `${projectPath}/automation-rules`)).items, [])
  admin.assertHealthy()
  console.log('template import: composed two exact source releases in browser, resolved field conflict, validated remapped dependencies and published an adoptable template')
}
