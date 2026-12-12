import assert from 'node:assert/strict'
import { publishTemplate, startPilot } from './harness.mjs'
import { createFromTemplate } from './business-helpers.mjs'

await run(await startPilot('business-line-forms'))

async function run({ suffix, api, actors }) {
  const space = await api('POST', '/spaces', { name: '表单业务线空间 ' + suffix })
  const directoryPath = '/spaces/' + space.id + '/business-lines'
  const lines = [
    { id: 'delivery', name: '交付', position: 0, active: true },
    { id: 'research', name: '需求调研', parentId: 'delivery', position: 0, active: true, routingKey: 'review' },
    { id: 'internal', name: '内务', position: 1, active: true },
  ]
  const directory = await api('PUT', directoryPath, { revision: 0, items: lines })
  const name = '业务线创建模板 ' + suffix
  const template = await api('POST', '/templates', {
    name, spaceId: space.id, draftOnly: true,
  })
  const draftPath = '/templates/' + template.id + '/draft'
  const blank = await api('GET', draftPath)
  const workflow = (id, label) => ({
    id, key: id, name: label, initialStatusId: 'open', transitions: [],
    statuses: [{ id: 'open', name: '待处理', category: 'todo' }],
  })
  const type = (id, label, businessLineForm) => ({
    id, key: id, name: label, businessLineForm, roleIds: [],
    workflowIds: ['normal', 'review'], defaultWorkflowId: 'normal', fieldBindings: [],
    workflowSelectionRules: [{ id: 'review-route', workflowId: 'review', businessLineKey: 'review', conditions: [] }],
  })
  const conditional = type('conditional', '条件业务线', { createMode: 'optional', requiredWhen: { fieldId: 'urgent', equals: true } })
  conditional.fieldBindings = [{ fieldId: 'urgent', defaultValue: false }]
  const draft = await api('PUT', draftPath, {
    draftRevision: blank.draftRevision, name,
    definition: {
      ...blank.definition,
      fields: [{ id: 'urgent', key: 'urgent', name: '需要评审', kind: 'boolean' }],
      workflows: [workflow('normal', '常规受理'), workflow('review', '专项评审')],
      types: [
        type('optional', '可选业务线', { createMode: 'optional', defaultRoutingKey: 'review' }),
        type('hidden', '隐藏业务线', { createMode: 'hidden', defaultRoutingKey: 'review' }),
        conditional,
      ],
    },
  })
  const release = await publishTemplate(api, draftPath, draft.draftRevision)
  const projectConfig = {
    name: '业务线表单项目 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: release.revision,
  }
  const project = await createFromTemplate(api, projectConfig)
  const projectPath = '/projects/' + project.id
  await api('PUT', projectPath + '/members/' + actors.memberA, { role: 'editor' })
  const editor = { role: 'memberA' }
  const form = async type => (await api('GET', projectPath + '/record-types/' + type + '/create-form', undefined, editor)).businessLine
  const records = projectPath + '/records'
  async function create(typeId, title, options, lineId, workflowId) {
    const record = await api('POST', records, { typeId, title, ...options }, editor)
    const detail = await api('GET', records + '/' + record.id, undefined, editor)
    assert.equal(detail.businessLineId, lineId)
    assert.equal(detail.workflowId, workflowId)
  }

  const optional = await form('optional')
  assert.equal(optional.defaultBusinessLineId, 'research')
  await create('optional', '保留业务线默认值', {}, 'research', 'review')
  await create('optional', '跳过业务线默认值', { skipBusinessLineDefault: true }, undefined, 'normal')
  const hidden = await form('hidden')
  assert.equal(hidden.createMode, 'hidden')
  assert.deepEqual(hidden.options, [])
  assert.equal(hidden.defaultBusinessLineId, undefined)
  assert.equal(hidden.effectiveDefaultRoutingKey, 'review')
  const forbidden = await api('POST', records, {
    typeId: 'hidden', title: '禁止修改隐藏业务线', businessLineId: 'internal',
  }, { ...editor, status: 403 })
  assert.equal(forbidden.code, 'business_line_create_field_hidden')
  await create('hidden', '应用隐藏的默认业务线', {}, 'research', 'review')

  const values = { urgent: true }
  const missing = await api('POST', records, { typeId: 'conditional', title: '未填必填业务线', values }, { ...editor, status: 400 })
  assert.equal(missing.code, 'business_line_required')
  await create('conditional', '按条件填写业务线', { values, businessLineId: 'research' }, 'research', 'review')

  await api('PUT', directoryPath, {
    revision: directory.revision,
    items: lines.map((line) => line.id === 'research' ? { ...line, routingKey: undefined } :
      line.id === 'internal' ? { ...line, routingKey: 'review' } : line),
  })
  const stale = await api('POST', records, {
    typeId: 'optional', title: '过期业务线默认值', expectedBusinessLineDirectoryRevision: optional.directoryRevision,
  }, { ...editor, status: 409 })
  assert.equal(stale.code, 'stale_business_line_directory_revision')
  const refreshed = await form('optional')
  assert.equal(refreshed.defaultBusinessLineId, 'internal')
  await create('optional', '刷新后采用新默认值', { expectedBusinessLineDirectoryRevision: refreshed.directoryRevision }, 'internal', 'review')
  console.log('business line forms: defaults, opt-out, hidden assignment, conditional requirement and stale directory recovery verified')
}
