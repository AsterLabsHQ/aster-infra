import assert from 'node:assert/strict'
import { createProject, startPilot } from './harness.mjs'
import { inMyWork } from './planning-helpers.mjs'

await run(await startPilot('node-assignee-defaults'))

async function run({ api, actors, suffix }) {
  const space = await api('POST', '/spaces', { name: '默认负责人空间 ' + suffix })
  const name = '默认负责人模板 ' + suffix
  const template = await api('POST', '/templates', { spaceId: space.id, name, draftOnly: true })
  const templatePath = '/templates/' + template.id
  const draftPath = templatePath + '/draft'
  const blank = await api('GET', draftPath)
  const typeId = 'delivery'
  const nodes = [
    { id: 'intake', name: '交付预检', completion: 'any', roleIds: [], assigneeMode: 'direct',
      assigneeDefaults: {
        mode: 'union',
        rules: [{ id: 'urgent-route', bindingKey: 'urgent-owners', conditions: [{ fieldId: 'urgent', equals: true }] }],
        fallback: { bindingKey: 'routine-owners' },
      } },
    { id: 'review', name: '交付评审', completion: 'all', roleIds: ['reviewer'], assigneeMode: 'role_scope',
      assigneeDefaults: { mode: 'first_match', fallback: { roleIds: ['reviewer'] } } },
  ]
  await api('PUT', draftPath, { draftRevision: blank.draftRevision, name, definition: {
    ...blank.definition,
    fields: [{ id: 'urgent', key: 'urgent', name: '紧急交付', kind: 'boolean' }],
    types: [{ id: typeId, key: typeId, name: '交付', fieldBindings: [{ fieldId: 'urgent' }], roleIds: ['reviewer'],
      workflowIds: ['delivery-flow'], defaultWorkflowId: 'delivery-flow' }],
    roles: [{ id: 'reviewer', key: 'reviewer', name: '评审角色', multiple: true }],
    workflows: [{ id: 'delivery-flow', key: 'delivery-flow', name: '交付流程', initialStatusId: 'todo', transitions: [], statuses: [
      { id: 'todo', name: '待处理', category: 'todo' }, { id: 'active', name: '进行中', category: 'in_progress' },
      { id: 'done', name: '已完成', category: 'done' },
    ], nodeFlow: { startNodeId: 'intake', inProgressStatusId: 'active', completedStatusId: 'done', nodes,
      edges: [{ from: 'intake', to: 'review' }] } }],
  } })

  const draft = await api('GET', draftPath)
  const authored = draft.definition.workflows[0].nodeFlow.nodes
  assert.equal(authored[0].assigneeDefaults.mode, 'union')
  assert.deepEqual(authored[0].assigneeDefaults.rules[0].conditions, [{ fieldId: 'urgent', equals: true }])
  assert.deepEqual(authored[1].assigneeDefaults.fallback, { roleIds: ['reviewer'] })
  const nodeOf = (flow, id) => flow.nodes.find(({ nodeId }) => nodeId === id)
  const simulationInput = {
    draftRevision: draft.draftRevision, typeId, values: { urgent: true }, roleAssignments: { reviewer: ['sample-reviewer'] },
    nodeAssigneeBindings: { 'urgent-owners': ['sample-urgent'], 'routine-owners': ['sample-routine'] },
    steps: [{ action: 'confirm', actorId: 'sample-urgent', nodeId: 'intake' }],
  }
  const simulate = input => api('POST', templatePath + '/draft:simulate', input)
  const simulation = await simulate(simulationInput)
  assert.equal(simulation.steps[0].accepted, true)
  assert.deepEqual(nodeOf(simulation.nodeFlow, 'review').assigneeIds, ['sample-reviewer'])
  const clearedSample = await simulate({ ...simulationInput, nodeAssignees: { intake: [] } })
  assert.equal(clearedSample.steps[0].issue.code, 'node_assignee_required')

  const release = await api('POST', draftPath + ':publish', { draftRevision: draft.draftRevision })
  const project = await fromTemplate('默认分配验收 ' + suffix)
  const path = '/projects/' + project.id
  const bindingsPath = path + '/role-default-bindings'
  assert.deepEqual((await api('GET', bindingsPath)).keys, ['routine-owners', 'urgent-owners'])
  const formPath = path + '/record-types/' + typeId + '/create-form'
  assert.equal((await api('GET', formPath)).roleDefaultsRevision, 0)
  await api('PUT', bindingsPath, { expectedRevision: 0, bindings: [
    { key: 'urgent-owners', memberIds: [actors.memberA] }, { key: 'routine-owners', memberIds: [actors.memberB] },
  ] })
  assert.deepEqual((await api('GET', bindingsPath)).bindings, [
    { key: 'routine-owners', memberIds: [actors.memberB] }, { key: 'urgent-owners', memberIds: [actors.memberA] },
  ])
  const create = (projectPath, title, urgent, extra = {}, status) => api('POST', projectPath + '/records', {
    typeId, title, values: { urgent }, roleAssignments: { reviewer: [actors.memberA, actors.memberB] }, ...extra,
  }, { status })
  const stale = await create(path, '旧映射未提交', true, { expectedRoleDefaultsRevision: 0 }, 409)
  assert.equal(stale.code, 'stale_role_defaults_revision')
  const form = await api('GET', formPath)
  const urgent = await create(path, '紧急交付使用条件默认', true, { expectedRoleDefaultsRevision: form.roleDefaultsRevision })
  const routine = await create(path, '常规交付走兜底', false)
  const flow = (projectPath, id) => api('GET', projectPath + '/records/' + id + '/node-flow')
  const urgentFlow = await flow(path, urgent.id)
  assert.equal(nodeOf(urgentFlow, 'intake').attempt, 1)
  assert.match(nodeOf(urgentFlow, 'intake').assigneeRevision, /^[0-9a-f]{64}$/)
  assert.deepEqual(nodeOf(urgentFlow, 'intake').assigneeIds, [actors.memberA])
  assert.deepEqual(nodeOf(urgentFlow, 'review').assigneeIds, [actors.memberA, actors.memberB])
  assert.deepEqual(nodeOf(await flow(path, routine.id), 'intake').assigneeIds, [actors.memberB])
  const second = await fromTemplate('模板独立项目 ' + suffix)
  const secondPath = '/projects/' + second.id
  const unbound = await create(secondPath, '尚未设置项目映射', true)
  assert.deepEqual(nodeOf(await flow(secondPath, unbound.id), 'intake').assigneeIds ?? [], [])
  await api('PUT', secondPath + '/role-default-bindings', { expectedRevision: 0,
    bindings: [{ key: 'urgent-owners', memberIds: [actors.memberB] }] })
  const rebound = await create(secondPath, '相同模板独立映射', true)
  assert.deepEqual(nodeOf(await flow(secondPath, rebound.id), 'intake').assigneeIds, [actors.memberB])

  const needsMatch = await create(path, '字段变更后按条件补齐 ' + suffix, false, { roleAssignments: {} })
  const needsFallback = await create(path, '字段变更后按兜底补齐 ' + suffix, true, { roleAssignments: {} })
  const changeRosterByField = async (item, nextValue, role) => {
    const recordPath = path + '/records/' + item.id
    const current = nodeOf(await flow(path, item.id), 'intake')
    const cleared = await api('PUT', recordPath + '/node-flow/nodes/intake/assignees', {
      revision: current.assigneeRevision, memberIds: [],
    })
    assert.deepEqual(nodeOf(cleared, 'intake').assigneeIds ?? [], [])
    assert.equal(await inMyWork(api, role, item.id), false)
    const before = await api('GET', recordPath)
    await api('PATCH', recordPath, { revision: before.revision, values: { urgent: nextValue } })
    const saved = await api('GET', recordPath)
    assert.notEqual(saved.revision, before.revision)
    assert.equal(saved.values.urgent, nextValue)
    assert.deepEqual(nodeOf(await flow(path, item.id), 'intake').assigneeIds, [actors[role]])
    const plan = await api('GET', recordPath + '/plan')
    assert.deepEqual(plan.rows.find(row => row.nodeId === 'intake').assigneeIds, [actors[role]])
    assert.ok(await inMyWork(api, role, item.id))
  }
  await changeRosterByField(needsMatch, true, 'memberA')
  await changeRosterByField(needsFallback, false, 'memberB')
  console.log('node assignee defaults: simulation, binding revision, independent projects, and matched/fallback refill in detail, plan and My Work')

  async function fromTemplate(projectName) {
    const input = { name: projectName, spaceId: space.id, templateId: template.id, templateRevision: release.revision }
    const result = await createProject(api, input)
    for (const memberId of [actors.memberA, actors.memberB]) {
      await api('PUT', '/projects/' + result.id + '/members/' + memberId, { role: 'editor' })
    }
    return result
  }
}
