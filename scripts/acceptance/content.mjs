import assert from 'node:assert/strict'
import { startPilot } from './harness.mjs'
import { authorContentTemplate } from './content-authoring.mjs'

const pilot = await startPilot('content')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ suffix, actors, api, page }) {
  const admin = await page('admin')
  const a = actors.memberA
  const b = actors.memberB
  const observer = actors.viewer
  const spaceName = `内容制作验收 ${suffix}`
  const templateName = `角色及镜头制作 ${suffix}`
  const projectName = `短片制作 ${suffix}`
  await admin.navigate()
  await admin.click('main button', '配置项目模板')
  await admin.click('button', '新建空间')
  await admin.field('空间名称', spaceName)
  await admin.click('button', '创建空间')
  await admin.hasText(`${spaceName}的项目模板`)
  const space = (await api('GET', '/spaces')).items.find(item => item.name === spaceName)
  assert.ok(space)
  const originalSpace = await api('GET', `/spaces/${space.id}/configuration/draft`)
  assert.deepEqual(originalSpace.types, [])
  for (const id of [a, b, observer]) {
    await api('PUT', `/spaces/${space.id}/members/${id}`, { role: 'member' })
  }

  await admin.click('button', '新建模板')
  await admin.field('模板名称', templateName)
  await admin.click('button', '创建模板草稿')
  await admin.hasText(`编辑模板草稿 · ${templateName}`)
  const template = (await api('GET', '/templates/drafts')).items.find(item => item.name === templateName)
  assert.ok(template?.independentDefinitions)
  const draftPath = `/templates/${template.id}/draft`
  const blank = await api('GET', draftPath)
  for (const section of ['types', 'fields', 'relations', 'rollups', 'workflows', 'roles', 'forms']) {
    assert.equal(blank.definition[section]?.length ?? 0, 0, `Blank template contains ${section}`)
  }
  for (const section of ['modules', 'taskTemplates', 'automationTemplates']) {
    assert.equal(blank.configuration[section]?.length ?? 0, 0, `Blank template contains ${section}`)
  }
  assert.deepEqual(blank.sharedViews, [])
  await authorContentTemplate(admin)
  async function openTemplateDraft() {
    await admin.navigate()
    await admin.click('aside button', '项目模板')
    await admin.pick('当前空间', spaceName)
    await admin.buttonByName(`编辑草稿 ${templateName}`)
  }
  async function publishDraft(revision) {
    await admin.click('button', '发布预检')
    await admin.hasText('发布预检通过')
    await admin.click('button', '发布模板')
    await admin.click('button', '确认发布')
    await admin.hasText(`已发布「${templateName}」版本 ${revision}`)
  }
  await admin.field('模板说明', '镜头按分类关联角色和道具，资产按制作角色分配工序。')
  await admin.click('button', '保存草稿')
  await admin.hasText('已保存草稿修订')
  const authored = await api('GET', draftPath)
  const definitions = authored.definition
  const ids = (items, names, label = 'name') => names.map(name => {
    const item = items.find(item => item[label] === name)
    assert.ok(item, `Missing authored ${name}`)
    return item.id
  })
  const [assetType, shotType, modelType, rigType] = ids(definitions.types, ['资产', '镜头', '建模任务', '绑定任务'])
  const [category, review, privateAsset, cost] = ids(definitions.fields, ['资产分类', '评审意见', '保密资产', '制作报价'])
  const [character, prop] = ids(definitions.fields.find(({ id }) => id === category).options, ['角色', '道具'], 'label')
  const [modelerRole, riggerRole, coordinatorRole, qaRole] = ids(definitions.roles, ['建模负责人', '绑定负责人', '制作统筹', '终审人'])
  const [castRelation, propsRelation] = ids(definitions.relations, ['出场角色', '使用道具'])
  const [castSize, castCost] = ids(definitions.rollups, ['出场角色数', '出场角色报价合计'])
  const { nodes, inProgressStatusId, completedStatusId } = definitions.workflows[0].nodeFlow
  const [startNode, meshNode, rigNode, signoffNode] = ids(nodes,
    ['启动制作', '检查模型', '检查绑定', '连贯终审'])
  assert.equal(authored.configuration.modules[0].typeId, shotType)
  assert.equal(authored.configuration.taskTemplates[0].parentTypeId, assetType)
  console.log('content: administrator authored the asset, shot and task definitions from blank in the browser')

  await publishDraft(1)
  await admin.click('button', '按此版本新建项目')
  await admin.field('项目名称', projectName)
  await admin.click('button', '建项预检')
  await admin.click('button', '创建项目')
  await admin.waitFor(name => [...document.querySelectorAll('input')].some(input => input.value === name &&
    [...(input.labels ?? [])].some(label => label.innerText.trim() === '当前项目')), projectName)
  const project = (await api('GET', '/projects')).items.find(item => item.name === projectName)
  assert.ok(project)
  assert.equal(project.templateRevision, 1)
  const projectPath = `/projects/${project.id}`
  assert.deepEqual((await api('GET', `/spaces/${space.id}/configuration/draft`)).types, [])
  for (const id of [a, b, observer]) {
    await api('PUT', `${projectPath}/members/${id}`, { role: id === observer ? 'viewer' : 'editor' })
  }
  // Keep the authoring tab in the foreground while its panels animate.
  const modeler = await page('memberA')
  const reviewer = await page('memberB')
  const viewer = await page('viewer')
  const makeAsset = (title, kind, restricted = false, quote) => api('POST', `${projectPath}/records`, {
    typeId: assetType, title, values: { [category]: kind, [privateAsset]: restricted, ...(quote === undefined ? {} : { [cost]: quote }) },
    roleAssignments: { [modelerRole]: [a, b], [riggerRole]: [a], [coordinatorRole]: [a], [qaRole]: [a, b] },
  })
  const alan = await makeAsset('阿岚', character, false, Number.MAX_SAFE_INTEGER)
  const ahe = await makeAsset('阿禾', character, true, 2.3)
  const lamp = await makeAsset('油灯', prop)
  const recordPath = item => `${projectPath}/records/${item.id}`
  const flow = (item, role = 'admin') => api('GET', `${recordPath(item)}/node-flow`, undefined, { role })
  const records = (role = 'admin') => api('POST', `${projectPath}/records:query`, {}, { role })
  const loadProject = async browser => {
    await browser.navigate()
    await browser.pick('当前项目', projectName)
  }
  const openItem = async (browser, title) => {
    await loadProject(browser)
    await browser.buttonByName(`打开 ${title}`)
  }
  const openNodes = async (browser, title) => {
    await openItem(browser, title)
    await browser.click('label', '节点流程')
  }

  await loadProject(modeler)
  await modeler.click('button', '新建工作项')
  await modeler.pick('工作项类型', '镜头', false, '[role="dialog"]')
  await modeler.field('名称', 'SH010', '[role="dialog"]')
  for (const [index, name, asset] of [[1, '出场角色', alan], [2, '出场角色', ahe], [3, '使用道具', lamp]]) {
    await modeler.click('button', '添加创建时关联')
    await modeler.pick(`关联方向 ${index}`, `${name} · 资产`)
    await modeler.pick(`关联工作项 ${index}`, asset.title)
  }
  await modeler.click('[role="dialog"] button', '创建')
  await modeler.hasText('SH010')
  const shot = (await records('memberA')).items.find(item => item.title === 'SH010')
  assert.ok(shot)
  const links = await api('GET', `${recordPath(shot)}/links`, undefined, { role: 'memberA' })
  assert.deepEqual(links.items.filter(link => link.relationId === castRelation).map(link => link.record.title).sort(), ['阿岚', '阿禾'].sort())
  assert.deepEqual(links.items.filter(link => link.relationId === propsRelation).map(link => link.record.title), ['油灯'])
  const rollups = await api('GET', `${recordPath(shot)}/rollups`, undefined, { role: 'memberA' })
  assert.equal(rollups.items.find(item => item.id === castSize).value, 2)
  assert.equal(rollups.items.find(item => item.id === castCost).exactValue, '9007199254740993.3')
  const observerRollups = await api('GET', `${recordPath(shot)}/rollups`, undefined, { role: 'viewer' })
  assert.equal(observerRollups.items.find(item => item.id === castSize).value, 1)
  assert.equal(observerRollups.items.find(item => item.id === castCost).exactValue, '9007199254740991')
  const observerLinks = await api('GET', `${recordPath(shot)}/links`, undefined, { role: 'viewer' })
  assert.deepEqual(observerLinks.items.filter(link => link.relationId === castRelation).map(link => link.record.title), ['阿岚'])
  await api('GET', recordPath(ahe), undefined, { role: 'viewer', status: 404 })
  const expectRollup = (browser, name, value) => browser.waitFor((name, value) =>
    [...document.querySelectorAll('section[aria-label="关联汇总"] dt')].some(label =>
      label.innerText === name && label.nextElementSibling?.innerText === value), name, value)
  for (const [browser, count, cost] of [[modeler, '2', '9007199254740993.3'], [viewer, '1', '9007199254740991']]) {
    await openItem(browser, shot.title)
    await expectRollup(browser, '出场角色数', count)
    await expectRollup(browser, '出场角色报价合计', cost)
  }
  await api('PATCH', recordPath(ahe), { revision: ahe.revision, values: { [cost]: 3.3 } })
  await modeler.click('section[aria-label="关联汇总"] button', '刷新汇总')
  await expectRollup(modeler, '出场角色报价合计', '9007199254740994.3')
  const beforeFailure = await records()
  const rejected = await api('POST', `${projectPath}/records`, {
    title: '错误地把油灯选为角色', typeId: shotType,
    initialLinks: [{ relationId: castRelation, direction: 'forward', recordId: lamp.id }],
  }, { role: 'memberA', status: 400 })
  assert.equal(rejected.code, 'invalid_link_category')
  assert.deepEqual(await records(), beforeFailure)

  await openItem(modeler, alan.title)
  await modeler.click('button', '套用任务模板')
  await modeler.click('[role="dialog"] button', '套用模板')
  await modeler.hasText('已关联 2 项模板子任务')
  const generated = (await records()).items.filter(item => item.typeId === modelType || item.typeId === rigType)
  assert.equal(generated.length, 2)
  const [model, rig] = await Promise.all([modelType, rigType].map(type => api('GET', recordPath(generated.find(item => item.typeId === type)))))
  assert.deepEqual(model.assigneeIds.toSorted(), [a, b].toSorted())
  assert.deepEqual(rig.assigneeIds, [a])
  assert.equal(model.ownerId, alan.id)
  assert.equal(rig.ownerId, alan.id)
  assert.deepEqual(rig.predecessorIds, [model.id])
  assert.equal((await api('GET', `${recordPath(model)}/links`)).items[0].record.id, alan.id)
  await api('GET', recordPath(rig), undefined, { role: 'memberB', status: 404 })
  await api('GET', recordPath(model), undefined, { role: 'viewer', status: 404 })
  await loadProject(viewer)
  await viewer.waitFor(() => [...document.querySelectorAll('button')].some(button => button.getAttribute('aria-label') === '打开 阿岚'))
  assert.equal(await viewer.evaluate(() => [...document.querySelectorAll('button')].some(button =>
    button.getAttribute('aria-label') === '打开 阿岚建模' || button.innerText.trim() === '新建工作项')), false)

  const confirm = async (browser, node, value) => {
    await browser.buttonByName(`确认节点 ${node}`)
    if (value) await browser.field('评审意见', value, '.mantine-Modal-content[role="dialog"]')
    await browser.click('[role="dialog"] button', '提交确认')
    await browser.waitFor(() => ![...document.querySelectorAll('[role="dialog"] button')]
      .some(button => button.getClientRects().length && button.innerText.trim() === '提交确认'))
  }
  await openNodes(modeler, alan.title)
  await confirm(modeler, '启动制作')
  assert.deepEqual((await flow(alan)).nodes.filter(node => node.state === 'active').map(node => node.nodeId).sort(), [meshNode, rigNode].sort())
  await confirm(modeler, '检查模型')
  assert.equal((await flow(alan)).nodes.find(node => node.nodeId === signoffNode).state, 'inactive')
  await openNodes(reviewer, alan.title)
  await confirm(reviewer, '检查绑定')
  const signing = await flow(alan)
  const signoff = signing.nodes.find(node => node.nodeId === signoffNode)
  assert.equal(signoff.state, 'active')
  await viewer.buttonByName('打开 阿岚')
  await viewer.click('label', '节点流程')
  await viewer.hasText('连贯终审')
  assert.equal(await viewer.evaluate(() => !!document.querySelector('[aria-label="确认节点 连贯终审"]')), false)
  await api('POST', `${recordPath(alan)}/node-flow/nodes/${signoffNode}:act`, {
    revision: signing.revision, attempt: signoff.attempt, action: 'confirm',
  }, { role: 'viewer', status: 403 })
  assert.equal((await flow(alan)).revision, signing.revision)

  await openTemplateDraft()
  await admin.click('[aria-label="模板业务定义"] [role="tab"]', '工作流管理')
  await admin.buttonByName('编辑节点 启动制作')
  await admin.field('节点名称', '新版启动制作')
  await admin.click('button', '保存草稿')
  await admin.hasText('已保存草稿修订')
  await publishDraft(2)
  await loadProject(admin)
  await admin.click('aside button', '项目设置')
  await admin.click('button', '升级项目模板')
  await admin.pick('目标模板版本', '版本 2')
  await admin.click('button', '预览升级')
  await admin.hasText('预览通过，可以升级所选配置。')
  await admin.click('button', '确认升级')
  await admin.hasText('采用模板定义版本 2')
  const newAsset = await makeAsset('下一版新资产', character)
  assert.equal((await flow(newAsset)).definitionSource.templateRevision, 2)
  assert.equal((await flow(newAsset)).nodeFlow.nodes.find(node => node.id === startNode).name, '新版启动制作')
  assert.equal((await flow(alan)).definitionSource.templateRevision, 1)
  assert.equal((await flow(alan)).nodeFlow.nodes.find(node => node.id === startNode).name, '启动制作')
  const historicalInput = { name: `短片历史复用 ${suffix}`, spaceId: space.id, templateId: template.id, templateRevision: 1 }
  const historicalPreview = await api('POST', '/projects:preview', historicalInput)
  const historicalProject = await api('POST', '/projects', { ...historicalInput, previewHash: historicalPreview.previewHash })
  assert.equal((await api('GET', `/projects/${historicalProject.id}/configuration`)).definitionSource.templateRevision, 1)
  assert.deepEqual((await api('POST', `/projects/${historicalProject.id}/records:query`, {})).items, [])

  await openNodes(modeler, alan.title)
  await confirm(modeler, '连贯终审')
  const firstVote = await flow(alan)
  const waiting = firstVote.nodes.find(node => node.nodeId === signoffNode)
  assert.deepEqual(waiting.confirmedMemberIds, [a])
  assert.equal(firstVote.status, inProgressStatusId)
  const historyBeforeRejection = await api('GET', `${recordPath(alan)}/history`)
  const missingForm = await api('POST', `${recordPath(alan)}/node-flow/nodes/${signoffNode}:act`, {
    revision: firstVote.revision, attempt: waiting.attempt, action: 'confirm',
  }, { role: 'memberB', status: 400 })
  assert.equal(missingForm.code, 'transition_required_field')
  assert.deepEqual(await flow(alan), firstVote)
  assert.deepEqual(await api('GET', `${recordPath(alan)}/history`), historyBeforeRejection)
  await openNodes(reviewer, alan.title)
  await confirm(reviewer, '连贯终审', '角色与绑定可交付')
  const complete = await flow(alan)
  assert.equal(complete.status, completedStatusId)
  assert.equal(complete.definitionSource.templateRevision, 1)
  assert.equal((await api('GET', recordPath(alan))).values[review], '角色与绑定可交付')
  const history = await api('GET', `${recordPath(alan)}/history`)
  assert.ok(history.items.some(entry => entry.type === 'work_item.node_confirmed' && entry.actor.id === a))
  assert.ok(history.items.some(entry => entry.type === 'work_item.node_completed' && entry.actor.id === b))
  await verifyProductionDeliveryView({ suffix, actors, api, modeler })
  for (const browser of [admin, modeler, reviewer, viewer]) browser.assertHealthy()
  console.log('content: scoped rollups, classified links, role-assigned tasks, parallel review, V1 continuity and mixed-space asset delivery query verified')
}

