import assert from 'node:assert/strict'
import { createProject, startPilot, submitNode } from './harness.mjs'
import { inMyWork } from './planning-helpers.mjs'

await run(await startPilot('node-assignees'))

async function run({ api, actors, suffix }) {
  const space = await api('POST', '/spaces', { name: '节点负责人空间 ' + suffix })
  const name = '交付职责模板 ' + suffix
  const template = await api('POST', '/templates', { spaceId: space.id, name, draftOnly: true })
  const templatePath = '/templates/' + template.id
  const draftPath = templatePath + '/draft'
  const blank = await api('GET', draftPath)
  const nodes = [
    { id: 'triage', name: '分派交付', completion: 'all', assigneeMode: 'direct', roleIds: [] },
    { id: 'review', name: '范围评审', completion: 'any', assigneeMode: 'role_scope', roleIds: ['reviewer'] },
    { id: 'ship', name: '交付确认', completion: 'any', roleIds: ['reviewer', 'publisher'] },
  ]
  await api('PUT', draftPath, { draftRevision: blank.draftRevision, name, definition: {
    ...blank.definition,
    types: [{ id: 'delivery', key: 'delivery', name: '交付', fieldBindings: [], roleIds: ['reviewer', 'publisher'],
      workflowIds: ['delivery-flow'], defaultWorkflowId: 'delivery-flow' }],
    roles: [{ id: 'reviewer', key: 'reviewer', name: '评审角色' }, { id: 'publisher', key: 'publisher', name: '发布角色' }],
    workflows: [{ id: 'delivery-flow', key: 'delivery-flow', name: '交付流程', initialStatusId: 'todo', transitions: [], statuses: [
      { id: 'todo', name: '待处理', category: 'todo' }, { id: 'active', name: '进行中', category: 'in_progress' },
      { id: 'done', name: '已完成', category: 'done' },
    ], nodeFlow: { startNodeId: 'triage', inProgressStatusId: 'active', completedStatusId: 'done', nodes,
      edges: [{ from: 'triage', to: 'review' }, { from: 'review', to: 'ship' }] } }],
  } })
  const authored = (await api('GET', draftPath)).definition.workflows[0].nodeFlow.nodes
  assert.equal(authored.find(({ id }) => id === 'triage').assigneeMode, 'direct')
  assert.deepEqual(authored.find(({ id }) => id === 'triage').roleIds, [])
  assert.equal(authored.find(({ id }) => id === 'review').assigneeMode, 'role_scope')
  const release = await api('POST', draftPath + ':publish', { draftRevision: (await api('GET', draftPath)).draftRevision })
  const input = { name: '不同节点负责人 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: release.revision }
  const project = await createProject(api, input)
  const projectPath = '/projects/' + project.id
  for (const role of ['memberA', 'memberB', 'viewer']) {
    await api('PUT', projectPath + '/members/' + actors[role], { role: role === 'viewer' ? 'viewer' : 'editor' })
  }
  const item = await api('POST', projectPath + '/records', { typeId: 'delivery', title: '交付节点分工',
    roleAssignments: { reviewer: [actors.memberA], publisher: [actors.memberB] } })
  const recordPath = projectPath + '/records/' + item.id
  const flowPath = recordPath + '/node-flow'
  const flow = role => api('GET', flowPath, undefined, { role })
  const node = (state, id) => state.nodes.find(({ nodeId }) => nodeId === id)
  const ownsWork = role => inMyWork(api, role, item.id)

  async function assign(id, memberIds, roleId) {
    const current = node(await flow('admin'), id)
    return api('PUT', flowPath + '/nodes/' + id + '/assignees', {
      revision: roleId ? current.linkedRoleRevisions[roleId] : current.assigneeRevision, roleId, memberIds,
    })
  }
  await assign('triage', [actors.memberA, actors.memberB])
  assert.deepEqual(node(await flow('admin'), 'triage').assigneeIds, [actors.memberA, actors.memberB])
  const plan = await api('GET', recordPath + '/plan')
  assert.deepEqual(plan.rows.find(row => row.nodeId === 'triage').assigneeIds, [actors.memberA, actors.memberB])
  await assign('review', [actors.memberA])
  assert.deepEqual(node(await flow('admin'), 'review').assigneeIds, [actors.memberA])
  assert.ok(await ownsWork('memberA'))
  assert.ok(await ownsWork('memberB'))
  assert.equal(node(await flow('viewer'), 'triage').canEditAssignees, undefined)
  // An all-owner confirmation is committed only when all opinions are present.
  const first = node(await flow('memberA'), 'triage')
  const receipt = await api('POST', flowPath + '/nodes/triage:act', {
    revision: first.submissionRevision, attempt: first.attempt, action: 'confirm',
  }, { role: 'memberA', status: 202, headers: { 'Idempotency-Key': suffix } })
  const pending = node(await flow('admin'), 'triage')
  assert.equal(pending.state, 'active')
  assert.deepEqual(pending.confirmedMemberIds, [])
  const withdrawn = await api('POST', projectPath + '/record-node-intents/' + receipt.id + ':withdraw',
    undefined, { role: 'memberA', status: 202 })
  assert.deepEqual(withdrawn, receipt)
  await assign('triage', [actors.memberB])
  assert.deepEqual(node(await flow('admin'), 'triage').confirmedMemberIds, [])
  assert.equal(await ownsWork('memberA'), false)
  await submitNode(api, recordPath, 'triage', { role: 'memberB' })
  assert.ok(await ownsWork('memberA'))
  assert.equal(await ownsWork('memberB'), false)
  await submitNode(api, recordPath, 'review', { role: 'memberA' })
  assert.ok(await ownsWork('memberB'))
  assert.deepEqual((await api('GET', recordPath)).roleAssignments, { reviewer: [actors.memberA], publisher: [actors.memberB] })

  const linkedFlow = await flow('admin')
  assert.deepEqual([...node(linkedFlow, 'ship').editableAssigneeRoleIds].sort(), ['publisher', 'reviewer'])
  assert.equal(node(await flow('memberA'), 'ship').canEditAssignees, undefined)
  await assign('ship', [actors.memberA], 'publisher')
  const linkedUpdated = await flow('admin')
  assert.notEqual(node(linkedUpdated, 'ship').linkedRoleRevisions.publisher, node(linkedFlow, 'ship').linkedRoleRevisions.publisher)
  assert.deepEqual(node(linkedUpdated, 'ship').assigneeIds, [actors.memberA])
  assert.deepEqual((await api('GET', recordPath)).roleAssignments, { reviewer: [actors.memberA], publisher: [actors.memberA] })
  assert.deepEqual((await api('GET', recordPath + '/plan')).rows.find(row => row.nodeId === 'ship').assigneeIds, [actors.memberA])
  assert.ok(await ownsWork('memberA'))
  assert.equal(await ownsWork('memberB'), false)

  console.log('node assignees: template configuration, linked-role selection and updates, confirmations, opinion withdrawal, plans, and active My Work')
}
