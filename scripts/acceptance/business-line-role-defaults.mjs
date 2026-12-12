import assert from 'node:assert/strict'
import { publishTemplate, startPilot } from './harness.mjs'
import { createAndRead, createFromTemplate } from './business-helpers.mjs'

await run(await startPilot('business-line-role-defaults'))

async function run({ suffix, actors, api }) {
  const space = await api('POST', '/spaces', { name: '业务线人员空间 ' + suffix })
  const directoryPath = '/spaces/' + space.id + '/business-lines'
  const lines = [
    { id: 'delivery', name: '交付', routingKey: 'delivery', position: 0, active: true },
    { id: 'review', name: '复核', parentId: 'delivery', routingKey: 'review', position: 0, active: true },
    { id: 'priority', name: '优先复核', parentId: 'review', routingKey: 'priority', position: 0, active: true },
    { id: 'office', name: '内务', routingKey: 'office', position: 1, active: true },
  ]
  const directory = await api('PUT', directoryPath, { revision: 0, items: lines })
  const name = '业务线人员模板 ' + suffix
  const template = await api('POST', '/templates', { spaceId: space.id, name, draftOnly: true })
  const draftPath = '/templates/' + template.id + '/draft'
  const blank = await api('GET', draftPath)
  const workflow = (id, label) => ({
    id, key: id, name: label, initialStatusId: 'open',
    statuses: [{ id: 'open', name: '待处理', category: 'todo' }], transitions: [],
  })
  await api('PUT', draftPath, {
    name, draftRevision: blank.draftRevision,
    definition: {
      ...blank.definition,
      roles: [
        { id: 'lead', key: 'lead', name: '业务负责人' },
        { id: 'team', key: 'team', name: '协作成员', multiple: true },
        { id: 'legacy', key: 'legacy', name: '传统审核' },
      ],
      fields: [{ id: 'joint', key: 'joint', name: '跨团队协作', kind: 'boolean' }],
      workflows: [workflow('normal', '常规处理'), workflow('special', '专项流程')],
      forms: [{ id: 'create', key: 'create', name: '创建交付事项', typeId: 'request', context: 'create',
        fields: [{ fieldId: 'joint' }], requiredRoleIds: ['lead', 'team'] }],
      types: [{
        id: 'request', key: 'request', name: '交付事项', roleIds: ['lead', 'team', 'legacy'],
        workflowIds: ['normal', 'special'], defaultWorkflowId: 'normal', fieldBindings: [{ fieldId: 'joint', defaultValue: true }],
        createFormId: 'create', businessLineForm: { createMode: 'optional', defaultRoutingKey: 'priority' },
        workflowSelectionRules: [{ id: 'review-workflow', workflowId: 'special', businessLineKey: 'review', conditions: [] }],
        roleDefaultBusinessLineModes: { lead: 'nearest', team: 'union' },
        roleDefaultRules: [
          { id: 'lead-general', roleId: 'lead', bindingKey: 'general' },
          { id: 'lead-root', roleId: 'lead', bindingKey: 'lead-root', businessLineKey: 'delivery' },
          { id: 'lead-child', roleId: 'lead', bindingKey: 'lead-child', businessLineKey: 'review' },
          { id: 'team-general', roleId: 'team', bindingKey: 'general' },
          { id: 'team-root', roleId: 'team', bindingKey: 'team-root', businessLineKey: 'delivery' },
          { id: 'team-child', roleId: 'team', bindingKey: 'team-child', businessLineKey: 'review',
            conditions: [{ fieldId: 'joint', equals: true }] },
          { id: 'legacy-general', roleId: 'legacy', bindingKey: 'general' },
          { id: 'legacy-child', roleId: 'legacy', bindingKey: 'lead-child', businessLineKey: 'review' },
        ],
      }],
    },
  })

  const modes = { lead: 'nearest', team: 'union' }
  assert.deepEqual((await api('GET', draftPath)).definition.types[0].roleDefaultBusinessLineModes, modes)
  await publishTemplate(api, draftPath, (await api('GET', draftPath)).draftRevision)

  const config = { name: '业务线人员项目 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: 1 }
  const project = await createFromTemplate(api, config)
  const projectPath = '/projects/' + project.id
  const { memberA, memberB, viewer } = actors
  for (const id of [memberA, memberB, viewer]) {
    await api('PUT', projectPath + '/members/' + id, { role: id === viewer ? 'viewer' : 'editor' })
  }
  await api('PUT', projectPath + '/role-default-bindings', {
    expectedRevision: 0,
    bindings: [
      { key: 'general', memberIds: [viewer] },
      { key: 'lead-root', memberIds: [memberA] },
      { key: 'lead-child', memberIds: [memberB] },
      { key: 'team-root', memberIds: [memberA, memberB] },
      { key: 'team-child', memberIds: [memberB, viewer] },
    ],
  })
  const form = await api('GET', projectPath + '/record-types/request/create-form', undefined, { role: 'memberA' })
  assert.deepEqual(form.roleDefaultBusinessLineModes, modes)
  assert.equal(form.businessLine.defaultBusinessLineId, 'priority')
  assert.deepEqual(form.businessLine.effectiveDefaultAncestorRoutingKeys, ['review', 'delivery'])

  const editor = { role: 'memberA' }
  const path = projectPath + '/records'
  async function create(title, options, lineId, workflowId, roleAssignments) {
    const detail = await createAndRead(api, path, { typeId: 'request', title, ...options }, editor)
    assert.equal(detail.businessLineId, lineId)
    assert.equal(detail.workflowId, workflowId)
    assert.deepEqual(detail.roleAssignments, roleAssignments)
  }
  const inherited = { lead: [memberB], team: [memberA, memberB, viewer], legacy: [viewer] }
  await create('继承默认人员的优先复核', {}, 'priority', 'normal', inherited)
  await create('独立团队', { values: { joint: false } }, 'priority', 'normal', { ...inherited, team: [memberA, memberB] })
  await create('交付', { businessLineId: 'delivery' }, 'delivery', 'normal', {
    lead: [memberA], team: [memberA, memberB], legacy: [viewer],
  })
  await create('复核', { businessLineId: 'review' }, 'review', 'special', inherited)

  await api('PUT', directoryPath, {
    revision: directory.revision,
    items: lines.map(line => line.id === 'priority' ? { ...line, parentId: 'office' } : line),
  })
  const stale = await api('POST', path, {
    typeId: 'request', title: '改挂业务线前的人员', expectedBusinessLineDirectoryRevision: form.businessLine.directoryRevision,
  }, { ...editor, status: 409 })
  assert.equal(stale.code, 'stale_business_line_directory_revision')
  const updated = await api('GET', projectPath + '/record-types/request/create-form', undefined, editor)
  assert.deepEqual(updated.businessLine.effectiveDefaultAncestorRoutingKeys, ['office'])
  await create('改挂业务线后采用通用人员', { expectedBusinessLineDirectoryRevision: updated.businessLine.directoryRevision },
    'priority', 'normal', { lead: [viewer], team: [viewer], legacy: [viewer] })
  console.log('business line role defaults: nearest and union routing, direct workflow matching, deduplication and directory revision recovery verified')
}
