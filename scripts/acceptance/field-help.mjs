import assert from 'node:assert/strict'
import { createProjectWithDefinition, publishProjectDefinition, startPilot } from './harness.mjs'

const pilot = await startPilot('field-help')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ api, actors, page, suffix }) {
  const v1 = '第一版说明：填写来源编号'
  const v2 = '第二版说明：填写验收编号'
  const templateHelp = '模板说明：填写外部追踪编号'
  const secret = '仅复核角色可见的填写说明'
  const detailTitle = '字段填写说明验收工作项'
  const dialog = '[role="dialog"]'
  const space = await api('POST', '/spaces', { name: '字段说明空间 ' + suffix })
  const sharedDefinition = {
    types: [{
      id: 'issue', key: 'issue', name: '事项', roleIds: ['reviewer'], workflowIds: [],
      fieldBindings: [{ fieldId: 'reference' }, { fieldId: 'restricted', readRoleIds: ['reviewer'] }],
    }],
    fields: [
      { id: 'reference', key: 'reference', name: '追踪编号', kind: 'text', helpText: '临时说明' },
      { id: 'restricted', key: 'restricted', name: '复核材料', kind: 'text', helpText: secret },
    ],
    roles: [{ id: 'reviewer', key: 'reviewer', name: '复核人' }],
  }
  const admin = await page()
  const editHelp = async (tabs, text) => {
    await admin.click(tabs, '字段管理')
    await admin.click('button.config-type', '追踪编号')
    await admin.field('填写说明', text)
    await admin.click('button', '保存草稿')
    await admin.hasText('已保存草稿修订')
  }
  const definitionWithHelp = helpText => ({
    ...sharedDefinition,
    fields: [{ ...sharedDefinition.fields[0], helpText }, sharedDefinition.fields[1]],
  })
  const createProject = async (name, template, definition) => {
    const request = { name: name + ' ' + suffix, spaceId: space.id, ...template }
    const project = definition
      ? await createProjectWithDefinition(api, request, definition)
      : await api('POST', '/projects', request)
    const path = '/projects/' + project.id
    await api('PUT', path + '/members/' + actors.memberA, { role: 'editor' })
    await api('PUT', path + '/members/' + actors.viewer, { role: 'viewer' })
    return { ...project, path }
  }
  const first = await createProject('字段说明项目', {}, definitionWithHelp(v1))
  const record = await api('POST', first.path + '/records', {
    typeId: 'issue', title: detailTitle, roleAssignments: { reviewer: [actors.memberA] },
    values: { reference: 'REF-001', restricted: '内部材料' },
  })
  const formHelp = (form, id) => form.fields.find(field => field.id === id)?.helpText
  const createForm = (project, role) => api('GET', project.path + '/record-types/issue/create-form', undefined, { role })
  const detailForm = role => api('GET', first.path + '/records/' + record.id + '/detail-form', undefined, { role })
  assert.equal(formHelp(await createForm(first, 'memberA'), 'reference'), v1)
  assert.equal(formHelp(await detailForm('memberA'), 'restricted'), secret)
  const viewerForm = await detailForm('viewer')
  assert.equal(formHelp(viewerForm, 'reference'), v1)
  assert.equal(viewerForm.fields.some(field => field.id === 'restricted'), false)
  assert.equal(JSON.stringify(viewerForm).includes(secret), false)

  const editor = await page('memberA')
  await editor.navigate()
  await editor.pick('当前项目', first.name)
  await editor.click('button', '新建工作项')
  await editor.waitFor((selector, text) => Boolean(document.querySelector(selector)?.innerText.includes(text)), dialog, v1)
  await editor.close()
  const viewer = await page('viewer')
  await viewer.navigate()
  await viewer.pick('当前项目', first.name)
  await viewer.buttonByName('打开 ' + record.title)
  await viewer.waitFor((selector, text) => Boolean(document.querySelector(selector)?.innerText.includes(text)), dialog, v1)
  assert.equal(await viewer.evaluate((selector, text) => document.querySelector(selector).innerText.includes(text), dialog, secret), false)
  await viewer.close()

  const second = await createProject('第二版字段说明项目', {}, definitionWithHelp(v2))
  assert.equal(formHelp(await createForm(first, 'memberA'), 'reference'), v1)
  assert.equal(formHelp(await createForm(second, 'memberA'), 'reference'), v2)
  await publishProjectDefinition(api, first.path, definitionWithHelp(v2))
  assert.equal(formHelp(await detailForm('viewer'), 'reference'), v2)

  const template = await api('POST', '/templates', {
    name: '字段说明模板 ' + suffix, spaceId: space.id, draftOnly: true,
  })
  const templateDraftPath = '/templates/' + template.id + '/draft'
  const templateDraft = await api('GET', templateDraftPath)
  await api('PUT', templateDraftPath, {
    name: template.name, draftRevision: templateDraft.draftRevision,
    definition: { ...templateDraft.definition, ...sharedDefinition },
  })
  await admin.navigate()
  await admin.click('aside button', '项目模板')
  await admin.pick('当前空间', space.name)
  await admin.buttonByName('编辑草稿 ' + template.name)
  await editHelp('[aria-label="模板业务定义"] [role="tab"]', templateHelp)
  const saved = await api('GET', templateDraftPath)
  await api('POST', templateDraftPath + ':publish', { draftRevision: saved.draftRevision })
  const fromTemplate = await createProject('模板字段说明项目', { templateId: template.id, templateRevision: 1 })
  assert.equal(formHelp(await createForm(fromTemplate, 'memberA'), 'reference'), templateHelp)
  console.log('field-help: project definition publication, template authoring, create and detail UI, and field authorization')
}
