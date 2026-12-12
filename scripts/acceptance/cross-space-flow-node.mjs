import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createProjectWithDefinition, startPilot, submitNode } from './harness.mjs'
import { waitForRead } from './cross-helpers.mjs'

await run(await startPilot('cross-space-flow-node'))

async function run({ suffix, actors, api }) {
  const source = await api('POST', '/spaces', { name: '审核来源空间 ' + suffix })
  const target = await api('POST', '/spaces', { name: '交付节点空间 ' + suffix })
  await api('PUT', '/spaces/' + source.id + '/members/' + actors.memberA, { role: 'member' })
  await api('PUT', '/spaces/' + target.id + '/members/' + actors.memberA, { role: 'admin' })
  const sourceStatus = statusWorkflow('screening', '需求状态流')
  const sourceNodes = nodeWorkflow('source-review', '来源审查节点流', [
    { id: 'source-check', name: '确认需求', completion: 'any', roleIds: ['reviewer'] },
    { id: 'source-publish', name: '发布准备', completion: 'any', roleIds: ['reviewer'] },
  ])
  const targetNodes = nodeWorkflow('target-delivery', '目标交付节点流', [
    { id: 'auto-intake', name: '自动登记', completion: 'automatic', roleIds: [] },
    { id: 'check', name: '人工复核', completion: 'any', roleIds: ['reviewer'] },
    { id: 'auto-finish', name: '自动交付', completion: 'automatic', roleIds: [] },
  ])
  const [sourceProject, targetProject] = await Promise.all([
    makeProject(source, 'request', '需求', [sourceStatus, sourceNodes]),
    makeProject(target, 'delivery', '交付', [targetNodes]),
  ])
  await api('PUT', '/projects/' + targetProject.id + '/members/' + actors.memberA, { role: 'admin' })
  const relationPath = (space) => '/spaces/' + space.id + '/cross-space-relations'
  const relation = await api('POST', relationPath(source), {
    name: '需求自动驱动交付', reverseName: '交付关联需求',
    source: { spaceId: source.id, projectId: sourceProject.id, typeId: 'request', workflowIds: ['screening', 'source-review'] },
    target: { spaceId: target.id, projectId: targetProject.id, typeId: 'delivery', workflowIds: ['target-delivery'] },
  })
  await api('POST', relationPath(target) + '/' + relation.id + ':accept', { expectedRevision: relation.revision }, { role: 'memberA' })
  await api('DELETE', '/spaces/' + source.id + '/members/' + actors.memberA)
  const sync = (space) => relationPath(space) + '/' + relation.id + '/sync'
  const forward = 'source_to_target'
  const reverse = 'target_to_source'

  const consent = await api('PUT', sync(source) + '/' + forward + '/flow-grant', {
    expectedRevision: 0, enabled: true, workflowIds: ['screening', 'source-review'],
  })
  const register = { workflowId: 'target-delivery', nodeId: 'auto-intake' }
  await api('PUT', sync(target) + '/' + forward + '/flow-rules', {
    expectedRevision: 0, expectedGrantRevision: consent.grant.revision, enabled: true,
    rules: [
      { name: '收到需求后登记',
        source: { workflowId: 'screening', kind: 'status_transition', fromStatusId: 'todo', toStatusId: 'ready' },
        target: register },
      { name: '审查完成后交付', source: { workflowId: 'source-review', kind: 'node_completed', nodeId: 'source-check' },
        target: { workflowId: 'target-delivery', nodeId: 'auto-finish' } },
      { name: '到达发布时登记', source: { workflowId: 'source-review', kind: 'node_activated', nodeId: 'source-publish' },
        target: register },
    ],
  }, { role: 'memberA' })
  const configured = (await api('GET', sync(target) + '/flows', undefined, { role: 'memberA' })).items.find(({ direction }) => direction === forward)
  assert.equal(configured.effective, true)
  assert.equal(configured.rule.rules.length, 3)
  assert.deepEqual(configured.targetWorkflows[0].nodes.map(({ id }) => id).sort(), ['auto-finish', 'auto-intake'])
  assert.ok(configured.rule.rules.every(({ target }) => Object.keys(target).sort().join(',') === 'nodeId,workflowId'))

  const reverseGrant = await api('PUT', sync(target) + '/' + reverse + '/flow-grant', {
    expectedRevision: 0, enabled: true, workflowIds: ['target-delivery'],
  }, { role: 'memberA' })
  await api('PUT', sync(source) + '/' + reverse + '/flow-rules', {
    expectedRevision: 0, expectedGrantRevision: reverseGrant.grant.revision, enabled: true,
    rules: [{ name: '系统完成节点不可回触发',
      source: { workflowId: 'target-delivery', kind: 'node_completed', nodeId: 'auto-intake' },
      target: { workflowId: 'screening', fromStatusId: 'ready', toStatusId: 'done' } }],
  }, { status: 400 })
  const opposite = await api('PUT', sync(source) + '/' + reverse + '/flow-rules', {
    expectedRevision: 0, expectedGrantRevision: reverseGrant.grant.revision, enabled: true,
    rules: [{ name: '人工复核到达后同步来源状态',
      source: { workflowId: 'target-delivery', kind: 'node_activated', nodeId: 'check' },
      target: { workflowId: 'screening', fromStatusId: 'ready', toStatusId: 'done' } }],
  })
  assert.equal(opposite.effective, true)

  const intake = await create(sourceProject, 'request', '需要交付的需求', 'screening', actors.admin)
  const inspection = await create(sourceProject, 'request', '需要审查的需求', 'source-review', actors.admin)
  const linked = await create(targetProject, 'delivery', '等待登记的交付', 'target-delivery', actors.memberA)
  const early = await create(targetProject, 'delivery', '尚未到达交付节点', 'target-delivery', actors.memberA)
  await link(intake, linked)
  await link(inspection, linked)
  await link(inspection, early)

  const linkedPath = recordPath(targetProject, linked)
  const earlyPath = recordPath(targetProject, early)
  const intakePath = recordPath(sourceProject, intake)
  const reviewPath = recordPath(sourceProject, inspection)
  const before = await readFlow(linkedPath, 'memberA')
  const auto = before.nodes.find(({ nodeId }) => nodeId === 'auto-intake')
  assert.equal(auto.state, 'active')
  assert.equal(auto.canSubmit ?? false, false)
  assert.equal(auto.canSubmitOverride ?? false, false)
  assert.equal(auto.submissionRevision, undefined)
  // A record revision cannot grant permission to submit a manual action on an automatic node.
  const denied = await api('POST', linkedPath + '/node-flow/nodes/auto-intake:act', {
    action: 'confirm', attempt: auto.attempt, revision: linked.revision,
  }, { role: 'memberA', status: 403, headers: { 'Idempotency-Key': randomUUID() } })
  assert.equal(denied.code, 'node_automatic_completion_required')

  const submitted = await api('PATCH', intakePath, { revision: intake.revision, status: 'ready' })
  await waitNode(linkedPath, 'check', 'active')
  const advanced = await readFlow(linkedPath, 'memberA')
  assert.equal(advanced.nodes.find(({ nodeId }) => nodeId === 'auto-intake').state, 'completed')
  assert.deepEqual(advanced.nodes.find(({ nodeId }) => nodeId === 'auto-intake').confirmedMemberIds, [])
  assert.equal((await api('GET', intakePath)).revision, submitted.revision)
  assert.deepEqual((await api('GET', sync(source) + '/' + reverse + '/runs')).items, [])
  await submitNode(api, linkedPath, 'check', { role: 'memberA' })
  await waitNode(linkedPath, 'auto-finish', 'active')
  await submitNode(api, reviewPath, 'source-check')
  await waitNode(linkedPath, 'auto-finish', 'completed')
  await waitNode(earlyPath, 'check', 'active')
  const finalFlow = await readFlow(linkedPath, 'memberA')
  assert.equal(finalFlow.state, 'completed')
  assert.equal((await api('GET', linkedPath, undefined, { role: 'memberA' })).status, 'done')
  const earlyFlow = await readFlow(earlyPath, 'memberA')
  assert.equal(earlyFlow.nodes.find(({ nodeId }) => nodeId === 'auto-intake').state, 'completed')
  assert.notEqual(earlyFlow.nodes.find(({ nodeId }) => nodeId === 'auto-finish').state, 'completed')

  const receipts = (await api('GET', sync(target) + '/' + forward + '/runs', undefined, { role: 'memberA' })).items
  assert.equal(receipts.filter(({ kind, status }) => kind === 'node_completion' && status === 'succeeded').length, 3)
  assert.equal(receipts.length, 3)
  const history = (await api('GET', linkedPath + '/history', undefined, { role: 'memberA' })).items
  const system = history.filter(({ actor }) => actor.name === '跨空间流程联动')
  assert.deepEqual(system.filter(({ type }) => type === 'work_item.node_completed').map(({ data }) => data.nodeId).sort(), ['auto-finish', 'auto-intake'])
  assert.deepEqual(system.filter(({ type }) => type === 'work_item.node_activated').map(({ data }) => data.nodeId), ['check'])
  assert.deepEqual(system.filter(({ type }) => type === 'work_item.status_changed')
    .map(({ data }) => data.previousStatus + '>' + data.status).sort(), ['ready>done', 'todo>ready'])
  console.log('cross-space node completion: rule authoring, status, arrival and completion triggers, successor activation, no reverse replay')

  function statusWorkflow(id, name) {
    return { id, key: id, name, initialStatusId: 'todo', statuses: [
      { id: 'todo', name: '待提交', category: 'todo' }, { id: 'ready', name: '审核中', category: 'in_progress' },
      { id: 'done', name: '已完成', category: 'done' },
    ], transitions: [{ from: 'todo', to: 'ready' }, { from: 'ready', to: 'done' }] }
  }

  function nodeWorkflow(id, name, nodes) {
    return { ...statusWorkflow(id, name), transitions: [], nodeFlow: {
      startNodeId: nodes[0].id, inProgressStatusId: 'ready', completedStatusId: 'done', nodes,
      edges: nodes.slice(1).map((node, index) => ({ from: nodes[index].id, to: node.id })),
    } }
  }

  function makeProject(space, typeId, name, workflows) {
    return createProjectWithDefinition(api, { name: space.name + '项目', spaceId: space.id }, {
      workflows, roles: [{ id: 'reviewer', key: 'reviewer', name: '复核员' }], types: [{
      id: typeId, key: typeId, name, roleIds: ['reviewer'], fieldBindings: [],
      workflowIds: workflows.map(({ id }) => id), defaultWorkflowId: workflows[0].id,
    }] })
  }

  function recordPath(project, record) {
    return '/projects/' + project.id + '/records/' + record.id
  }

  function create(project, typeId, title, workflowId, memberId) {
    return api('POST', '/projects/' + project.id + '/records', { typeId, title, workflowId, roleAssignments: { reviewer: [memberId] } })
  }

  function link(from, to) {
    return api('POST', recordPath(sourceProject, from) + '/cross-space-links', {
      relationId: relation.id, targetProjectId: targetProject.id, targetRecordId: to.id,
    })
  }

  function readFlow(path, role) {
    return api('GET', path + '/node-flow', undefined, { role })
  }

  function waitNode(path, nodeId, state) {
    return waitForRead(api, path + '/node-flow', flow =>
      flow.nodes.some((node) => node.nodeId === nodeId && node.state === state))
  }
}
