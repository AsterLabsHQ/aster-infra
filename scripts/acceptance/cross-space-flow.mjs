import assert from 'node:assert/strict'
import { createProjectWithDefinition, startPilot, submitNode } from './harness.mjs'
import { waitForRead } from './cross-helpers.mjs'

await run(await startPilot('cross-space-flow'))

async function run({ suffix, actors, api }) {
  const source = await api('POST', '/spaces', { name: '流程来源空间 ' + suffix })
  const target = await api('POST', '/spaces', { name: '流程接收空间 ' + suffix })
  await api('PUT', '/spaces/' + source.id + '/members/' + actors.memberA, { role: 'member' })
  await api('PUT', '/spaces/' + target.id + '/members/' + actors.memberA, { role: 'admin' })
  const screening = statusWorkflow('screening', '需求状态流', '待提交', '已提交', '已批准')
  const handling = statusWorkflow('handling', '交付状态流', '待接收', '已接收', '已交付')
  const review = {
    ...statusWorkflow('review', '送审节点流', '待处理', '审核中', '审核结束'),
    transitions: [],
    nodeFlow: {
      startNodeId: 'intake', inProgressStatusId: 'ready', completedStatusId: 'done',
      nodes: [
        { id: 'intake', name: '初审', completion: 'any', roleIds: ['reviewer'] },
        { id: 'signoff', name: '复核', completion: 'any', roleIds: ['reviewer'] },
      ],
      edges: [{ from: 'intake', to: 'signoff' }],
    },
  }
  const [sourceProject, targetProject] = await Promise.all([
    makeProject(source, 'demand', '需求', [screening, review], [{ id: 'reviewer', key: 'reviewer', name: '审核员' }]),
    makeProject(target, 'delivery', '交付', [handling]),
  ])
  await api('PUT', '/projects/' + targetProject.id + '/members/' + actors.memberA, { role: 'admin' })
  const relationPath = (space) => '/spaces/' + space.id + '/cross-space-relations'
  const relation = await api('POST', relationPath(source), {
    name: '需求联动交付', reverseName: '交付联动需求',
    source: { spaceId: source.id, projectId: sourceProject.id, typeId: 'demand', workflowIds: ['screening', 'review'] },
    target: { spaceId: target.id, projectId: targetProject.id, typeId: 'delivery', workflowIds: ['handling'] },
  })
  await api('POST', relationPath(target) + '/' + relation.id + ':accept', { expectedRevision: relation.revision }, { role: 'memberA' })
  await api('DELETE', '/spaces/' + source.id + '/members/' + actors.memberA)
  const sync = (space) => relationPath(space) + '/' + relation.id + '/sync'
  const forward = 'source_to_target'
  const reverse = 'target_to_source'

  const grantPath = sync(source) + '/' + forward + '/flow-grant'
  const consent = await api('PUT', grantPath, {
    expectedRevision: 0, enabled: true, workflowIds: ['screening', 'review'],
  })
  const outbound = await config(target, forward, 'memberA')
  assert.deepEqual(outbound.sourceWorkflows.map(({ id }) => id).sort(), ['review', 'screening'])
  assert.equal(outbound.rule.revision, 0)
  assert.equal((await api('GET', sync(source))).items.find(item => item.direction === forward).grant.revision, 0)

  const register = { workflowId: 'handling', fromStatusId: 'todo', toStatusId: 'ready' }
  await api('PUT', sync(target) + '/' + forward + '/flow-rules', {
    expectedRevision: 0, expectedGrantRevision: consent.grant.revision, enabled: true,
    rules: [
      { name: '提交需求时登记交付',
        source: { workflowId: 'screening', kind: 'status_transition', fromStatusId: 'todo', toStatusId: 'ready' },
        target: register },
      { name: '初审完成时结束交付', source: { workflowId: 'review', kind: 'node_completed', nodeId: 'intake' },
        target: { workflowId: 'handling', fromStatusId: 'ready', toStatusId: 'done' } },
      { name: '到达复核时登记交付', source: { workflowId: 'review', kind: 'node_activated', nodeId: 'signoff' },
        target: register },
    ],
  }, { role: 'memberA' })
  const ready = await config(target, forward, 'memberA')
  assert.equal(ready.effective, true)
  assert.equal(ready.rule.rules.length, 3)
  assert.ok(ready.rule.rules.every(({ id }) => /^[0-9a-f-]{36}$/.test(id)))

  const reverseConsent = await api('PUT', sync(target) + '/' + reverse + '/flow-grant', {
    expectedRevision: 0, enabled: true, workflowIds: ['handling'],
  }, { role: 'memberA' })
  assert.equal((await api('PUT', sync(source) + '/' + reverse + '/flow-rules', {
    expectedRevision: 0, expectedGrantRevision: reverseConsent.grant.revision, enabled: true,
    rules: [{ name: '接收交付后批准需求',
      source: { workflowId: 'handling', kind: 'status_transition', fromStatusId: 'todo', toStatusId: 'ready' },
      target: { workflowId: 'screening', fromStatusId: 'ready', toStatusId: 'done' } }],
  })).effective, true)

  const origin = await createRecord(sourceProject, 'demand', '需求一', 'screening')
  const nodeOrigin = await createRecord(sourceProject, 'demand', '审核需求', 'review', { reviewer: [actors.admin] })
  const [first, second] = await Promise.all([
    createRecord(targetProject, 'delivery', '交付一', 'handling'),
    createRecord(targetProject, 'delivery', '交付二', 'handling'),
  ])
  await link(origin, first)
  await link(nodeOrigin, first)
  await link(nodeOrigin, second)
  const originPath = recordPath(sourceProject, origin)
  const firstPath = recordPath(targetProject, first)
  const secondPath = recordPath(targetProject, second)

  const submitted = await api('PATCH', originPath, { revision: origin.revision, status: 'ready' })
  await waitStatus(firstPath, 'ready')
  assert.equal((await api('GET', originPath)).revision, submitted.revision)
  assert.deepEqual((await api('GET', sync(source) + '/' + reverse + '/runs')).items, [])

  await submitNode(api, recordPath(sourceProject, nodeOrigin), 'intake')
  await waitStatus(firstPath, 'done')
  await waitStatus(secondPath, 'ready')
  const receipts = (await api('GET', sync(target) + '/' + forward + '/runs', undefined, { role: 'memberA' })).items
  assert.equal(receipts.filter(({ kind, status }) => kind === 'status_transition' && status === 'succeeded').length, 3)
  const history = (await api('GET', firstPath + '/history', undefined, { role: 'memberA' })).items
  assert.equal(history.filter(({ type, actor }) => type === 'work_item.status_changed' && actor.name === '跨空间流程联动').length, 2)
  assert.deepEqual((await api('GET', sync(source) + '/' + reverse + '/runs')).items, [])
  await api('PUT', grantPath, { expectedRevision: consent.grant.revision, enabled: false })
  const revoked = await config(target, forward, 'memberA')
  assert.equal(revoked.effective, false)
  assert.equal(revoked.sourceWorkflows?.length ?? 0, 0)
  assert.equal(revoked.rule.rules?.length ?? 0, 0)
  assert.equal((await config(target, reverse, 'memberA')).effective, true)
  assert.equal((await api('GET', firstPath)).status, 'done')
  console.log('cross-space flow: status, node completion and arrival drive target status, with audit, receipts and independent revocation')

  function statusWorkflow(id, name, initial, intermediate, final) {
    return { id, key: id, name, initialStatusId: 'todo', statuses: [
      { id: 'todo', name: initial, category: 'todo' },
      { id: 'ready', name: intermediate, category: 'in_progress' },
      { id: 'done', name: final, category: 'done' },
    ], transitions: [{ from: 'todo', to: 'ready' }, { from: 'ready', to: 'done' }] }
  }

  function makeProject(space, typeId, name, workflows, roles = []) {
    return createProjectWithDefinition(api, { name: space.name + '项目', spaceId: space.id }, { roles, workflows, types: [{
      id: typeId, key: typeId, name, roleIds: roles.map(({ id }) => id), fieldBindings: [],
      workflowIds: workflows.map(({ id }) => id), defaultWorkflowId: workflows[0].id,
    }] })
  }

  function recordPath(project, record) {
    return '/projects/' + project.id + '/records/' + record.id
  }
  async function createRecord(project, typeId, title, workflowId, roleAssignments) {
    return api('POST', '/projects/' + project.id + '/records', { typeId, title, workflowId, roleAssignments })
  }

  async function link(from, to) {
    return api('POST', recordPath(sourceProject, from) + '/cross-space-links', {
      relationId: relation.id, targetProjectId: targetProject.id, targetRecordId: to.id,
    })
  }

  async function config(space, direction, role) {
    return (await api('GET', sync(space) + '/flows', undefined, { role })).items.find((item) => item.direction === direction)
  }

  function waitStatus(path, status) {
    return waitForRead(api, path, (record) => record.status === status)
  }
}
