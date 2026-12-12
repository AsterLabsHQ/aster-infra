import assert from 'node:assert/strict'
import { createProjectWithDefinition, enqueueNode, startPilot, submitNode } from './harness.mjs'
import { waitForRead } from './cross-helpers.mjs'

await run(await startPilot('cross-space-flow-prerequisite'))

async function run({ suffix, actors, api }) {
  const source = await api('POST', '/spaces', { name: '子项验收空间 ' + suffix })
  const target = await api('POST', '/spaces', { name: '发布审批空间 ' + suffix })
  await api('PUT', '/spaces/' + source.id + '/members/' + actors.memberA, { role: 'member' })
  await api('PUT', '/spaces/' + target.id + '/members/' + actors.memberA, { role: 'admin' })
  const guarded = statusWorkflow('release', '发布状态流', ['reviewer'])
  const manuallyReviewed = nodeWorkflow('manual-gate', '会签发布流程', 'review', '会签发布', 'all')
  const automaticallyReleased = nodeWorkflow('auto-gate', '自动发布流程', 'release', '自动发布', 'automatic')
  const lateRelease = nodeWorkflow('late-gate', '分阶段发布流程', 'prepare', '准备发布', 'any')
  lateRelease.nodeFlow.nodes.push({ id: 'release-late', name: '准备后自动发布', completion: 'automatic', roleIds: [] })
  lateRelease.nodeFlow.edges.push({ from: 'prepare', to: 'release-late' })
  const sourceReview = nodeWorkflow('check-node', '子项节点评审', 'source-check', '子项评审', 'any')
  sourceReview.nodeFlow.nodes.push({
    id: 'source-next', name: '发布准备', completion: 'any', roleIds: ['reviewer'], returnToNodeIds: ['source-check'],
  })
  sourceReview.nodeFlow.edges.push({ from: 'source-check', to: 'source-next' })
  const [sourceProject, targetProject] = await Promise.all([
    makeProject(source, 'subtask', [statusWorkflow('check', '子项验收流程'), sourceReview, statusWorkflow('other', '无关流程')]),
    makeProject(target, 'release', [guarded, manuallyReviewed, automaticallyReleased, lateRelease]),
  ])
  await api('PUT', '/projects/' + targetProject.id + '/members/' + actors.memberA, { role: 'admin' })
  const relations = (space) => '/spaces/' + space.id + '/cross-space-relations'
  const relation = await api('POST', relations(source), {
    name: '子项验收约束发布', reverseName: '发布关联子项',
    source: { spaceId: source.id, projectId: sourceProject.id, typeId: 'subtask', workflowIds: ['check', 'check-node', 'other'] },
    target: { spaceId: target.id, projectId: targetProject.id, typeId: 'release', workflowIds: ['release', 'manual-gate', 'auto-gate', 'late-gate'] },
  })
  await api('POST', relations(target) + '/' + relation.id + ':accept', { expectedRevision: relation.revision }, { role: 'memberA' })
  await api('DELETE', '/spaces/' + source.id + '/members/' + actors.memberA)
  const sync = (space) => relations(space) + '/' + relation.id + '/sync'
  const forward = '/source_to_target'
  const authorized = await api('PUT', sync(source) + forward + '/flow-grant', {
    expectedRevision: 0, enabled: true, workflowIds: ['check', 'check-node'],
  })

  const checked = { workflowId: 'check-node', kind: 'node_completed', nodeId: 'source-check' }
  await api('PUT', sync(target) + forward + '/flow-rules', {
    expectedRevision: 0, expectedGrantRevision: authorized.grant.revision, enabled: true,
    rules: [
      { name: '发布状态前验收全部子项', mode: 'prerequisite',
        source: { workflowId: 'check', kind: 'status_transition', fromStatusId: 'todo', toStatusId: 'done' },
        target: { workflowId: 'release', fromStatusId: 'todo', toStatusId: 'done' } },
      { name: '完成会签前验收全部子项', mode: 'prerequisite', source: checked,
        target: { workflowId: 'manual-gate', nodeId: 'review' } },
      { name: '自动发布前验收全部子项', mode: 'prerequisite', source: checked,
        target: { workflowId: 'auto-gate', nodeId: 'release' } },
      { name: '准备后自动发布前验收全部子项', mode: 'prerequisite', source: checked,
        target: { workflowId: 'late-gate', nodeId: 'release-late' } },
    ],
  }, { role: 'memberA' })
  const configured = (await api('GET', sync(target) + '/flows', undefined, { role: 'memberA' })).items
    .find(({ direction }) => direction === 'source_to_target')
  assert.equal(configured.rule.rules.length, 4)
  assert.ok(configured.rule.rules.every(({ mode }) => mode === 'prerequisite'))
  assert.equal(configured.targetWorkflows.some(({ id }) => id === 'release'), false)
  assert.ok(configured.prerequisiteTargetWorkflows.some(({ id }) => id === 'release'))

  const first = await create(sourceProject, 'subtask', '验收子项一', 'check')
  const second = await create(sourceProject, 'subtask', '验收子项二', 'check')
  const firstReview = await create(sourceProject, 'subtask', '评审子项一', 'check-node', [actors.admin])
  const secondReview = await create(sourceProject, 'subtask', '评审子项二', 'check-node', [actors.admin])
  const unrelated = await create(sourceProject, 'subtask', '不在前置流程中的子项', 'other')
  const status = await create(targetProject, 'release', '发布状态', 'release', [actors.admin])
  const manual = await create(targetProject, 'release', '会签发布', 'manual-gate', [actors.admin, actors.memberA])
  const auto = await create(targetProject, 'release', '自动发布', 'auto-gate')
  const late = await create(targetProject, 'release', '准备后自动发布', 'late-gate', [actors.memberA])
  const statusPath = recordPath(targetProject, status)
  const manualPath = recordPath(targetProject, manual)
  const autoPath = recordPath(targetProject, auto)
  const latePath = recordPath(targetProject, late)
  const runs = sync(target) + forward + '/runs'

  assert.equal((await transition(statusPath, status, 409)).code, 'cross_space_flow_prerequisite_unmet')
  for (const origin of [first, second, firstReview, secondReview, unrelated]) {
    for (const destination of [status, manual, auto]) await link(origin, destination)
  }
  await link(firstReview, late)
  await link(secondReview, late)
  assert.equal(nodeState(await api('GET', latePath + '/node-flow'), 'release-late'), 'inactive')
  const withdrawManual = await submitVotes(manualPath)

  await transition(recordPath(sourceProject, first), first)
  const blocked = await transition(statusPath, status, 409)
  assert.equal(blocked.code, 'cross_space_flow_prerequisite_unmet')
  assert.ok(!JSON.stringify(blocked).includes(second.id))
  await transition(recordPath(sourceProject, second), second)
  assert.equal((await transition(statusPath, status)).status, 'done')

  const firstReviewPath = recordPath(sourceProject, firstReview)
  const secondReviewPath = recordPath(sourceProject, secondReview)
  const receiptsBeforeFirstReview = (await api('GET', runs, undefined, { role: 'memberA' })).items
  await submitNode(api, firstReviewPath, 'source-check')
  await waitReceipt('prerequisite_unmet', receiptsBeforeFirstReview.map(({ id }) => id))
  assert.equal((await api('GET', autoPath + '/node-flow')).nodes[0].state, 'active')
  await withdrawManual()
  await submitNode(api, secondReviewPath, 'source-check')
  await waitReceipt('applied')
  assert.equal((await api('GET', autoPath + '/node-flow')).nodes[0].state, 'completed')
  const completed = await submitNode(api, manualPath, 'review')
  assert.equal(completed.nodes[0].state, 'completed')
  assert.deepEqual(completed.nodes[0].confirmedMemberIds.sort(), [actors.admin, actors.memberA].sort())
  assert.equal((await api('GET', recordPath(sourceProject, unrelated))).status, 'todo')
  const receipts = (await api('GET', runs, undefined, { role: 'memberA' })).items
  assert.ok(receipts.every(({ kind }) => kind === 'node_completion'))

  const lateBefore = await api('GET', latePath + '/node-flow', undefined, { role: 'memberA' })
  assert.equal(nodeState(lateBefore, 'prepare'), 'active')
  assert.equal(nodeState(lateBefore, 'release-late'), 'inactive')
  await submitNode(api, latePath, 'prepare', { role: 'memberA' })
  const lateAfter = await waitForCompletion(latePath, 'release-late')
  await waitReceipt('applied', receipts.map(({ id }) => id))
  assert.equal(lateAfter.status, 'done')
  assert.equal(lateAfter.attempts.filter(({ nodeId }) => nodeId === 'release-late').length, 1)

  const linkedLate = await create(targetProject, 'release', '已完成子项随后关联', 'auto-gate')
  const linkedLatePath = recordPath(targetProject, linkedLate)
  assert.equal(nodeState(await api('GET', linkedLatePath + '/node-flow'), 'release'), 'active')
  await link(firstReview, linkedLate)
  assert.equal((await waitForCompletion(linkedLatePath, 'release')).status, 'done')

  const returned = await create(targetProject, 'release', '来源退回后的会签', 'manual-gate', [actors.admin, actors.memberA])
  const lateAfterReturn = await create(targetProject, 'release', '来源退回后准备发布', 'late-gate', [actors.memberA])
  for (const destination of [returned, lateAfterReturn]) {
    await link(firstReview, destination)
    await link(secondReview, destination)
  }
  await submitNode(api, firstReviewPath, 'source-next', {
    action: 'return', targetNodeId: 'source-check', reason: '评审需重新确认',
    until: flow => nodeState(flow, 'source-check') === 'active',
  })
  const returnedPath = recordPath(targetProject, returned)
  const withdrawReturned = await submitVotes(returnedPath)
  const lateAfterReturnPath = recordPath(targetProject, lateAfterReturn)
  const receiptsBeforeBlockedArrival = (await api('GET', runs, undefined, { role: 'memberA' })).items
  await submitNode(api, lateAfterReturnPath, 'prepare', { role: 'memberA' })
  await waitReceipt('prerequisite_unmet', receiptsBeforeBlockedArrival.map(({ id }) => id))
  assert.equal(nodeState(await api('GET', lateAfterReturnPath + '/node-flow'), 'release-late'), 'active')

  const unlinkedLate = await create(targetProject, 'release', '移除未完成关联后发布', 'auto-gate')
  const unlinkedLatePath = recordPath(targetProject, unlinkedLate)
  const blockingLink = await link(firstReview, unlinkedLate)
  const receiptsBeforeSecondLink = (await api('GET', runs, undefined, { role: 'memberA' })).items
  await link(secondReview, unlinkedLate)
  await waitReceipt('prerequisite_unmet', receiptsBeforeSecondLink.map(({ id }) => id))
  assert.equal(nodeState(await api('GET', unlinkedLatePath + '/node-flow'), 'release'), 'active')
  await api('DELETE', firstReviewPath + '/cross-space-links/' + blockingLink.id, undefined, { status: 204 })
  assert.equal((await waitForCompletion(unlinkedLatePath, 'release')).status, 'done')

  assert.equal(nodeState(await api('GET', returnedPath + '/node-flow'), 'review'), 'active')
  await withdrawReturned()
  await submitNode(api, firstReviewPath, 'source-check')
  assert.equal((await waitForCompletion(lateAfterReturnPath, 'release-late')).status, 'done')
  const afterReturn = await submitNode(api, returnedPath, 'review')
  assert.deepEqual(afterReturn.nodes[0].confirmedMemberIds.sort(), [actors.admin, actors.memberA].sort())

  const afterWithdrawal = await create(targetProject, 'release', '撤权后的发布', 'release', [actors.admin])
  await link(first, afterWithdrawal)
  const afterPath = recordPath(targetProject, afterWithdrawal)
  await api('PUT', sync(source) + forward + '/flow-grant', {
    expectedRevision: authorized.grant.revision, enabled: false,
  })
  assert.equal((await transition(afterPath, afterWithdrawal, 409)).code, 'cross_space_flow_prerequisite_unmet')
  await api('PUT', sync(target) + forward + '/flow-rules', {
    expectedRevision: configured.rule.revision, expectedGrantRevision: authorized.grant.revision + 1, enabled: false,
  }, { role: 'memberA' })
  assert.equal((await transition(afterPath, afterWithdrawal)).status, 'done')
  console.log('cross-space prerequisite: all linked items, final vote gate, late arrival, linking and unlinking, source return and reconfirmation, and revocation')
  await verifySystemSource()

  async function verifySystemSource() {
    const [requestSpace, reviewSpace, deliverySpace] = await Promise.all([
      api('POST', '/spaces', { name: '联动触发空间 ' + suffix }),
      api('POST', '/spaces', { name: '系统评审空间 ' + suffix }),
      api('POST', '/spaces', { name: '收敛审批空间 ' + suffix }),
    ])
    await api('PUT', '/spaces/' + deliverySpace.id + '/members/' + actors.memberA, { role: 'admin' })
    const automaticReview = nodeWorkflow('auto-review', '系统评审流程', 'review', '系统评审', 'automatic')
    automaticReview.nodeFlow.nodes.push({ id: 'manual-followup', name: '后续人工处理', completion: 'any', roleIds: ['reviewer'] })
    automaticReview.nodeFlow.edges.push({ from: 'review', to: 'manual-followup' })
    const [requestProject, reviewProject, deliveryProject] = await Promise.all([
      makeProject(requestSpace, 'request', [statusWorkflow('request', '触发状态流程')]),
      makeProject(reviewSpace, 'review', [automaticReview]),
      makeProject(deliverySpace, 'delivery', [
        nodeWorkflow('aggregate', '汇总审批流程', 'aggregate', '汇总审批', 'automatic'),
        statusWorkflow('direct', '直接回放状态流'),
      ]),
    ])
    await api('PUT', '/projects/' + deliveryProject.id + '/members/' + actors.memberA, { role: 'admin' })
    const reviewRelation = await grantChainRelation(requestProject, 'request', ['request'], reviewProject, 'review', ['auto-review'], '触发请求关联评审')
    const deliveryRelation = await grantChainRelation(reviewProject, 'review', ['auto-review'], deliveryProject, 'delivery', ['aggregate', 'direct'], '系统评审关联交付')
    await api('PUT', reviewRelation.receiverPath + '/flow-rules', {
      expectedRevision: 0, expectedGrantRevision: reviewRelation.grantRevision, enabled: true,
      rules: [{
        name: '请求通过时直接完成系统评审',
        source: { workflowId: 'request', kind: 'status_transition', fromStatusId: 'todo', toStatusId: 'done' },
        target: { workflowId: 'auto-review', nodeId: 'review' },
      }],
    })

    await api('PUT', deliveryRelation.receiverPath + '/flow-rules', {
      expectedRevision: 0, expectedGrantRevision: deliveryRelation.grantRevision, enabled: true,
      rules: [
        { name: '各项系统评审完成后汇总', mode: 'prerequisite',
          source: { workflowId: 'auto-review', kind: 'node_completed', nodeId: 'review' },
          target: { workflowId: 'aggregate', nodeId: 'aggregate' } },
        { name: '独立的后续节点直接流转',
          source: { workflowId: 'auto-review', kind: 'node_activated', nodeId: 'manual-followup' },
          target: { workflowId: 'direct', fromStatusId: 'todo', toStatusId: 'done' } },
      ],
    }, { role: 'memberA' })

    const aggregate = await create(deliveryProject, 'delivery', '等待两个系统评审完成', 'aggregate')
    const direct = await create(deliveryProject, 'delivery', '观察直接规则回放', 'direct')
    const aggregatePath = recordPath(deliveryProject, aggregate)
    const directPath = recordPath(deliveryProject, direct)
    const sources = []
    for (const label of ['第一项', '第二项']) {
      const request = await create(requestProject, 'request', label + '触发请求', 'request')
      const review = await create(reviewProject, 'review', label + '系统评审', 'auto-review', [actors.admin])
      await linkRecords(requestProject, request, reviewProject, review, reviewRelation.id)
      await linkRecords(reviewProject, review, deliveryProject, aggregate, deliveryRelation.id)
      await linkRecords(reviewProject, review, deliveryProject, direct, deliveryRelation.id)
      sources.push({ request, review })
    }

    const chainRuns = deliveryRelation.receiverPath + '/runs'
    await waitForRead(api, chainRuns, ({ items }) =>
      items.length > 0 && items.every(({ status, code }) => status === 'skipped' && code === 'prerequisite_unmet'))
    assert.equal(nodeState(await api('GET', aggregatePath + '/node-flow'), 'aggregate'), 'active')
    for (const [index, { request, review }] of sources.entries()) {
      const initialRunIds = (await api('GET', chainRuns, undefined, { role: 'memberA' })).items.map(({ id }) => id)
      await transition(recordPath(requestProject, request), request)
      const expectedCode = index === 0 ? 'prerequisite_unmet' : 'applied'
      await waitReceipt(expectedCode, initialRunIds, chainRuns)

      const reviewPath = recordPath(reviewProject, review)
      const reviewFlow = await api('GET', reviewPath + '/node-flow')
      assert.equal(nodeState(reviewFlow, 'review'), 'completed')
      assert.equal(nodeState(reviewFlow, 'manual-followup'), 'active')
      const reviewHistory = (await api('GET', reviewPath + '/history')).items
      assert.ok(reviewHistory.some(({ type, actor, data }) =>
        type === 'work_item.node_completed' && actor.name === '跨空间流程联动' && data.nodeId === 'review'))
      const newRuns = (await api('GET', chainRuns, undefined, { role: 'memberA' })).items.filter(({ id }) => !initialRunIds.includes(id))
      assert.deepEqual(newRuns.map(({ kind, code }) => ({ kind, code })), [{ kind: 'node_completion', code: expectedCode }])

      const observedDirect = await api('GET', directPath)
      assert.equal(observedDirect.status, 'todo')
      assert.equal(observedDirect.revision, direct.revision)
      assert.equal(nodeState(await api('GET', aggregatePath + '/node-flow'), 'aggregate'), index === 0 ? 'active' : 'completed')
    }
    const aggregateHistory = (await api('GET', aggregatePath + '/history', undefined, { role: 'memberA' })).items
    assert.equal(aggregateHistory.filter(({ type, actor, data }) =>
      type === 'work_item.node_completed' && actor.name === '跨空间流程联动' && data.nodeId === 'aggregate').length, 1)
    console.log('cross-space prerequisite: chained system completion, all-source gate, and direct trigger replay suppression')
  }

  async function grantChainRelation(from, sourceType, sourceWorkflows, to, targetType, targetWorkflows, name) {
    const sourceCatalog = '/spaces/' + from.spaceId + '/cross-space-relations'
    const targetCatalog = '/spaces/' + to.spaceId + '/cross-space-relations'
    const chain = await api('POST', sourceCatalog, {
      name, reverseName: name + '反向关系',
      source: { spaceId: from.spaceId, projectId: from.id, typeId: sourceType, workflowIds: sourceWorkflows },
      target: { spaceId: to.spaceId, projectId: to.id, typeId: targetType, workflowIds: targetWorkflows },
    })
    const receiverRelation = targetCatalog + '/' + chain.id
    await api('POST', receiverRelation + ':accept', { expectedRevision: chain.revision })
    const grant = await api('PUT', sourceCatalog + '/' + chain.id + '/sync' + forward + '/flow-grant', {
      expectedRevision: 0, enabled: true, workflowIds: sourceWorkflows,
    })
    return { id: chain.id, grantRevision: grant.grant.revision, receiverPath: receiverRelation + '/sync' + forward }
  }

  function statusWorkflow(id, name, roleIds) {
    return { id, key: id, name, initialStatusId: 'todo', statuses: [
      { id: 'todo', name: '待处理', category: 'todo' },
      { id: 'done', name: '已通过', category: 'done' },
    ], transitions: [{ from: 'todo', to: 'done', roleIds }] }
  }

  function nodeWorkflow(id, name, nodeId, nodeName, completion) {
    const flow = statusWorkflow(id, name)
    return { ...flow, statuses: [...flow.statuses, { id: 'doing', name: '处理中', category: 'in_progress' }], transitions: [], nodeFlow: {
      startNodeId: nodeId, inProgressStatusId: 'doing', completedStatusId: 'done',
      nodes: [{ id: nodeId, name: nodeName, completion, roleIds: completion === 'automatic' ? [] : ['reviewer'] }], edges: [],
    } }
  }

  function makeProject(space, typeId, workflows) {
    return createProjectWithDefinition(api, { name: space.name + '项目', spaceId: space.id }, { workflows, roles: [
      { id: 'reviewer', key: 'reviewer', name: '审批负责人', multiple: true },
    ], types: [{
      id: typeId, key: typeId, name: typeId, fieldBindings: [], roleIds: ['reviewer'],
      workflowIds: workflows.map(({ id }) => id), defaultWorkflowId: workflows[0].id,
    }] })
  }

  function recordPath(project, record) {
    return '/projects/' + project.id + '/records/' + record.id
  }

  function create(project, typeId, title, workflowId, members) {
    return api('POST', '/projects/' + project.id + '/records', { typeId, title, workflowId,
      ...(members ? { roleAssignments: { reviewer: members } } : {}) })
  }

  function link(origin, destination) {
    return linkRecords(sourceProject, origin, targetProject, destination, relation.id)
  }

  function linkRecords(fromProject, origin, toProject, destination, relationId) {
    return api('POST', recordPath(fromProject, origin) + '/cross-space-links', {
      relationId, targetProjectId: toProject.id, targetRecordId: destination.id,
    })
  }

  function transition(path, record, status) {
    return api('PATCH', path, { revision: record.revision, status: 'done' }, { status })
  }

  async function submitVotes(path) {
    // Pending opinions stay private. Withdraw the final vote while the gate is closed,
    // then submit it again once every linked prerequisite is complete.
    const revision = (await api('GET', path)).revision
    const first = await enqueueNode(api, path, 'review', { role: 'memberA' })
    const afterFirst = await api('GET', path + '/node-flow')
    assert.equal(nodeState(afterFirst, 'review'), 'active')
    assert.deepEqual(afterFirst.nodes[0].confirmedMemberIds, [])
    const last = await enqueueNode(api, path, 'review')
    assert.equal(first.expiresAt, undefined)
    assert.equal(last.expiresAt, undefined)
    return async () => {
      const current = await api('GET', path + '/node-flow')
      assert.equal(nodeState(current, 'review'), 'active')
      assert.deepEqual(current.nodes[0].confirmedMemberIds, [])
      assert.equal(current.nodes[0].attempt, afterFirst.nodes[0].attempt)
      assert.equal((await api('GET', path)).revision, revision)
      const endpoint = '/projects/' + targetProject.id + '/record-node-intents/' + last.id + ':withdraw'
      assert.deepEqual(await api('POST', endpoint, undefined, { status: 202 }), last)
    }
  }

  function nodeState(flow, nodeId) {
    return flow.nodes.find((node) => node.nodeId === nodeId).state
  }

  function waitForCompletion(path, nodeId) {
    return waitForRead(api, path + '/node-flow', flow => nodeState(flow, nodeId) === 'completed')
  }

  function waitReceipt(code, existingIds = [], receiptPath = runs) {
    return waitForRead(api, receiptPath, ({ items }) =>
      items.some(item => item.code === code && !existingIds.includes(item.id)))
  }
}