async function verifyProductionDeliveryView({ suffix, actors, api, modeler }) {
  const viewName = '资产工序与交付评审'
  const view = { id: 'asset-delivery', name: viewName, sources: [
    { id: 'tasks', name: '制作工序', relationId: 'asset-tasks', direction: 'outbound' },
    { id: 'reviews', name: '交付评审', crossSpaceFieldId: 'delivery-reviews',
      crossSpaceFilter: { fieldKey: 'include-in-delivery', fieldKind: 'boolean', operator: 'eq', value: true } },
  ], columns: [{ kind: 'title' }, { kind: 'type' }, { kind: 'project' }, { kind: 'aggregate', aggregateFieldId: 'hours' },
    { kind: 'field', id: 'review-notes', name: '内部评审备注', fieldKind: 'text', mappings: [
      { sourceId: 'reviews', fieldKey: 'internal-notes' },
    ] }] }
  const type = (id, name, fieldBindings = []) => ({ id, key: id, name, fieldBindings, roleIds: [], workflowIds: [] })
  const field = (id, key, name, kind) => ({ id, key, name, kind })
  const makeSpace = async (name, definition) => {
    const space = await api('POST', '/spaces', { name: name + ' ' + suffix })
    const path = '/spaces/' + space.id + '/configuration'
    const saved = await api('PUT', path + '/draft', { ...await api('GET', path + '/draft'), ...definition })
    const release = await api('POST', path + ':publish', { draftRevision: saved.revision })
    const input = { spaceId: space.id, name: name + '项目 ' + suffix, spaceReleaseRevision: release.revision }
    const { previewHash } = await api('POST', '/projects:preview', input)
    return { space, project: await api('POST', '/projects', { ...input, previewHash }) }
  }
  const production = await makeSpace('角色资产交付', {
    fields: [field('task-hours', 'task-hours', '制作工时', 'number')],
    aggregateFields: [{ id: 'hours', key: 'planned-hours', name: '预计工时', fieldKind: 'number', mappings: [
      { typeId: 'task', fieldId: 'task-hours' }, { anchorTypeId: 'asset', crossSpaceFieldId: 'delivery-reviews', fieldKey: 'review-hours' },
    ] }],
    types: [{ ...type('asset', '角色资产'), detailFormId: 'asset-detail',
      crossSpaceFields: [{ id: 'delivery-reviews', name: '交付评审', contexts: ['detail'] }] },
    type('task', '制作任务', [{ fieldId: 'task-hours' }])],
    forms: [{ id: 'asset-detail', key: 'asset-detail', name: '角色资产详情', typeId: 'asset', context: 'detail', fields: [],
      detailLayout: { tabs: [{ id: 'delivery', name: '交付情况', relatedViews: [view] }] } }],
    relations: [{ id: 'asset-tasks', name: '制作任务', reverseName: '所属资产', sourceTypeId: 'asset', targetTypeId: 'task' }],
  })
  const quality = await makeSpace('美术制作质检', {
    fields: [field('peer-hours-id', 'review-hours', '预计评审工时', 'number'),
      field('in-delivery-id', 'include-in-delivery', '计入交付', 'boolean'), field('notes-id', 'internal-notes', '内部备注', 'text')],
    roles: [{ id: 'qa', key: 'qa', name: '质检负责人' }],
    types: [{ ...type('review', '交付评审', [{ fieldId: 'peer-hours-id' }, { fieldId: 'in-delivery-id' },
      { fieldId: 'notes-id', readRoleIds: ['qa'] }]), roleIds: ['qa'] }],
  })
  const grant = await api('POST', '/spaces/' + production.space.id + '/cross-space-relations', {
    name: '资产送审', reverseName: '所属送审资产', source: { spaceId: production.space.id, typeId: 'asset' },
    target: { spaceId: quality.space.id, typeId: 'review' },
  })
  const relationPath = '/spaces/' + quality.space.id + '/cross-space-relations/' + grant.id
  const relation = await api('POST', relationPath + ':accept', { expectedRevision: grant.revision })
  const local = '/projects/' + production.project.id
  const peer = '/projects/' + quality.project.id
  await api('PUT', local + '/cross-space-field-bindings', { expectedRevision: 0, bindings: [
    { typeId: 'asset', fieldId: 'delivery-reviews', relationId: relation.id },
  ] })
  await api('PUT', local + '/members/' + actors.memberA, { role: 'editor' })
  await api('PUT', peer + '/members/' + actors.memberA, { role: 'viewer' })
  const asset = await api('POST', local + '/records', { typeId: 'asset', title: '场景角色阿岚' })
  const task = await api('POST', local + '/records', { typeId: 'task', title: '模型交付整改', values: { 'task-hours': 8.5 } })
  const laterTask = await api('POST', local + '/records', { typeId: 'task', title: '贴图打包补充', values: { 'task-hours': 18 } })
  for (const item of [task, laterTask]) await api('POST', local + '/links', { relationId: 'asset-tasks', sourceId: asset.id, targetId: item.id })
  const sourceRecord = local + '/records/' + asset.id
  const createReview = async (title, visible, hours) => {
    const record = await api('POST', peer + '/records', { typeId: 'review', title,
      values: { 'peer-hours-id': hours, 'in-delivery-id': visible, 'notes-id': '审核组专用信息' } })
    await api('POST', sourceRecord + '/cross-space-links', { relationId: relation.id,
      targetProjectId: quality.project.id, targetRecordId: record.id })
    return record
  }
  const review = await createReview('模型交付验收', true, 8.5)
  const internalReview = await createReview('交付前内部试评', false, 0.5)
  const url = sourceRecord + '/related-views/' + view.id + ':query'
  const operations = { filter: { fieldId: 'hours', operator: 'lt', value: 10 }, groupColumnId: 'hours', limit: 1 }
  const first = await api('POST', url, operations, { role: 'memberA' })
  const second = await api('POST', url, { ...operations, cursor: first.nextCursor }, { role: 'memberA' })
  assert.equal(first.items[0].recordId, review.id)
  assert.ok(first.nextCursor)
  assert.equal(second.items[0].recordId, task.id)
  assert.equal(first.items[0].groupKey, second.items[0].groupKey)
  assert.equal(second.nextCursor, undefined)
  assert.ok(!first.operationColumns.some(({ id }) => id === 'review-notes'))
  assert.ok(!JSON.stringify(first).includes('审核组专用信息'))
  assert.ok(![...first.items, ...second.items].some(({ recordId }) => recordId === internalReview.id))

  await modeler.navigate()
  await modeler.pick('当前项目', production.project.name)
  await modeler.buttonByName('打开 ' + asset.title)
  const widget = `section[aria-label="${viewName}"]`
  await modeler.waitFor((scope, titles) => {
    const contents = document.querySelector(scope)?.innerText
    return contents && titles.every((title) => contents.includes(title)) && !contents.includes('交付前内部试评')
  }, widget, [task.title, review.title])
  const dialog = '.mantine-Modal-content[role="dialog"]'
  await modeler.click(widget + ' button', '筛选、排序与分组')
  await modeler.pick('分组字段', '预计工时', false, dialog)
  await modeler.click(dialog + ' button', '添加筛选条件')
  await modeler.pick('筛选字段', '预计工时', false, dialog)
  await modeler.pick('运算符', '小于', false, dialog)
  await modeler.field('比较值', '10', dialog)
  await modeler.click(dialog + ' button', '应用')
  await modeler.waitFor((scope, titles, excluded) => {
    const table = document.querySelector(scope)
    const heading = table?.querySelector('th[scope="rowgroup"]')
    const rows = heading?.closest('tbody')?.querySelectorAll('td button')
    return heading?.textContent.trim() === '8.5' && rows?.length === 2 &&
      titles.every((title) => [...rows].some((row) => row.textContent.trim() === title)) && !table.innerText.includes(excluded)
  }, widget, [task.title, review.title], laterTask.title)
  await api('DELETE', peer + '/members/' + actors.memberA)
  const withdrawn = await api('POST', url, { ...operations, cursor: first.nextCursor }, { role: 'memberA', status: 409 })
  assert.equal(withdrawn.code, 'stale_query_cursor')
  assert.deepEqual((await api('POST', url, operations, { role: 'memberA' })).items.map(({ recordId }) => recordId), [task.id])
  await modeler.click(widget + ' button', '重置查询')
  await modeler.waitFor((scope, local, removed) => {
    const contents = document.querySelector(scope)?.innerText
    return contents?.includes(local) && !contents.includes(removed)
  }, widget, laterTask.title, review.title)
}
