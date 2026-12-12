import assert from 'node:assert/strict'
import { publishTemplate, startPilot, submitNode } from './harness.mjs'
import { createAndRead, createFromTemplate } from './business-helpers.mjs'

await run(await startPilot('business-line-role-appearance'))

async function run({ suffix, actors, api }) {
  const space = await api('POST', '/spaces', { name: '角色参与空间 ' + suffix })
  await api('PUT', '/spaces/' + space.id + '/business-lines', {
    revision: 0,
    items: [
      { id: 'general', name: '常规交付', routingKey: 'general', position: 0, active: true },
      { id: 'review', name: '重点交付', routingKey: 'review', position: 1, active: true },
    ],
  })
  const name = '角色参与模板 ' + suffix
  const template = await api('POST', '/templates', { spaceId: space.id, name, draftOnly: true })
  const draftPath = '/templates/' + template.id + '/draft'
  const blank = await api('GET', draftPath)
  await api('PUT', draftPath, {
    name, draftRevision: blank.draftRevision,
    definition: {
      ...blank.definition,
      roles: [
        { id: 'owner', key: 'owner', name: '交付负责人' },
        { id: 'reviewer', key: 'reviewer', name: '合规复核人' },
        { id: 'advisor', key: 'advisor', name: '协作顾问' },
      ],
      fields: [
        { id: 'check', key: 'check', name: '启用复核', kind: 'boolean' },
        { id: 'expedited', key: 'expedited', name: '加急审查', kind: 'boolean' },
      ],
      types: [{
        id: 'issue', key: 'issue', name: '交付工单', roleIds: ['owner', 'reviewer', 'advisor'],
        fieldBindings: [{ fieldId: 'check', defaultValue: false }, { fieldId: 'expedited', defaultValue: false }],
        workflowIds: ['general', 'review-flow'], defaultWorkflowId: 'general', createFormId: 'create',
        businessLineForm: { createMode: 'optional', defaultRoutingKey: 'general' },
        workflowSelectionRules: [
          { id: 'review-route', workflowId: 'review-flow', businessLineKey: 'review', conditions: [{ fieldId: 'check', equals: true }] },
          { id: 'expedited-route', workflowId: 'review-flow', conditions: [{ fieldId: 'expedited', equals: true }] },
        ],
        roleAppearancePolicies: {
          owner: { mode: 'always', allowOverride: true },
          advisor: { mode: 'manual' },
          reviewer: { mode: 'conditional', groups: [
            { businessLineKey: 'review', conditions: [{ fieldId: 'check', equals: true }] },
            { conditions: [{ fieldId: 'expedited', equals: true }] },
          ] },
        },
        roleDefaultRules: [
          { id: 'owner-default', roleId: 'owner', bindingKey: 'owner' },
          { id: 'reviewer-default', roleId: 'reviewer', bindingKey: 'reviewer' },
          { id: 'advisor-default', roleId: 'advisor', bindingKey: 'advisor' },
        ],
      }],
      forms: [{ id: 'create', key: 'create', name: '新建交付工单', typeId: 'issue', context: 'create',
        fields: [{ fieldId: 'check' }, { fieldId: 'expedited' }], requiredRoleIds: ['owner', 'reviewer'] }],
      workflows: [
        { id: 'general', key: 'general', name: '日常流程', initialStatusId: 'open',
          statuses: [{ id: 'open', name: '待办', category: 'todo' }], transitions: [] },
        { id: 'review-flow', key: 'review-flow', name: '复核流程', initialStatusId: 'open', transitions: [],
          statuses: [{ id: 'open', name: '待处理', category: 'todo' }, { id: 'active', name: '处理中', category: 'in_progress' },
            { id: 'done', name: '已完成', category: 'done' }],
          nodeFlow: { startNodeId: 'check-now', inProgressStatusId: 'active', completedStatusId: 'done',
            nodes: [{ id: 'check-now', name: '确认合规', completion: 'any', roleIds: ['reviewer'] }], edges: [] } },
      ],
    },
  })

  const draft = await api('GET', draftPath)
  const authored = draft.definition.types[0]
  assert.equal(authored.roleAppearancePolicies.reviewer.mode, 'conditional')
  assert.deepEqual(authored.roleAppearancePolicies.reviewer.groups, [
    { businessLineKey: 'review', conditions: [{ fieldId: 'check', equals: true }] },
    { conditions: [{ fieldId: 'expedited', equals: true }] },
  ])
  assert.equal(authored.roleAppearancePolicies.advisor.mode, 'manual')
  const simulation = await api('POST', draftPath + ':simulate', {
    draftRevision: draft.draftRevision, typeId: 'issue', businessLineId: 'review', values: { check: true },
    roleAppearanceOverrides: { owner: false }, roleAssignments: { reviewer: ['sample'] },
  })
  assert.equal(simulation.workflowId, 'review-flow')
  assert.equal(simulation.nodeFlow.nodes.find(node => node.nodeId === 'check-now').state, 'active')
  await publishTemplate(api, draftPath, draft.draftRevision)

  const config = { name: '角色参与项目 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: 1 }
  const project = await createFromTemplate(api, config)
  const base = '/projects/' + project.id
  for (const member of [actors.memberA, actors.memberB, actors.viewer]) {
    await api('PUT', base + '/members/' + member, { role: member === actors.viewer ? 'viewer' : 'editor' })
  }
  await api('PUT', base + '/role-default-bindings', {
    expectedRevision: 0,
    bindings: [
      { key: 'owner', memberIds: [actors.memberA] }, { key: 'reviewer', memberIds: [actors.memberB] },
      { key: 'advisor', memberIds: [actors.viewer] },
    ],
  })
  const createForm = await api('GET', base + '/record-types/issue/create-form', undefined, { role: 'memberA' })
  assert.equal(createForm.canAssignRoles, false)
  assert.equal(createForm.roleAppearancePolicies.advisor.mode, 'manual')
  assert.equal(createForm.conditionValues.expedited, false)

  const editor = { role: 'memberA' }
  const create = (title, options) => createAndRead(api, base + '/records', { typeId: 'issue', title, ...options }, editor)
  const assertRoles = (record, ids) => assert.deepEqual((record.roleDefinitions ?? []).map(({ id }) => id).sort(), ids)
  const ordinary = await create('常规交付无复核角色', { values: { check: true } })
  assertRoles(ordinary, ['owner'])
  assert.deepEqual(ordinary.roleAssignments, { owner: [actors.memberA] })
  const ordinaryPath = base + '/records/' + ordinary.id
  await api('PATCH', ordinaryPath, { revision: (await api('GET', ordinaryPath)).revision, roleAssignments: { reviewer: [actors.memberB] } }, { status: 400 })
  await api('PATCH', ordinaryPath, { revision: ordinary.revision, values: { expedited: true } }, { role: 'memberA' })
  assertRoles(await api('GET', ordinaryPath), ['owner'])

  const special = await create('重点工单同时加入顾问', {
    businessLineId: 'review', values: { check: true }, roleAppearanceOverrides: { advisor: true },
  })
  assert.equal(special.workflowId, 'review-flow')
  assertRoles(special, ['advisor', 'owner', 'reviewer'])
  assert.deepEqual(special.roleAssignments, { owner: [actors.memberA], reviewer: [actors.memberB], advisor: [actors.viewer] })
  const specialPath = base + '/records/' + special.id
  const nodePath = specialPath + '/node-flow'
  const visibleNode = (flow) => flow.nodes.find(({ nodeId }) => nodeId === 'check-now')
  assert.equal(visibleNode(await api('GET', nodePath, undefined, { role: 'memberA' })).canSubmit, undefined)
  const reviewer = visibleNode(await api('GET', nodePath, undefined, { role: 'memberB' }))
  assert.equal(reviewer.canSubmit, true)
  await submitNode(api, specialPath, 'check-now', { role: 'memberB' })
  assert.equal((await api('GET', nodePath)).status, 'done')

  const expedited = await create('加急条件独立启用复核', {
    values: { expedited: true }, roleAppearanceOverrides: { owner: false },
  })
  assertRoles(expedited, ['reviewer'])
  assert.equal(expedited.businessLineId, 'general')
  const rejected = await api('POST', base + '/records', {
    typeId: 'issue', title: '不可强制添加复核角色', roleAppearanceOverrides: { reviewer: true },
  }, { role: 'memberA', status: 400 })
  assert.equal(rejected.code, 'invalid_role_appearance_override')
  console.log('business line role appearance: simulation, OR groups, optional roles, pinned records and role-gated node confirmation verified')
}
