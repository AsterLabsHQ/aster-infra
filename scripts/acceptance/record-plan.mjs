import assert from 'node:assert/strict'
import { createProject, enqueueNode, eventually, publishProjectDefinition, startPilot, submitNode } from './harness.mjs'
import { planVersion, startSchedule } from './planning-helpers.mjs'

const externalReviewPreset = {
  id: 'external-review', peerKey: 'review-source', nodeId: 'audit', direction: 'peer_to_local',
  sourceDate: 'start', targetDate: 'start', offsetWorkdays: 3,
}

async function activityRevision(api, path, activityId, options) {
  const current = await api('GET', path + '/plan/activity-revision?activityId=' + encodeURIComponent(activityId), undefined, options)
  assert.equal(current.activityId, activityId)
  return current.revision
}

const planRecordKey = id => 'record:' + id
const rowsByID = plan => Object.fromEntries(plan.rows.map(row => [row.id, row]))
const fs = predecessorId => ({ predecessorId, kind: 'finish_to_start' })
const ff = predecessorId => ({ predecessorId, kind: 'finish_to_finish' })
const scheduled = (edge, scheduleLinked = true) => ({ ...edge, scheduleLinked })

// A changed schedule input refreshes the proof on every activity in the plan.
function assertOnlyScheduleRevisionChanged(current, previous) {
  assert.match(previous.scheduleRevision, /^[a-f0-9]{64}$/)
  assert.match(current.scheduleRevision, /^[a-f0-9]{64}$/)
  assert.notEqual(current.scheduleRevision, previous.scheduleRevision)
  assert.deepEqual(current, { ...previous, scheduleRevision: current.scheduleRevision })
}

function assertRowsAfterScheduleChange(current, previous) {
  assert.equal(current.length, previous.length)
  for (const [i, row] of previous.entries()) {
    if (row.kind === 'node' || row.kind === 'task') {
      assertOnlyScheduleRevisionChanged(current[i], row)
    } else {
      assert.deepEqual(current[i], row)
    }
  }
}

await run(await startPilot('record-plan'))

async function run({ suffix, api, actors }) {
  const space = await api('POST', '/spaces', { name: '计划表空间 ' + suffix })
  const group = await api('POST', '/tenant/permission-groups', { name: '计划审计组 ' + suffix, memberIds: [actors.admin] })
  const name = '交付计划模板 ' + suffix
  const template = await api('POST', '/templates', {
    spaceId: space.id, name, draftOnly: true,
  })
  const draftPath = '/templates/' + template.id + '/draft'
  const blank = await api('GET', draftPath)
  const kind = (id, name, extras = {}) => ({ id, key: id, name, roleIds: [], workflowIds: [], fieldBindings: [], ...extras })
  const deliveryWorkflow = {
    id: 'delivery-flow', key: 'delivery-flow', name: '发布流程', initialStatusId: 'waiting', transitions: [],
    statuses: [{ id: 'waiting', name: '筹备', category: 'todo' }, { id: 'active', name: '推进中', category: 'in_progress' },
      { id: 'done', name: '已交付', category: 'done' }],
    nodeFlow: {
      startNodeId: 'prepare', inProgressStatusId: 'active', completedStatusId: 'done',
      nodes: [
        { id: 'prepare', name: '准备节点', completion: 'any', roleIds: ['publisher'] },
        { id: 'publish', name: '发布节点', completion: 'any', roleIds: ['publisher'] },
        { id: 'audit', name: '复审节点', completion: 'any', roleIds: ['publisher'] },
      ],
      edges: [{ from: 'prepare', to: 'publish' }, { from: 'prepare', to: 'audit' }],
      crossProjectDateRulePresets: [externalReviewPreset],
    },
  }
  const draft = await api('PUT', draftPath, {
    draftRevision: blank.draftRevision, name,
    definition: {
      ...blank.definition,
      roles: [{ id: 'publisher', key: 'publisher', name: '交付负责人' }],
      types: [
        kind('delivery', '产品交付', { roleIds: ['publisher'], workflowIds: ['delivery-flow', 'fast-delivery'], defaultWorkflowId: 'delivery-flow' }),
        kind('task', '交付子任务', { isTask: true }),
        kind('restricted-task', '内部子任务', { isTask: true, readGroupIds: [group.id] }),
        kind('locked-task', '限编辑子任务', { isTask: true, actionPolicy: { update: { creator: true } } }),
      ],
      workflows: [deliveryWorkflow, { ...deliveryWorkflow, id: 'fast-delivery', key: 'fast-delivery', name: '快速发布流程' }],
    },
    taskTemplates: [{ id: 'delivery-pack', parentTypeId: 'delivery', name: '交付工序', items: [
      { id: 'build', title: '实现产品', typeId: 'task', durationWorkdays: 1 },
      { id: 'test', title: '验收质量', typeId: 'task', durationWorkdays: 1, dependsOn: ['build'] },
    ] }],
  })
  const release = await api('POST', draftPath + ':publish', { draftRevision: draft.draftRevision })
  const config = { name: '交付计划 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: release.revision }
  const project = await createProject(api, config)
  const projectPath = '/projects/' + project.id
  await api('PUT', projectPath + '/members/' + actors.memberA, { role: 'editor' })
  await api('PUT', projectPath + '/members/' + actors.viewer, { role: 'viewer' })
  const recordPath = (id) => projectPath + '/records/' + id
  const parent = await api('POST', projectPath + '/records', {
    title: '版本交付计划', typeId: 'delivery', roleAssignments: { publisher: [actors.memberA] },
  })
  const tasks = await api('POST', recordPath(parent.id) + '/task-templates/delivery-pack:apply', {
    anchorDate: '2026-12-04', scheduleDirection: 'forward',
  })
  const [build, test] = tasks.items
  const concealed = await api('POST', projectPath + '/records', {
    ownerId: parent.id, title: '受限审核事项', typeId: 'restricted-task',
  })
  const concealedChild = await api('POST', projectPath + '/records', {
    ownerId: concealed.id, title: '隐藏层级中的子项', typeId: 'task',
  })
  const planPath = recordPath(parent.id) + '/plan'
  const member = { role: 'memberA' }
  const overview = await api('GET', planPath, undefined, member)

  assert.equal(overview.canEdit, true)
  assert.deepEqual(overview.settings, { nodeSchedules: [], milestones: [] })
  assert.deepEqual(new Set(overview.rows.map(({ recordId }) => recordId)), new Set([parent.id, build.id, test.id]))
  const rootKey = planRecordKey(parent.id)
  const initialRows = rowsByID(overview)
  assert.equal(initialRows[rootKey].kind, 'work_item')
  assert.equal(initialRows[planRecordKey(test.id)].parentId, rootKey)
  assert.equal(initialRows[planRecordKey(build.id)].baseDurationWorkdays, 1)
  assert.deepEqual(initialRows[planRecordKey(test.id)].predecessorIds, [planRecordKey(build.id)])
  assert.deepEqual(initialRows[planRecordKey(test.id)].taskDependencies, [
    { predecessorId: build.id, kind: 'finish_to_start', scheduleLinked: true },
  ])
  const prepare = 'node:' + parent.id + ':prepare'
  const publish = 'node:' + parent.id + ':publish'
  assert.ok(Number.isFinite(Date.parse(initialRows[prepare].actualStartAt)))
  assert.deepEqual(initialRows[publish].predecessorIds, [prepare])
  const privileged = await api('GET', planPath)
  assert.equal(rowsByID(privileged)[planRecordKey(concealedChild.id)].parentId, planRecordKey(concealed.id))
  await api('GET', recordPath(concealed.id) + '/plan', undefined, { role: 'viewer', status: 404 })
  const initial = {
    recordRevision: privileged.recordRevision, revision: privileged.settings.revision,
    nodeSchedules: [{ nodeId: 'prepare', schedule: { startDate: '2026-12-04', dueDate: '2026-12-07', estimateMinutes: 180 } }],
    milestones: [],
  }
  const denied = await api('GET', planPath, undefined, { role: 'viewer' })
  assert.equal(denied.canEdit, false)
  await api('PUT', planPath, initial, { role: 'viewer', status: 403 })
  const saved = await api('PUT', planPath, initial)
  assert.notEqual(saved.revision, initial.revision)
  const stale = await api('PUT', planPath, initial, { status: 409 })
  assert.equal(stale.code, 'stale_record_plan_revision')
  const changedSettings = await api('PUT', planPath, {
    recordRevision: privileged.recordRevision, revision: saved.revision,
    nodeSchedules: [{ nodeId: 'prepare', schedule: { ...initial.nodeSchedules[0].schedule, dueDate: '2026-12-08' } }],
    milestones: [{ id: 'release', title: '版本交付', date: '2026-12-09' }],
  })
  assert.notEqual(changedSettings.revision, saved.revision)
  assert.equal((await api('GET', planPath)).settings.revision, changedSettings.revision)
  const changed = await api('GET', planPath, undefined, member)
  assert.equal(changed.recordRevision, overview.recordRevision)
  assert.equal(changed.settings.milestones[0].title, '版本交付')
  const marker = changed.rows.find(({ kind }) => kind === 'milestone')
  assert.deepEqual(marker.schedule, { startDate: '2026-12-09', dueDate: '2026-12-09' })
  assert.deepEqual(rowsByID(changed)[prepare].schedule, { ...initial.nodeSchedules[0].schedule, dueDate: '2026-12-08' })
  assert.ok(!denied.rows.some(({ recordId }) => recordId === concealedChild.id))
  const read = id => api('GET', recordPath(id), undefined, member)
  const edit = async (id, changes, status = 200) => api('PATCH', recordPath(id), {
    revision: (await read(id)).revision, ...changes,
  }, { ...member, status })
  const edited = await edit(build.id, { schedule: { startDate: '2026-12-07' } })
  const updated = await api('GET', planPath, undefined, member)
  assert.deepEqual(rowsByID(updated)[planRecordKey(build.id)].schedule, edited.schedule)
  const before = await api('GET', planPath)
  await submitNode(api, recordPath(parent.id), 'prepare', member)
  const completed = await api('GET', planPath, undefined, member)
  assert.ok(Number.isFinite(Date.parse(rowsByID(completed)[prepare].actualEndAt)))
  assert.ok(Number.isFinite(Date.parse(rowsByID(completed)[publish].actualStartAt)))
  const staleRecord = await api('PUT', planPath, { ...before.settings, recordRevision: before.recordRevision }, { status: 409 })
  assert.equal(staleRecord.code, 'stale_revision')

  const dependencyPath = (id) => planPath + '/task-dependencies/' + id

  const beforeStart = await edit(test.id, { status: 'in_progress' }, 409)
  assert.equal(beforeStart.code, 'task_predecessors_incomplete')
  const revisionFor = id => activityRevision(api, recordPath(parent.id), planRecordKey(id))
  const cycle = await api('PATCH', dependencyPath(build.id), {
    revision: await revisionFor(build.id), set: [fs(test.id)],
  }, { status: 409 })
  assert.equal(cycle.code, 'task_dependency_cycle')
  const revision = await revisionFor(test.id)
  const dependency = { revision, set: [scheduled(ff(build.id), false)] }
  await api('PATCH', dependencyPath(test.id), dependency, { role: 'viewer', status: 403 })
  const hiddenDependency = await api('PATCH', dependencyPath(test.id), {
    revision: await activityRevision(api, recordPath(parent.id), planRecordKey(test.id), member), set: [ff(concealed.id)],
  }, { ...member, status: 404 })
  assert.equal(hiddenDependency.code, 'task_dependency_endpoint_not_found')
  const updatedDependency = await api('PATCH', dependencyPath(test.id), dependency)
  assert.notEqual(updatedDependency.revision, revision)
  assert.equal((await api('GET', planPath)).settings.revision, changedSettings.revision)
  const equivalent = await api('PATCH', dependencyPath(test.id), {
    revision: updatedDependency.revision, set: [ff(build.id)],
  })
  assert.equal(equivalent.revision, updatedDependency.revision)
  assert.equal(rowsByID(denied)[planRecordKey(test.id)].canEditTaskDependencies ?? false, false)
  const afterDependency = await api('GET', planPath, undefined, member)
  const testRow = rowsByID(afterDependency)[planRecordKey(test.id)]
  assert.deepEqual(testRow.taskDependencies, [scheduled(ff(build.id), false)])
  const staleDependency = await api('PATCH', dependencyPath(test.id), { revision, remove: [build.id] }, { status: 409 })
  assert.equal(staleDependency.code, 'stale_revision')
  assert.equal((await edit(test.id, { status: 'in_progress' })).status, 'in_progress')
  const beforeFinish = await edit(test.id, { status: 'done' }, 409)
  assert.equal(beforeFinish.code, 'task_predecessors_incomplete_for_finish')
  await edit(build.id, { status: 'in_progress' })
  await edit(build.id, { status: 'done' })
  assert.equal((await edit(test.id, { status: 'done' })).status, 'done')
  await api('PATCH', dependencyPath(test.id), { revision: await revisionFor(test.id), remove: [build.id] })
  const without = await api('GET', planPath, undefined, member)
  assert.equal(rowsByID(without)[planRecordKey(test.id)].taskDependencies, undefined)
  await api('PATCH', dependencyPath(test.id), { revision: await revisionFor(test.id), set: [fs(build.id)] })
  const restored = await api('GET', planPath, undefined, member)
  assert.deepEqual(rowsByID(restored)[planRecordKey(test.id)].taskDependencies, [scheduled(fs(build.id))])
  const nextBatch = await api('POST', projectPath + '/records', { ownerId: parent.id, title: '第二批交付', typeId: 'task' }, member)
  const repeatedBuild = await api('POST', projectPath + '/records', { ownerId: nextBatch.id, title: build.title, typeId: 'task' }, member)
  const locked = await api('POST', projectPath + '/records', { ownerId: parent.id, title: '仅创建者可编辑', typeId: 'locked-task' })
  const rowAccess = rowsByID(await api('GET', planPath, undefined, member))
  assert.equal(rowAccess[planRecordKey(locked.id)].canEditTaskDependencies ?? false, false)
  assert.equal(rowAccess[planRecordKey(nextBatch.id)].canEditTaskDependencies, true)
  await api('PATCH', dependencyPath(nextBatch.id), { revision: await revisionFor(nextBatch.id), set: [fs(repeatedBuild.id)] })
  const repeated = await api('GET', planPath, undefined, member)
  assert.deepEqual(rowsByID(repeated)[planRecordKey(nextBatch.id)].taskDependencies, [scheduled(fs(repeatedBuild.id))])

  await verifyMixedDependencies({ api, actors, projectPath, recordPath, parent, concealed, member, edit })
  await verifyStartDependencies({ api, actors, member, projectPath, recordPath, edit })
  await verifyCrossProjectDependencies({ api, actors, space, template, release, projectPath, recordPath })
  await verifyPresets({ api, actors, projectPath, recordPath, draftPath, name, release, concealedPlanPath: planPath })
  assert.equal(rowsByID(await api('GET', planPath, undefined, member))[planRecordKey(build.id)].baseDurationWorkdays, 1)
  console.log('record plan: visibility, scoped revisions, dependency gates, joint scheduling, workflow and template presets')
}

// The API acknowledges submission with 202. Inspect committed state while the
// gate is closed, then withdraw the pending opinion before releasing the gate.
async function assertBlockedConfirmation(api, projectPath, path, nodeId, actors) {
  const member = { role: 'memberA' }
  const independent = await api('POST', projectPath + '/records', {
    title: '独立节点可提交 ' + path.split('/').at(-1), typeId: 'delivery', taskTemplate: { skip: true },
    roleAssignments: { publisher: [actors.memberA] },
  })
  const readFlow = () => api('GET', path + '/node-flow', undefined, member)
  const before = await readFlow()
  const receipt = await enqueueNode(api, path, nodeId, member)
  // Wait for a later intent in this same project to commit before checking
  // the gated node. A read immediately after the 202 can precede any worker.
  await submitNode(api, projectPath + '/records/' + independent.id, 'prepare', member)
  const current = await readFlow()
  const blocked = current.nodes.find(node => node.nodeId === nodeId)
  assert.equal(blocked.state, 'active')
  assert.deepEqual(blocked.confirmedMemberIds, [])
  assert.deepEqual(current, before)
  const withdrawn = await api('POST', projectPath + '/record-node-intents/' + receipt.id + ':withdraw',
    undefined, { ...member, status: 202 })
  assert.deepEqual(withdrawn, receipt)
  assert.deepEqual(await readFlow(), before)
}

async function verifyMixedDependencies({ api, actors, projectPath, recordPath, parent, concealed, member, edit }) {
  const path = recordPath(parent.id)
  const planPath = path + '/plan'
  const dependencyPath = id => planPath + '/task-dependencies/' + id
  const publish = 'node:' + parent.id + ':publish'
  const plan = () => api('GET', planPath)
  const initial = await plan()
  const change = async (targetId, changes, status = 200) => api('PATCH', planPath + '/activity-dependencies', {
    targetId, revision: await activityRevision(api, path, targetId), ...changes,
  }, { status })
  const audit = 'node:' + parent.id + ':audit'
  const makeTask = (title) => api('POST', projectPath + '/records', { ownerId: parent.id, title, typeId: 'task' }, member)
  const materials = await makeTask('复核材料')
  const notes = await makeTask('发布说明')
  const postReview = await makeTask('发布复盘')
  const linkedTask = planRecordKey(materials.id)
  const notesKey = planRecordKey(notes.id)
  const postReviewKey = planRecordKey(postReview.id)
  const nodeRevision = rowsByID(initial)[publish].activityRevision
  assert.equal(nodeRevision, await activityRevision(api, path, publish))
  const attached = await change(publish, { set: [scheduled(ff(linkedTask), false)] })
  const withMaterial = await plan()
  const nodeRow = rowsByID(withMaterial)[publish]
  assert.notEqual(nodeRow.activityRevision, nodeRevision)
  assert.equal(nodeRow.activityRevision, attached.revision)
  assert.equal(withMaterial.settings.revision, initial.settings.revision)
  assert.deepEqual(nodeRow.activityDependencies, [scheduled(ff(linkedTask), false)])
  const staleActivity = await change(publish, { revision: nodeRevision, set: [ff(audit)] }, 409)
  assert.equal(staleActivity.code, 'stale_revision')
  const activityPath = planPath + '/activity-dependencies'
  const hiddenEdge = await api('PATCH', activityPath, {
    revision: await activityRevision(api, path, publish, member), targetId: publish, set: [ff(planRecordKey(concealed.id))],
  }, { ...member, status: 404 })
  assert.equal(hiddenEdge.code, 'plan_activity_dependency_endpoint_not_found')
  await api('PATCH', activityPath, {
    targetId: publish, revision: attached.revision, set: [ff(audit)],
  }, { role: 'viewer', status: 403 })
  const withAudit = await change(publish, { set: [ff(audit)] })
  const notesLinked = await change(notesKey, { set: [fs(publish)] })
  await change(postReviewKey, { set: [ff(publish)] })
  assert.equal(withAudit.recordId, parent.id)
  assert.equal(notesLinked.recordId, notes.id)
  const mixedCycle = await api('PATCH', dependencyPath(materials.id), {
    revision: await activityRevision(api, path, linkedTask), set: [ff(notes.id)],
  }, { status: 409 })
  assert.equal(mixedCycle.code, 'task_dependency_cycle')

  const notesBlocked = await edit(notes.id, { status: 'in_progress' }, 409)
  assert.equal(notesBlocked.code, 'plan_activity_predecessors_incomplete_for_start')
  await edit(postReview.id, { status: 'in_progress' })
  const reviewBlocked = await edit(postReview.id, { status: 'done' }, 409)
  assert.equal(reviewBlocked.code, 'plan_activity_predecessors_incomplete_for_finish')
  await assertBlockedConfirmation(api, projectPath, path, 'publish', actors)
  await edit(materials.id, { status: 'in_progress' })
  await edit(materials.id, { status: 'done' })
  await assertBlockedConfirmation(api, projectPath, path, 'publish', actors)
  await submitNode(api, path, 'audit', member)
  const publishDone = await submitNode(api, path, 'publish', member)
  assert.equal(publishDone.status, 'done')
  const notesStarted = await edit(notes.id, { status: 'in_progress' })
  const reviewDone = await edit(postReview.id, { status: 'done' })
  assert.equal(notesStarted.status, 'in_progress')
  assert.equal(reviewDone.status, 'done')

  await change(publish, { remove: [linkedTask] })
  const finalPlan = await api('GET', planPath, undefined, member)
  assert.deepEqual(rowsByID(finalPlan)[publish].activityDependencies, [scheduled(ff(audit))])
  const readerRows = rowsByID(await api('GET', planPath, undefined, { role: 'viewer' }))
  assert.equal(readerRows[publish].canEditActivityDependencies ?? false, false)
}

async function verifyStartDependencies({ api, actors, member, projectPath, recordPath, edit }) {
  const startParent = await api('POST', projectPath + '/records', {
    title: '节点启动依赖验收', typeId: 'delivery', roleAssignments: { publisher: [actors.memberA] },
  })
  const gate = await api('POST', projectPath + '/records', { ownerId: startParent.id, title: '发布前置任务', typeId: 'task' }, member)
  const removableGate = await api('POST', projectPath + '/records', { ownerId: startParent.id, title: '可解除的复审前置', typeId: 'task' }, member)
  const startPlanPath = recordPath(startParent.id) + '/plan'
  const startFlowPath = recordPath(startParent.id) + '/node-flow'
  const startActivityPath = startPlanPath + '/activity-dependencies'
  const startKey = (id) => 'node:' + startParent.id + ':' + id
  const startNode = (nodeFlow, id) => nodeFlow.nodes.find(({ nodeId }) => nodeId === id)
  const startPlan = () => api('GET', startPlanPath, undefined, member)
  const getStartFlow = () => api('GET', startFlowPath, undefined, member)
  const startRecord = recordPath(startParent.id)
  const update = async (id, changes, status = 200) => api('PATCH', startActivityPath, {
    targetId: startKey(id), revision: await activityRevision(api, startRecord, startKey(id)), ...changes,
  }, { status })
  const impossible = await update('prepare', { set: [fs(planRecordKey(gate.id))] }, 409)
  assert.equal(impossible.code, 'plan_activity_dependency_predecessor_incomplete')
  await update('publish', { set: [fs(planRecordKey(gate.id))] })
  const nodeStartDraft = await startPlan()
  assert.deepEqual(rowsByID(nodeStartDraft)[startKey('publish')].activityDependencies, [scheduled(fs(planRecordKey(gate.id)))])
  const auditGates = await update('audit', { set: [fs(startKey('publish')), fs(planRecordKey(removableGate.id))] })
  assert.equal(await activityRevision(api, startRecord, startKey('audit')), auditGates.revision)
  const waiting = await submitNode(api, startRecord, 'prepare', member)
  assert.equal(waiting.status, 'active')
  for (const id of ['publish', 'audit']) {
    assert.equal(startNode(waiting, id).state, 'waiting')
    assert.equal(startNode(waiting, id).attempt, 0)
    assert.equal(waiting.attempts.some(({ nodeId }) => nodeId === id), false)
    assert.equal(startNode(waiting, id).canSubmit, undefined)
  }
  const waitingRows = rowsByID(await startPlan())
  assert.equal(waitingRows[startKey('publish')].status, 'waiting')
  assert.equal(waitingRows[startKey('publish')].actualStartAt, undefined)

  await edit(gate.id, { status: 'in_progress' })
  await edit(gate.id, { status: 'done' })
  const woke = await eventually(getStartFlow, flow => startNode(flow, 'publish').state === 'active', 'publish activation')
  assert.equal(startNode(woke, 'publish').attempt, 1)
  assert.equal(startNode(woke, 'publish').state, 'active')
  assert.equal(startNode(woke, 'audit').state, 'waiting')
  const justStarted = rowsByID(await startPlan())[startKey('publish')]
  assert.ok(Number.isFinite(Date.parse(justStarted.actualStartAt)))
  assert.equal(justStarted.actualStartAt, woke.attempts.find(({ nodeId }) => nodeId === 'publish').openedAt)
  const publishFirst = await submitNode(api, startRecord, 'publish', member)
  assert.equal(startNode(publishFirst, 'audit').state, 'waiting')
  await update('audit', { remove: [planRecordKey(removableGate.id)] })
  const afterRemoval = await eventually(getStartFlow, flow => startNode(flow, 'audit').state === 'active', 'removed dependency')
  assert.equal(startNode(afterRemoval, 'audit').attempt, 1)
  assert.equal(startNode(afterRemoval, 'audit').state, 'active')
  assert.equal((await submitNode(api, startRecord, 'audit', member)).status, 'done')
}

async function verifyCrossProjectDependencies({ api, actors, space, template, release, projectPath, recordPath }) {
  const peerConfig = { name: '跨项目 WBS 上游', spaceId: space.id, templateId: template.id, templateRevision: release.revision }
  const peer = await createProject(api, peerConfig)
  const peerPath = '/projects/' + peer.id
  const memberPath = peerPath + '/members/' + actors.memberA
  const member = { role: 'memberA' }
  const target = await api('POST', projectPath + '/records', { typeId: 'task', title: '跨项目下游任务' }, member)
  const predecessor = await api('POST', peerPath + '/records', { typeId: 'task', title: '跨项目上游任务' })
  const route = (path) => path + '/plan/cross-project-dependencies'
  const targetRoute = route(recordPath(target.id))
  const predecessorPath = peerPath + '/records/' + predecessor.id
  const targetId = 'record:' + target.id
  const currentRevision = options => activityRevision(api, recordPath(target.id), targetId, options)
  const edit = {
    revision: await currentRevision(), targetId, kind: 'finish_to_start',
    predecessor: { projectId: peer.id, rootRecordId: predecessor.id, activityId: 'record:' + predecessor.id },
  }
  const invisible = await api('PATCH', targetRoute, { ...edit, revision: await currentRevision(member) }, { ...member, status: 404 })
  assert.equal(invisible.code, 'cross_project_plan_dependency_not_found')
  const unknownPeer = await api('PATCH', targetRoute, {
    ...edit, predecessor: { ...edit.predecessor, rootRecordId: target.id, activityId: targetId },
  }, { status: 404 })
  assert.equal(unknownPeer.code, 'cross_project_plan_dependency_not_found')
  await api('PUT', memberPath, { role: 'editor' })
  const denied = await api('PATCH', targetRoute, { ...edit, revision: await currentRevision(member) }, { ...member, status: 403 })
  assert.equal(denied.code, 'record_plan_topology_admin_required')
  const changed = await api('PATCH', targetRoute, edit)
  assert.notEqual(changed.revision, edit.revision)
  const incoming = await api('GET', targetRoute, undefined, member)
  assert.equal(incoming.items.length, 1)
  assert.deepEqual(incoming.items[0].predecessor, edit.predecessor)
  assert.deepEqual(await api('GET', route(predecessorPath), undefined, member), incoming)
  const start = { revision: (await api('GET', recordPath(target.id), undefined, member)).revision, status: 'in_progress' }
  const blocked = await api('PATCH', recordPath(target.id), start, { ...member, status: 409 })
  assert.equal(blocked.code, 'plan_activity_predecessors_incomplete_for_start')
  await api('DELETE', memberPath, undefined, { status: 204 })
  assert.deepEqual(await api('GET', targetRoute, undefined, member), { items: [] })
  const underway = await api('PATCH', predecessorPath, { revision: predecessor.revision, status: 'in_progress' })
  await api('PATCH', predecessorPath, { revision: underway.revision, status: 'done' })
  const started = await api('PATCH', recordPath(target.id), start, member)
  assert.equal(started.status, 'in_progress')

  const nextRoot = await api('POST', projectPath + '/records', {
    typeId: 'delivery', title: '跨项目节点启动', roleAssignments: { publisher: [actors.memberA] }, taskTemplate: { skip: true },
  })
  const sourceRoot = await api('POST', peerPath + '/records', {
    typeId: 'delivery', title: '跨项目上游节点', roleAssignments: { publisher: [actors.admin] },
  })
  const nextPath = recordPath(nextRoot.id)
  const sourceRootPath = peerPath + '/records/' + sourceRoot.id
  const getFlow = (path, options) => api('GET', path + '/node-flow', undefined, options)
  const node = (flow, nodeId) => flow.nodes.find((item) => item.nodeId === nodeId)
  const publish = 'node:' + nextRoot.id + ':publish'
  await api('PATCH', route(nextPath), {
    revision: await activityRevision(api, nextPath, publish), targetId: publish, kind: 'finish_to_start',
    predecessor: { projectId: peer.id, rootRecordId: sourceRoot.id, activityId: 'node:' + sourceRoot.id + ':prepare' },
  })
  await submitNode(api, nextPath, 'prepare', member)
  const waiting = await submitNode(api, nextPath, 'audit', member)
  assert.equal(node(waiting, 'publish').state, 'waiting')
  await submitNode(api, sourceRootPath, 'prepare')
  const activated = await eventually(() => getFlow(nextPath, member), state => node(state, 'publish').state === 'active', 'cross-project wakeup')
  assert.equal(node(activated, 'publish').state, 'active')
  assert.equal(node(activated, 'publish').attempt, node(waiting, 'publish').attempt + 1)
  const history = await api('GET', nextPath + '/history', undefined, member)
  const activation = history.items.find(({ type, data }) => type === 'work_item.node_activated' && data.nodeId === 'publish')
  assert.equal(activation.actor.kind, 'system')
  assert.equal(activation.actor.name, '系统')

  assert.equal(incoming.items[0].scheduleLinked, false)
  const scopePath = (path) => path + '/plan/schedule-scope'
  const localScope = await api('GET', scopePath(predecessorPath))
  assert.equal(localScope.mode, 'local')
  assert.equal(localScope.plans.length, 1)
  assert.equal(localScope.plans[0].activityCount, 1)
  await api('PATCH', targetRoute, { ...edit, revision: await currentRevision(), scheduleLinked: true })
  assert.equal((await api('GET', targetRoute)).items[0].scheduleLinked, true)
  const jointScope = await api('GET', scopePath(recordPath(target.id)))
  assert.equal(jointScope.mode, 'joint')
  assert.equal(jointScope.plans.length, 2)
  assert.deepEqual(await api('GET', scopePath(predecessorPath)), jointScope)
  const hiddenScope = await api('GET', scopePath(recordPath(target.id)), undefined, { ...member, status: 403 })
  assert.equal(hiddenScope.code, 'record_plan_schedule_authority_required')
  assert.equal(JSON.stringify(hiddenScope).includes(peer.id), false)

  // Retain authority on the requested project but not on its peer.
  const peerAdmins = peerPath + '/members/'
  await api('PUT', peerAdmins + actors.memberB, { role: 'admin' })
  await api('PUT', peerAdmins + actors.admin, { role: 'editor' })
  try {
    const incomplete = await api('GET', scopePath(recordPath(target.id)), undefined, { status: 409 })
    assert.equal(incomplete.code, 'record_plan_schedule_incomplete_scope')
    assert.equal(JSON.stringify(incomplete).includes(peer.id), false)
  } finally {
    await api('PUT', peerAdmins + actors.admin, { role: 'admin' }, { role: 'memberB' })
  }
  const schedule = {
    plans: jointScope.plans.map(({ projectId, recordId }) => ({ projectId, recordId })),
    anchorDate: '2026-12-14',
    direction: 'forward',
    durations: [{ ...edit.predecessor, workdays: 2 }],
  }
  const scheduleRoute = '/cross-project-plan-schedules:'
  await api('POST', scheduleRoute + 'preview', schedule, { ...member, status: 403 })
  const reviewed = await api('POST', scheduleRoute + 'preview', schedule)
  const rows = new Map(reviewed.plans.flatMap((plan) => plan.items.map((item) => [item.rowId, item.schedule])))
  assert.deepEqual(rows.get('record:' + predecessor.id), { startDate: '2026-12-14', dueDate: '2026-12-15' })
  assert.deepEqual(rows.get('record:' + target.id), { startDate: '2026-12-16', dueDate: '2026-12-16' })
  assert.equal((await api('GET', recordPath(target.id))).schedule, undefined)
  const applied = await api('POST', scheduleRoute + 'apply', {
    ...schedule, plans: [...schedule.plans].reverse(), previewHash: reviewed.previewHash,
  })
  assert.equal(applied.changedCount, 2)
  assert.match(applied.applicationId, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/)
  assert.deepEqual((await api('GET', predecessorPath)).schedule, rows.get('record:' + predecessor.id))
  assert.deepEqual((await api('GET', recordPath(target.id))).schedule, rows.get('record:' + target.id))
  const undo = { applicationId: applied.applicationId }
  await api('POST', scheduleRoute + 'undo', undo, { ...member, status: 403 })
  const undone = await api('POST', scheduleRoute + 'undo', undo)
  assert.equal(undone.changedCount, 2)
  assert.equal(undone.applicationId, undefined)
  assert.equal((await api('GET', predecessorPath)).schedule, undefined)
  assert.equal((await api('GET', recordPath(target.id))).schedule, undefined)
  assert.deepEqual(await api('POST', scheduleRoute + 'undo', undo), undone)

  const single = {
    plans: schedule.plans,
    direction: 'forward',
    change: { ...edit.predecessor, date: '2026-12-17', workdays: 2 },
  }
  const singlePreview = await api('POST', scheduleRoute + 'preview', single)
  const singleItems = new Map(singlePreview.plans.flatMap((plan) => plan.items.map((item) => [item.rowId, item])))
  const requested = singleItems.get(edit.predecessor.activityId)
  const affected = singleItems.get(edit.targetId)
  assert.equal(requested.reason, 'requested')
  assert.equal(affected.reason, 'dependency')
  assert.deepEqual(affected.relatedActivities, [edit.predecessor])
  assert.deepEqual(requested.schedule, { startDate: '2026-12-17', dueDate: '2026-12-18' })
  assert.deepEqual(affected.schedule, { startDate: '2026-12-21', dueDate: '2026-12-21' })
  const singleApplied = await api('POST', scheduleRoute + 'apply', { ...single, previewHash: singlePreview.previewHash })
  assert.equal(singleApplied.changedCount, 2)
  assert.deepEqual((await api('GET', recordPath(target.id))).schedule, affected.schedule)
  await api('POST', scheduleRoute + 'undo', { applicationId: singleApplied.applicationId })
  assert.equal((await api('GET', predecessorPath)).schedule, undefined)
  assert.equal((await api('GET', recordPath(target.id))).schedule, undefined)

  const runtimeOnly = await api('PATCH', targetRoute, { ...edit, revision: await currentRevision(), scheduleLinked: false })
  assert.equal((await api('GET', scopePath(recordPath(target.id)))).mode, 'local')
  const rulesPath = (path) => path + '/plan/cross-project-date-rules'
  const rule = {
    targetId: edit.targetId, source: edit.predecessor, revision: runtimeOnly.revision,
    sourceDate: 'start', targetDate: 'start', offsetWorkdays: 3, plans: schedule.plans,
  }
  const savedRule = await api('PATCH', rulesPath(recordPath(target.id)), rule)
  assert.notEqual(savedRule.revision, runtimeOnly.revision)
  const listedRules = await api('GET', rulesPath(recordPath(target.id)))
  assert.equal(listedRules.items.length, 1)
  assert.equal(listedRules.items[0].offsetWorkdays, 3)
  assert.deepEqual(listedRules.items[0].source, edit.predecessor)
  assert.deepEqual(await api('GET', rulesPath(predecessorPath)), listedRules)
  assert.deepEqual(await api('GET', rulesPath(recordPath(target.id)), undefined, member), { items: [] })
  const ruleScope = await api('GET', scopePath(predecessorPath))
  assert.equal(ruleScope.mode, 'joint')
  assert.deepEqual(ruleScope.plans.map(({ projectId, recordId }) => ({ projectId, recordId })), schedule.plans)
  const rulePreview = await api('POST', scheduleRoute + 'preview', single)
  const ruleImpact = rulePreview.plans.flatMap((plan) => plan.items).find((item) => item.rowId === edit.targetId)
  assert.deepEqual(ruleImpact.schedule, { startDate: '2026-12-22', dueDate: '2026-12-22' })
  const ruleApplied = await api('POST', scheduleRoute + 'apply', { ...single, previewHash: rulePreview.previewHash })
  assert.equal(ruleApplied.changedCount, 2)
  assert.deepEqual((await api('GET', recordPath(target.id))).schedule, ruleImpact.schedule)
  await api('POST', scheduleRoute + 'undo', { applicationId: ruleApplied.applicationId })
  const afterRuleUndo = await api('GET', recordPath(target.id))
  assert.equal(afterRuleUndo.schedule, undefined)
  await api('PATCH', rulesPath(recordPath(target.id)), {
    targetId: edit.targetId, source: edit.predecessor, revision: await currentRevision(),
    sourceDate: 'start', targetDate: 'start', remove: true,
  })
  assert.deepEqual(await api('GET', rulesPath(recordPath(target.id))), { items: [] })
  const disconnected = await api('POST', scheduleRoute + 'preview', single, { status: 409 })
  assert.equal(disconnected.code, 'record_plan_schedule_incomplete_scope')
  assert.equal((await api('GET', scopePath(predecessorPath))).mode, 'local')

  const workflowPlan = await api('GET', nextPath + '/plan')
  assert.deepEqual(workflowPlan.crossProjectDateRulePresets, [externalReviewPreset])
  assert.deepEqual(await api('GET', rulesPath(nextPath)), { items: [] })
  const peerRevision = () => activityRevision(api, predecessorPath, edit.predecessor.activityId)
  const presetInput = {
    revision: workflowPlan.recordRevision,
    bindings: [{ ...edit.predecessor, key: externalReviewPreset.peerKey, revision: await peerRevision() }],
    plans: [
      { projectId: incoming.items[0].target.projectId, recordId: nextRoot.id },
      { projectId: peer.id, recordId: predecessor.id },
    ],
  }
  const applyPresetPath = rulesPath(nextPath) + ':apply-presets'
  await api('POST', applyPresetPath, presetInput, { ...member, status: 403 })
  const presetApplied = await api('POST', applyPresetPath, presetInput)
  assert.equal(presetApplied.changedCount, 1)
  const presetRules = await api('GET', rulesPath(nextPath))
  assert.equal(presetRules.items[0].target.activityId, 'node:' + nextRoot.id + ':audit')
  assert.deepEqual(presetRules.items[0].source, edit.predecessor)
  const repeated = await api('POST', applyPresetPath, {
    ...presetInput, revision: presetApplied.revision, bindings: [{ ...presetInput.bindings[0], revision: await peerRevision() }],
  })
  assert.equal(repeated.changedCount, 0)
  const presetScope = await api('GET', scopePath(nextPath))
  const presetPreview = await api('POST', scheduleRoute + 'preview', {
    plans: presetScope.plans.map(({ projectId, recordId }) => ({ projectId, recordId })),
    anchorDate: '2026-12-17', direction: 'forward',
  })
  const audit = presetPreview.plans.flatMap((plan) => plan.items).find((row) => row.rowId === presetRules.items[0].target.activityId)
  assert.equal(audit.schedule.startDate, '2026-12-22')

  const defaultBinding = { workflowId: 'delivery-flow', key: externalReviewPreset.peerKey, ...edit.predecessor }
  const defaultInput = { ...peerConfig, name: '带排期默认绑定的项目', crossProjectDateRuleBindings: [defaultBinding] }
  const defaultPreview = await api('POST', '/projects:preview', defaultInput)
  assert.equal(defaultPreview.canCreate, true)
  assert.ok(defaultPreview.dependencies.crossProjectDateRuleSlots.some(({ workflowId, key }) => workflowId === defaultBinding.workflowId && key === defaultBinding.key))
  const configured = await api('POST', '/projects', { ...defaultInput, previewHash: defaultPreview.previewHash })
  const configuredPath = '/projects/' + configured.id
  assert.deepEqual((await api('POST', configuredPath + '/records:query', {})).items, [])
  const bindingPath = configuredPath + '/cross-project-date-rule-bindings'
  const defaults = await api('GET', bindingPath)
  assert.deepEqual(defaults.bindings, [defaultBinding])
  const configuredRecord = { typeId: 'delivery', title: '自动绑定的交付', taskTemplate: { skip: true } }
  const automatic = await api('POST', configuredPath + '/records', configuredRecord)
  const automaticPath = configuredPath + '/records/' + automatic.id
  const pending = (await api('GET', automaticPath + '/plan')).pendingCrossProjectDateRules
  assert.ok(pending?.revision && !pending.needsReview)
  assert.deepEqual((await api('GET', rulesPath(automaticPath))).items, [])
  const applyPending = rulesPath(automaticPath) + '/pending:apply'
  const unscheduled = await api('POST', applyPending, { revision: pending.revision }, { status: 409 })
  assert.equal(unscheduled.code, 'record_plan_pending_date_rules_source_unscheduled')
  await api('PATCH', predecessorPath, {
    revision: (await api('GET', predecessorPath)).revision, schedule: { startDate: '2026-12-17', dueDate: '2026-12-17' },
  })
  await api('POST', applyPending, { revision: pending.revision }, { status: 204 })
  const appliedPlan = await api('GET', automaticPath + '/plan')
  assert.equal(appliedPlan.pendingCrossProjectDateRules, undefined)
  assert.equal(appliedPlan.rows.find(row => row.nodeId === 'audit').schedule.startDate, '2026-12-22')
  const automaticRules = await api('GET', rulesPath(automaticPath))
  assert.equal(automaticRules.items[0].target.activityId, 'node:' + automatic.id + ':audit')
  assert.deepEqual(automaticRules.items[0].source, edit.predecessor)
  const automaticScope = await api('GET', scopePath(automaticPath))
  assert.equal(automaticScope.mode, 'joint')
  assert.equal(automaticScope.plans.length, 3, 'include the peer and its previously bound work item')
  const cleared = await api('PUT', bindingPath, { expectedRevision: defaults.revision, expectedConfigRevision: defaults.configRevision, bindings: [] })
  assert.equal(cleared.revision, defaults.revision + 1)
  const plain = await api('POST', configuredPath + '/records', { ...configuredRecord, title: '停用绑定后创建' })
  assert.equal((await api('GET', configuredPath + '/records/' + plain.id + '/plan')).pendingCrossProjectDateRules, undefined)
  assert.deepEqual(await api('GET', rulesPath(configuredPath + '/records/' + plain.id)), { items: [] })
  assert.deepEqual(await api('GET', rulesPath(automaticPath)), automaticRules)
}

async function verifyDateRules(api, path) {
  const read = () => api('GET', path)
  const replace = (plan, rules, options) => api('PUT', path + '/date-rules', {
    recordRevision: plan.recordRevision, revision: plan.settings.revision, rules,
  }, options)
  const inherited = await read()
  const [rule] = inherited.dateRules
  const cycle = { ...rule, sourceRowId: rule.targetRowId, targetRowId: rule.sourceRowId }
  assert.equal((await replace(inherited, [cycle], { status: 409 })).code, 'record_plan_schedule_cycle')
  await replace(inherited, [], { role: 'viewer', status: 403 })
  assert.deepEqual(await read(), inherited)

  const options = { direction: 'forward', anchorDate: '2026-12-07' }
  const before = await startSchedule(api, path, options)
  const rules = [{ ...rule, offsetWorkdays: 3 }]
  const saved = await replace(inherited, rules)
  const changed = await read()
  assert.equal(changed.dateRulesOverridden, true)
  assert.deepEqual(changed.dateRules, rules)
  assert.equal(changed.settings.revision, saved.revision)
  assert.equal((await before.apply(409)).code, 'stale_record_plan_schedule_preview')
  const after = await startSchedule(api, path, options)
  assert.equal(after.item(rule.targetRowId).schedule.startDate, '2026-12-11')

  const cleared = await replace(changed, [])
  const disabled = await read()
  assert.equal(disabled.dateRulesOverridden, true)
  assert.equal(disabled.dateRules, undefined)
  assert.equal((await replace(disabled, [])).revision, cleared.revision)
  await replace(disabled, null)
  const restored = await read()
  assert.equal(restored.dateRulesOverridden, undefined)
  assert.deepEqual(restored.dateRules, inherited.dateRules)
}

async function verifyPresets({ api, actors, projectPath, recordPath, draftPath, name, release, concealedPlanPath }) {
  const member = { role: 'memberA' }
  const createDelivery = (title) => api('POST', projectPath + '/records', {
    title, typeId: 'delivery', roleAssignments: { publisher: [actors.memberA] },
  })
  const legacy = await createDelivery('预配置旧版实例')
  const publishedDependency = { targetNodeId: 'publish', predecessorNodeId: 'audit', kind: 'finish_to_start' }
  const { definition, draftRevision } = await api('GET', draftPath)
  const flow = definition.workflows.find(item => item.id === 'delivery-flow').nodeFlow
  const quick = definition.workflows.find(item => item.id === 'fast-delivery').nodeFlow
  flow.activityDependencies = [publishedDependency]
  quick.activityDependencies = [{ ...publishedDependency, scheduleLinked: false }]
  flow.scheduleRules = [{
    sourceNodeId: 'prepare', sourceDate: 'finish', targetNodeId: 'audit', targetDate: 'start', offsetWorkdays: 1,
  }]
  flow.nodes.find(node => node.id === 'audit').baseDurationWorkdays = 3
  const currentDraft = await api('PUT', draftPath, { draftRevision, definition, name })
  const publishedFlow = currentDraft.definition.workflows.find(({ id }) => id === 'delivery-flow').nodeFlow
  assert.deepEqual(publishedFlow.activityDependencies, [publishedDependency])
  assert.deepEqual(publishedFlow.crossProjectDateRulePresets, [externalReviewPreset])
  const fastWorkflow = currentDraft.definition.workflows.find(({ id }) => id === 'fast-delivery').nodeFlow
  assert.deepEqual(fastWorkflow.activityDependencies, [{ ...publishedDependency, scheduleLinked: false }])
  assert.deepEqual(publishedFlow.scheduleRules, [{
    sourceNodeId: 'prepare', sourceDate: 'finish', targetNodeId: 'audit', targetDate: 'start', offsetWorkdays: 1,
  }])
  assert.equal(publishedFlow.nodes.find(({ id }) => id === 'audit').baseDurationWorkdays, 3)

  const simulation = await api('POST', draftPath + ':simulate', {
    draftRevision: currentDraft.draftRevision, typeId: 'delivery', roleAssignments: { publisher: [actors.memberA] },
    steps: ['prepare', 'publish'].map((nodeId) => ({ actorId: actors.memberA, action: 'confirm', nodeId })),
  })
  assert.deepEqual(simulation.steps.map(({ accepted }) => accepted), [true, false])
  assert.equal(simulation.nodeFlow.nodes.find(({ nodeId }) => nodeId === 'publish').state, 'waiting')

  const version = await api('POST', draftPath + ':publish', { draftRevision: currentDraft.draftRevision })
  assert.equal(version.revision, release.revision + 1)
  await publishProjectDefinition(api, projectPath, currentDraft.definition)

  const fresh = await createDelivery('预配置新版实例')
  await verifyDateRules(api, recordPath(fresh.id) + '/plan')
  const override = await createDelivery('预配置独立调整实例')
  const nodeKey = (record, id) => 'node:' + record.id + ':' + id
  const node = (flow, id) => flow.nodes.find(({ nodeId }) => nodeId === id)
  const act = (record, nodeId) => submitNode(api, recordPath(record.id), nodeId, member)
  const getPlan = (record) => api('GET', recordPath(record.id) + '/plan', undefined, member)
  const nodeRow = (plan, record, id) => plan.rows.find(({ id: rowId }) => rowId === nodeKey(record, id))
  assert.equal((await getPlan(legacy)).dateRules, undefined)
  assert.deepEqual((await getPlan(fresh)).dateRules, [{
    sourceRowId: nodeKey(fresh, 'prepare'), sourceDate: 'finish',
    targetRowId: nodeKey(fresh, 'audit'), targetDate: 'start', offsetWorkdays: 1,
  }])
  assert.equal(nodeRow(await getPlan(legacy), legacy, 'audit').baseDurationWorkdays, undefined)
  assert.equal(nodeRow(await getPlan(fresh), fresh, 'audit').baseDurationWorkdays, 3)
  assert.equal(nodeRow(await getPlan(legacy), legacy, 'publish').activityDependencies, undefined)
  const linkedPreset = { predecessorId: nodeKey(fresh, 'audit'), kind: publishedDependency.kind, scheduleLinked: true }
  assert.deepEqual(nodeRow(await getPlan(fresh), fresh, 'publish').activityDependencies, [linkedPreset])
  assert.equal(node(await act(legacy, 'prepare'), 'publish').state, 'active')
  const waiting = await act(fresh, 'prepare')
  assert.equal(node(waiting, 'publish').state, 'waiting')
  assert.equal(node(await act(fresh, 'audit'), 'publish').state, 'active')

  const targetId = nodeKey(override, 'publish')
  await api('PATCH', recordPath(override.id) + '/plan/activity-dependencies', {
    revision: await activityRevision(api, recordPath(override.id), targetId, member),
    targetId, remove: [nodeKey(override, 'audit')],
  }, member)
  assert.equal(node(await act(override, 'prepare'), 'publish').state, 'active')
  assert.deepEqual(nodeRow(await getPlan(fresh), fresh, 'publish').activityDependencies, [linkedPreset])

  const fast = await api('POST', projectPath + '/records', {
    title: '只约束流转的流程预设', typeId: 'delivery', workflowId: 'fast-delivery',
    roleAssignments: { publisher: [actors.memberA] },
  })
  assert.deepEqual(nodeRow(await getPlan(fast), fast, 'publish').activityDependencies, [{
    predecessorId: nodeKey(fast, 'audit'), kind: publishedDependency.kind, scheduleLinked: false,
  }])
  const fastDates = await startSchedule(api, recordPath(fast.id) + '/plan', {
    anchorDate: '2026-12-04', direction: 'forward',
  })
  assert.equal(fastDates.item(nodeKey(fast, 'publish')).schedule.startDate, fastDates.item(nodeKey(fast, 'audit')).schedule.startDate)
  const undo = await fastDates.apply()
  assert.deepEqual(nodeRow(await getPlan(fast), fast, 'publish').schedule, fastDates.item(nodeKey(fast, 'publish')).schedule)
  await undo()
  assert.equal(nodeRow(await getPlan(fast), fast, 'publish').schedule, undefined)
  const fastWaiting = await act(fast, 'prepare')
  assert.equal(node(fastWaiting, 'publish').state, 'waiting')
  assert.equal(node(await act(fast, 'audit'), 'publish').state, 'active')

  await verifyLinkedSchedule({ api, actors, projectPath, recordPath, concealedPlanPath })

  const draft = await api('GET', draftPath)
  const pack = draft.configuration.taskTemplates.find(item => item.id === 'delivery-pack')
  pack.parentWorkflowId = 'delivery-flow'
  pack.defaultOnCreate = true
  pack.items.find(item => item.id === 'build').durationWorkdays = 4
  pack.nodeDependencies = [
    { taskItemId: 'build', nodeId: 'prepare', direction: 'task_before_node', kind: 'finish_to_start', scheduleLinked: false },
    { taskItemId: 'test', nodeId: 'audit', direction: 'node_before_task', kind: 'finish_to_start' },
    { taskItemId: 'test', nodeId: 'publish', direction: 'task_before_node', kind: 'finish_to_finish' },
  ]
  const saved = await api('PUT', draftPath, { draftRevision: draft.draftRevision, name, taskTemplates: [pack] })
  const { configuration } = await api('POST', draftPath + ':publish', { draftRevision: saved.draftRevision })
  const authored = configuration.taskTemplates.find(item => item.id === 'delivery-pack')
  assert.equal(authored.parentWorkflowId, 'delivery-flow')
  assert.equal(authored.defaultOnCreate, true)
  assert.equal(authored.items.find(({ id }) => id === 'build').durationWorkdays, 4)
  assert.deepEqual(authored.nodeDependencies, pack.nodeDependencies)
  const contentPath = projectPath + '/configuration'
  const { revision } = await api('GET', contentPath)
  await api('PUT', contentPath, { revision, taskTemplates: configuration.taskTemplates })
  await verifyTaskTemplate(api, actors, projectPath, recordPath)
}

async function verifyLinkedSchedule({ api, actors, projectPath, recordPath, concealedPlanPath }) {
  const member = { role: 'memberA' }
  const calendarPath = '/tenant/work-calendar'
  const calendar = await api('GET', calendarPath)
  const published = await api('PUT', calendarPath, {
    revision: calendar.revision, workingWeekdays: [1, 2, 3, 4, 5],
    rules: [{ date: '2026-12-05', working: true }, { date: '2026-12-07', working: false }],
  })
  try {
    await verifyBatchSchedule({ api, actors, projectPath, recordPath, concealedPlanPath, member, published })
    await verifyDirectScheduleDraft({ api, actors, projectPath, recordPath })
  } finally {
    await api('PUT', calendarPath, {
      revision: published.revision, workingWeekdays: calendar.workingWeekdays, rules: calendar.rules ?? [],
    })
  }
}

async function verifyBatchSchedule({ api, actors, projectPath, recordPath, concealedPlanPath, member, published }) {
  const root = await api('POST', projectPath + '/records', {
    title: '联动排期验收', typeId: 'delivery', roleAssignments: { publisher: [actors.memberA] },
  })
  const build = await api('POST', projectPath + '/records', {
    ownerId: root.id, title: '联动实施', typeId: 'task', schedule: { estimateMinutes: 75 },
  }, member)
  const review = await api('POST', projectPath + '/records', {
    ownerId: root.id, title: '联动验收', typeId: 'task',
  }, member)
  const planPath = recordPath(root.id) + '/plan'
  const previewPath = planPath + '/schedule:preview'
  const applyPath = planPath + '/schedule:apply'
  const getPlan = () => api('GET', planPath)
  const nodeKey = (id) => 'node:' + root.id + ':' + id
  const buildKey = 'record:' + build.id
  const reviewKey = 'record:' + review.id
  for (const [targetId, predecessorId, kind] of [
    [buildKey, nodeKey('prepare'), 'finish_to_start'],
    [reviewKey, nodeKey('publish'), 'finish_to_finish'],
  ]) {
    await api('PATCH', planPath + '/activity-dependencies', {
      targetId, revision: await activityRevision(api, recordPath(root.id), targetId), set: [{ predecessorId, kind }],
    })
  }
  const milestones = [{ id: 'delivery-point', title: '交付里程碑', date: '2026-12-11' }]
  await api('PUT', planPath, { ...await planVersion(api, planPath), nodeSchedules: [], milestones })
  const initial = await getPlan()
  const input = { anchorDate: '2026-12-04', direction: 'forward', durations: [{ rowId: buildKey, workdays: 2 }] }
  await api('POST', previewPath, input, { role: 'viewer', status: 403 })
  const incomplete = await api('POST', concealedPlanPath + '/schedule:preview', {
    anchorDate: input.anchorDate, direction: 'forward',
  }, { ...member, status: 403 })
  assert.equal(incomplete.code, 'record_plan_schedule_authority_required')

  const preview = await api('POST', previewPath, input)
  assert.equal(preview.calendarRevision, published.revision)
  assert.equal(preview.planRevision, 1)
  assert.equal((await api('POST', previewPath, input)).previewHash, preview.previewHash)
  const expected = [
    [nodeKey('prepare'), { startDate: '2026-12-04', dueDate: '2026-12-04' }],
    [nodeKey('audit'), { startDate: '2026-12-08', dueDate: '2026-12-10' }],
    [nodeKey('publish'), { startDate: '2026-12-11', dueDate: '2026-12-11' }],
    [buildKey, { startDate: '2026-12-05', dueDate: '2026-12-08', estimateMinutes: 75 }],
    [reviewKey, { startDate: '2026-12-11', dueDate: '2026-12-11' }],
  ]
  assert.deepEqual(new Map(preview.items.map(({ rowId, schedule }) => [rowId, schedule])), new Map(expected))
  const audit = preview.items.find(({ rowId }) => rowId === nodeKey('audit'))
  assert.equal(audit.baseDurationWorkdays, 3)
  assert.equal(audit.workdays, 3)
  assert.ok(preview.items.every(({ changed }) => changed))
  assert.deepEqual(await getPlan(), initial)
  const applied = await api('POST', applyPath, { ...input, previewHash: preview.previewHash })
  assert.equal(applied.planRevision, preview.planRevision + 1)
  const committed = await getPlan()
  assert.equal(committed.recordRevision, initial.recordRevision)
  assert.notEqual(committed.settings.revision, initial.settings.revision)
  assert.deepEqual(committed.settings.milestones, milestones)
  const committedRows = new Map(committed.rows.map((row) => [row.id, row]))
  for (const [id, schedule] of expected) assert.deepEqual(committedRows.get(id).schedule, schedule)
  for (const id of [buildKey, reviewKey]) {
    assert.notEqual(committedRows.get(id).recordRevision, initial.rows.find((row) => row.id === id).recordRevision)
  }
  const stale = await api('POST', applyPath, { ...input, previewHash: preview.previewHash }, { status: 409 })
  assert.equal(stale.code, 'stale_record_plan_schedule_preview')
  const unchanged = await api('POST', previewPath, input)
  assert.ok(unchanged.items.every(({ changed }) => !changed))
  assert.equal((await api('POST', applyPath, { ...input, previewHash: unchanged.previewHash })).changedCount, 0)
  assert.deepEqual(await getPlan(), committed)

  const rulesPath = planPath + '/date-rules'
  const payload = (plan, rules) => ({ recordRevision: plan.recordRevision, revision: plan.settings.revision, rules })
  const cycle = {
    sourceRowId: nodeKey('publish'), sourceDate: 'finish', targetRowId: nodeKey('prepare'), targetDate: 'start', offsetWorkdays: 0,
  }
  const rejectedCycle = await api('PUT', rulesPath, payload(committed, [cycle]), { status: 409 })
  assert.equal(rejectedCycle.code, 'record_plan_schedule_cycle')
  await api('PUT', rulesPath, payload(committed, []), { role: 'viewer', status: 403 })
  const concealed = await api('GET', concealedPlanPath)
  const rejectedHidden = await api('PUT', concealedPlanPath + '/date-rules', payload(concealed, []), { ...member, status: 403 })
  assert.equal(rejectedHidden.code, 'record_plan_settings_admin_required')

  await api('PUT', rulesPath, payload(committed, [{
    sourceRowId: nodeKey('prepare'), sourceDate: 'start', targetRowId: buildKey, targetDate: 'start', offsetWorkdays: 3,
  }]))
  const overridden = await getPlan()
  assert.notEqual(overridden.settings.revision, committed.settings.revision)
  assert.equal(overridden.dateRulesOverridden, true)
  assert.deepEqual(overridden.dateRules, [{
    sourceRowId: nodeKey('prepare'), sourceDate: 'start', targetRowId: buildKey, targetDate: 'start', offsetWorkdays: 3,
  }])
  assertRowsAfterScheduleChange(overridden.rows, committed.rows)
  const oldHash = await api('POST', applyPath, { ...input, previewHash: unchanged.previewHash }, { status: 409 })
  assert.equal(oldHash.code, 'stale_record_plan_schedule_preview')
  const overriddenPreview = await api('POST', previewPath, input)
  assert.equal(overriddenPreview.items.find(({ rowId }) => rowId === buildKey).schedule.startDate, '2026-12-09')
  assert.equal(overriddenPreview.items.find(({ rowId }) => rowId === nodeKey('audit')).schedule.startDate, '2026-12-05')
  const preserved = await api('PUT', planPath, {
    recordRevision: overridden.recordRevision, revision: overridden.settings.revision,
    nodeSchedules: overridden.settings.nodeSchedules, milestones: [],
  })
  const afterPlanEdit = await getPlan()
  assert.equal(afterPlanEdit.settings.revision, preserved.revision)
  assert.deepEqual(afterPlanEdit.dateRules, overridden.dateRules)
  const cleared = await api('PUT', rulesPath, payload(afterPlanEdit, []))
  const withoutRules = await getPlan()
  assert.equal(withoutRules.settings.revision, cleared.revision)
  assert.equal(withoutRules.dateRulesOverridden, true)
  assert.equal(withoutRules.dateRules, undefined)
  assert.equal((await api('PUT', rulesPath, payload(withoutRules, []))).revision, cleared.revision)
  await api('PUT', rulesPath, payload(withoutRules, null))
  const inherited = await getPlan()
  assert.equal(inherited.dateRulesOverridden, undefined)
  assert.deepEqual(inherited.dateRules, initial.dateRules)
  await verifyActivityScheduleChange({ api, planPath, getPlan, root, build, review, initial: inherited })
  await verifyScheduleKeepAndUndo({ api, member, projectPath, planPath, getPlan, recordPath, root, review })

  const standalone = await api('POST', projectPath + '/records', { typeId: 'task', title: '单项倒排验收' }, member)
  const backward = await startSchedule(api, recordPath(standalone.id) + '/plan', {
    anchorDate: '2026-12-07', direction: 'backward',
  })
  await backward.apply()
  const scheduledTask = await api('GET', recordPath(standalone.id), undefined, member)
  assert.notEqual(scheduledTask.revision, standalone.revision)
  assert.deepEqual(scheduledTask.schedule, { startDate: '2026-12-05', dueDate: '2026-12-05' })
}

async function verifyActivityScheduleChange({ api, planPath, getPlan, root, build, review, initial }) {
  const nodeKey = (id) => 'node:' + root.id + ':' + id
  const auditKey = nodeKey('audit')
  const publishKey = nodeKey('publish')
  const prepareKey = nodeKey('prepare')
  const reviewKey = 'record:' + review.id
  const buildKey = 'record:' + build.id
  const rows = (plan) => new Map(plan.rows.map((row) => [row.id, row]))
  const previewPath = planPath + '/schedule:preview'
  const applyPath = planPath + '/schedule:apply'
  const getPreview = (input, status = 200) => api('POST', previewPath, input, { status })
  const forward = { direction: 'forward', change: { rowId: auditKey, date: '2026-12-09' } }
  const noChangeInput = { direction: 'forward', change: { rowId: auditKey, date: '2026-12-08' } }
  const noChange = await getPreview(noChangeInput)
  assert.deepEqual(noChange.items.map(({ rowId, changed }) => [rowId, changed]), [[auditKey, false]])
  assert.equal((await api('POST', applyPath, { ...noChangeInput, previewHash: noChange.previewHash })).changedCount, 0)
  const cannotMove = await getPreview({
    direction: 'forward', change: { rowId: reviewKey, date: '2026-12-10' },
  }, 409)
  assert.equal(cannotMove.code, 'record_plan_schedule_change_conflict')
  const nonworking = await getPreview({ direction: 'forward', change: { rowId: auditKey, date: '2026-12-07' } }, 400)
  assert.equal(nonworking.code, 'record_plan_schedule_change_nonworking_date')

  const proposed = await getPreview(forward)
  assert.deepEqual(new Set(proposed.items.map(({ rowId }) => rowId)), new Set([auditKey, publishKey, reviewKey]))
  const source = proposed.items.find(({ rowId }) => rowId === auditKey)
  assert.equal(source.reason, 'requested')
  assert.deepEqual(source.schedule, { startDate: '2026-12-09', dueDate: '2026-12-11' })
  const affected = proposed.items.find(({ rowId }) => rowId === publishKey)
  assert.equal(affected.reason, 'dependency')
  assert.deepEqual(affected.relatedRowIds, [auditKey])
  assert.deepEqual(affected.schedule, { startDate: '2026-12-14', dueDate: '2026-12-14' })
  assert.ok(!proposed.items.some(item => item.rowId === buildKey))
  assert.deepEqual(await getPlan(), initial)
  await api('POST', applyPath, { ...forward, previewHash: proposed.previewHash })
  const moved = await getPlan()
  assert.notEqual(moved.settings.revision, initial.settings.revision)
  assertOnlyScheduleRevisionChanged(rows(moved).get(buildKey), rows(initial).get(buildKey))
  assertOnlyScheduleRevisionChanged(rows(moved).get(prepareKey), rows(initial).get(prepareKey))
  assert.equal(rows(moved).get(reviewKey).schedule.dueDate, '2026-12-14')
  const stale = await api('POST', applyPath, { ...forward, previewHash: proposed.previewHash }, { status: 409 })
  assert.equal(stale.code, 'stale_record_plan_schedule_preview')

  const backward = { direction: 'backward', change: { rowId: reviewKey, date: '2026-12-11' } }
  const reversed = await getPreview(backward)
  assert.deepEqual(new Set(reversed.items.map(({ rowId }) => rowId)), new Set([prepareKey, auditKey, publishKey, reviewKey]))
  assert.deepEqual(reversed.items.find(({ rowId }) => rowId === auditKey).schedule, rows(initial).get(auditKey).schedule)
  const applied = await api('POST', applyPath, { ...backward, previewHash: reversed.previewHash })
  assert.equal(applied.changedCount, 3)
  const restored = await getPlan()
  assertOnlyScheduleRevisionChanged(rows(restored).get(buildKey), rows(initial).get(buildKey))
  assert.deepEqual(rows(restored).get(reviewKey).schedule, rows(initial).get(reviewKey).schedule)
}

async function verifyScheduleKeepAndUndo({ api, member, projectPath, planPath, getPlan, recordPath, root, review }) {
  const nodeKey = (id) => 'node:' + root.id + ':' + id
  const reviewKey = 'record:' + review.id
  const auditKey = nodeKey('audit')
  const publishKey = nodeKey('publish')
  const rows = (plan) => new Map(plan.rows.map((row) => [row.id, row]))
  const previewPath = planPath + '/schedule:preview'
  const applyPath = planPath + '/schedule:apply'
  const current = await getPlan()
  await api('PATCH', recordPath(review.id), {
    revision: rows(current).get(reviewKey).recordRevision,
    schedule: { startDate: '2026-12-15', dueDate: '2026-12-15' },
  })
  const initial = await getPlan()
  const change = { rowId: auditKey, date: '2026-12-09' }
  const proposal = { direction: 'forward', change }
  const keptProposal = { direction: 'forward', change: { ...change, keepRowIds: [reviewKey] } }
  const conflict = await api('POST', previewPath, {
    direction: 'forward', change: { ...change, keepRowIds: [publishKey] },
  }, { status: 409 })
  assert.equal(conflict.code, 'record_plan_schedule_change_keep_conflict')
  const beforeKeep = await api('POST', previewPath, proposal)
  const kept = await api('POST', previewPath, keptProposal)
  const preserved = kept.items.find(({ rowId }) => rowId === reviewKey)
  assert.ok(preserved.fixed)
  assert.equal(preserved.changed, false)
  assert.deepEqual(preserved.schedule, rows(initial).get(reviewKey).schedule)
  const wrongHash = await api('POST', applyPath, { ...keptProposal, previewHash: beforeKeep.previewHash }, { status: 409 })
  assert.equal(wrongHash.code, 'stale_record_plan_schedule_preview')
  assert.deepEqual(await getPlan(), initial)
  assert.deepEqual(await api('POST', previewPath, keptProposal), kept)
  assert.deepEqual(await getPlan(), initial)
  const receipt = await api('POST', applyPath, { ...keptProposal, previewHash: kept.previewHash })
  const applied = await getPlan()
  assert.equal(rows(applied).get(publishKey).schedule.startDate, '2026-12-14')
  assertOnlyScheduleRevisionChanged(rows(applied).get(reviewKey), rows(initial).get(reviewKey))
  const restored = await api('POST', planPath + '/schedule:undo', { applicationId: receipt.applicationId })
  assert.equal(restored.planRevision, receipt.planRevision + 1)
  const undone = await getPlan()
  assert.notEqual(undone.settings.revision, applied.settings.revision)
  assert.deepEqual(undone.settings.nodeSchedules, initial.settings.nodeSchedules)
  assertRowsAfterScheduleChange(undone.rows, initial.rows)

  const locked = await api('POST', projectPath + '/records', {
    ownerId: root.id, title: '只读交付确认', typeId: 'locked-task',
    schedule: { startDate: '2026-12-16', dueDate: '2026-12-16' },
  })
  const lockedKey = 'record:' + locked.id
  await api('PATCH', planPath + '/activity-dependencies', {
    targetId: lockedKey, revision: await activityRevision(api, recordPath(root.id), lockedKey),
    set: [{ predecessorId: publishKey, kind: 'finish_to_finish' }],
  })
  const lockedPlan = await getPlan()
  const projected = await api('GET', planPath, undefined, member)
  assert.ok(!rows(projected).get(lockedKey).canEditTaskDependencies)
  const forbidden = await api('POST', previewPath, proposal, { ...member, status: 403 })
  assert.equal(forbidden.code, 'record_plan_schedule_authority_required')
  const fixed = await api('POST', previewPath, {
    direction: 'forward', change: { ...change, keepRowIds: [lockedKey] },
  })
  assert.equal(fixed.items.find(item => item.rowId === lockedKey).fixed, true)
  assert.deepEqual(await getPlan(), lockedPlan)
}

async function verifyDirectScheduleDraft({ api, actors, projectPath, recordPath }) {
  const member = { role: 'memberA' }
  const root = await api('POST', projectPath + '/records', {
    title: '普通表单联动排期', typeId: 'delivery', roleAssignments: { publisher: [actors.memberA] },
  })
  const task = await api('POST', projectPath + '/records', {
    ownerId: root.id, typeId: 'task', title: '普通表单实施',
    schedule: { startDate: '2026-12-11', dueDate: '2026-12-11', estimateMinutes: 25 },
  }, member)
  const next = await api('POST', projectPath + '/records', {
    ownerId: root.id, typeId: 'task', title: '普通表单后续',
    schedule: { startDate: '2026-12-14', dueDate: '2026-12-14' },
  }, member)
  const planPath = recordPath(root.id) + '/plan'
  const getPlan = () => api('GET', planPath)
  const nodeKey = (id) => 'node:' + root.id + ':' + id
  const taskKey = (record) => 'record:' + record.id
  const rowFor = (plan, id) => plan.rows.find((row) => row.id === id)
  const previewPath = planPath + '/schedule:preview'
  const edits = (plan, rowId, schedule) => {
    const expectedScheduleRevision = rowFor(plan, rowId).scheduleRevision
    assert.match(expectedScheduleRevision, /^[a-f0-9]{64}$/)
    return { direction: 'forward', change: { rowId, schedule, expectedScheduleRevision } }
  }
  await api('PUT', planPath, {
    ...await planVersion(api, planPath), milestones: [],
    nodeSchedules: [
      { nodeId: 'prepare', schedule: { startDate: '2026-12-04', dueDate: '2026-12-04' } },
      { nodeId: 'audit', schedule: { startDate: '2026-12-08', dueDate: '2026-12-10' } },
      { nodeId: 'publish', schedule: { startDate: '2026-12-11', dueDate: '2026-12-11' } },
    ],
  })
  await api('PATCH', planPath + '/activity-dependencies', {
    targetId: taskKey(task), revision: await activityRevision(api, recordPath(root.id), taskKey(task)),
    set: [{ predecessorId: nodeKey('audit'), kind: 'finish_to_start' }],
  })
  await api('PATCH', planPath + '/task-dependencies/' + next.id, {
    revision: await activityRevision(api, recordPath(root.id), taskKey(next)), set: [{ predecessorId: task.id, kind: 'finish_to_start' }],
  })
  const initial = await getPlan()
  const nodeChange = edits(initial, nodeKey('audit'), {
    startDate: '2026-12-09', dueDate: '2026-12-14', estimateMinutes: 45,
  })
  const withMilestone = await api('POST', previewPath, {
    ...nodeChange, milestones: [{ id: 'extra', title: '附加里程碑', date: '2026-12-19' }],
  }, { status: 400 })
  assert.equal(withMilestone.code, 'invalid_json')
  const nodePreview = await startSchedule(api, planPath, nodeChange)
  assert.deepEqual(await getPlan(), initial)
  await nodePreview.apply()
  const nodeApplied = await getPlan()
  assert.deepEqual(rowFor(nodeApplied, nodeKey('audit')).schedule, {
    startDate: '2026-12-09', dueDate: '2026-12-14', estimateMinutes: 45,
  })
  assert.equal(rowFor(nodeApplied, taskKey(task)).schedule.startDate, '2026-12-15')
  assert.equal(rowFor(nodeApplied, taskKey(next)).schedule.startDate, '2026-12-16')

  const exact = { startDate: '2026-12-16', dueDate: '2026-12-17', estimateMinutes: 0 }
  const taskChange = edits(nodeApplied, taskKey(task), exact)
  const withTitle = await api('POST', previewPath, { ...taskChange, title: task.title + ' 草稿' }, { status: 400 })
  assert.equal(withTitle.code, 'invalid_json')
  const taskPreview = await startSchedule(api, planPath, taskChange)
  assert.deepEqual(await getPlan(), nodeApplied)
  const undo = await taskPreview.apply()
  const taskApplied = await getPlan()
  assert.deepEqual(rowFor(taskApplied, taskKey(task)).schedule, {
    startDate: '2026-12-16', dueDate: '2026-12-17', estimateMinutes: 0,
  })
  assert.equal(rowFor(taskApplied, taskKey(next)).schedule.startDate, '2026-12-18')
  const stale = await api('POST', planPath + '/schedule:preview', {
    direction: 'forward',
    change: {
      ...taskChange.change,
      schedule: { startDate: '2026-12-17', dueDate: '2026-12-17' },
    },
  }, { status: 409 })
  assert.equal(stale.code, 'stale_record_plan_schedule_draft')
  assert.deepEqual(await getPlan(), taskApplied)
  await undo()
  const undone = await getPlan()
  for (const record of [task, next]) {
    assert.deepEqual(rowFor(undone, taskKey(record)).schedule, rowFor(nodeApplied, taskKey(record)).schedule)
  }
  assert.deepEqual(await getPlan(), undone)

  const dateChange = plan => edits(plan, taskKey(task), { startDate: '2026-12-16', dueDate: '2026-12-17' })
  const beforeUnlinkInput = dateChange(undone)
  const beforeUnlink = await api('POST', previewPath, beforeUnlinkInput)
  assert.equal(beforeUnlink.items.find(({ rowId }) => rowId === taskKey(next)).schedule.startDate, '2026-12-18')
  const nextRevision = rowFor(undone, taskKey(next)).activityRevision
  const setLink = (scheduleLinked, revision) => api('PATCH', planPath + '/task-dependencies/' + next.id, {
    revision, set: [{ predecessorId: task.id, kind: 'finish_to_start', scheduleLinked }],
  })
  const unlinked = await setLink(false, nextRevision)
  assert.notEqual(unlinked.revision, nextRevision)
  const expired = await api('POST', planPath + '/schedule:apply', {
    ...beforeUnlinkInput, previewHash: beforeUnlink.previewHash,
  }, { status: 409 })
  assert.equal(expired.code, 'stale_record_plan_schedule_preview')
  const preview = async () => api('POST', previewPath, dateChange(await getPlan()))
  assert.deepEqual((await preview()).items.map(({ rowId }) => rowId), [taskKey(task)])
  assert.equal(await setLink(false, unlinked.revision).then(({ revision }) => revision), unlinked.revision)
  await setLink(true, unlinked.revision)
  assert.equal((await preview()).items.find(({ rowId }) => rowId === taskKey(next)).schedule.startDate, '2026-12-18')
}

async function verifyTaskTemplate(api, actors, projectPath, recordPath) {
  const member = { role: 'memberA' }
  const create = (title, extras = {}) => api('POST', projectPath + '/records', {
    title, typeId: 'delivery', roleAssignments: { publisher: [actors.memberA] }, ...extras,
  })
  const apply = (record, status, role = 'admin') => api('POST', recordPath(record.id) + '/task-templates/delivery-pack:apply', {}, { role, status })
  const getPlan = (record) => api('GET', recordPath(record.id) + '/plan', undefined, member)
  const getFlow = (record) => api('GET', recordPath(record.id) + '/node-flow', undefined, member)
  const getRecord = (id) => api('GET', recordPath(id), undefined, member)
  const node = (flow, id) => flow.nodes.find(({ nodeId }) => nodeId === id)
  const act = (record, id) => submitNode(api, recordPath(record.id), id, member)
  const move = (task, next, status = 200) => api('PATCH', recordPath(task.id), { revision: task.revision, status: next }, { ...member, status })

  const mismatch = await create('同名节点的其他流程', { workflowId: 'fast-delivery' })
  assert.equal(mismatch.taskTemplateApplication, undefined)
  assert.equal((await apply(mismatch, 409)).code, 'task_template_parent_workflow_mismatch')
  assert.equal((await getPlan(mismatch)).rows.some(({ kind }) => kind === 'task'), false)

  const alreadyStarted = await create('已启动后再套任务模板', { taskTemplate: { skip: true } })
  const original = await getRecord(alreadyStarted.id)
  assert.equal(node(await getFlow(alreadyStarted), 'prepare').state, 'active')
  assert.equal((await apply(alreadyStarted, 403, 'memberA')).code, 'record_plan_topology_admin_required')
  assert.equal((await apply(alreadyStarted, 409)).code, 'plan_activity_dependency_predecessor_incomplete')
  const rejectedPlan = await getPlan(alreadyStarted)
  assert.equal(rejectedPlan.recordRevision, original.revision)
  assert.equal(rejectedPlan.rows.some(({ kind }) => kind === 'task'), false)

  const gated = await create('工序完成才启动的交付')
  assert.equal(gated.taskTemplateApplication.templateId, 'delivery-pack')
  assert.deepEqual((await apply(gated, 200)).items.map(({ id }) => id), gated.taskTemplateApplication.taskIds)
  const generated = await Promise.all(gated.taskTemplateApplication.taskIds.map(getRecord))
  const build = generated.find(({ title }) => title === '实现产品')
  const test = generated.find(({ title }) => title === '验收质量')
  assert.ok(build && test)
  const waiting = await getFlow(gated)
  assert.equal(waiting.status, 'waiting')
  assert.equal(node(waiting, 'prepare').state, 'waiting')
  assert.equal(waiting.attempts.length, 0)
  const activationEvents = async () => (await api('GET', recordPath(gated.id) + '/history', undefined, member)).items
    .filter(({ type }) => type === 'work_item.node_activated')
  assert.equal((await activationEvents()).length, 0)
  const initialPlan = await getPlan(gated)
  const preparation = initialPlan.rows.find(({ nodeId }) => nodeId === 'prepare')
  assert.equal(preparation.actualStartAt, undefined)
  assert.deepEqual(preparation.activityDependencies, [
    { predecessorId: 'record:' + build.id, kind: 'finish_to_start', scheduleLinked: false },
  ])
  assert.equal(initialPlan.rows.find(({ recordId }) => recordId === build.id).baseDurationWorkdays, 4)
  assert.equal(build.schedule, undefined)
  const schedule = await api('POST', recordPath(gated.id) + '/plan/schedule:preview', {
    anchorDate: '2026-12-04', direction: 'forward',
  })
  const proposed = schedule.items.find(({ rowId }) => rowId === 'record:' + build.id)
  assert.equal(proposed.baseDurationWorkdays, 4)
  assert.equal(proposed.workdays, 4)
  assert.deepEqual(proposed.schedule, { startDate: '2026-12-04', dueDate: '2026-12-09' })
  assert.equal(schedule.items.find(({ rowId }) => rowId === preparation.id).schedule.startDate, '2026-12-04')
  assert.equal(node(waiting, 'prepare').canSubmit, undefined)
  await move(await move(build, 'in_progress'), 'done')
  const woke = await eventually(() => getFlow(gated), flow => node(flow, 'prepare').state === 'active', 'task gate opening')
  assert.equal(node(woke, 'prepare').attempt, 1)
  assert.equal(node(woke, 'prepare').state, 'active')
  assert.equal(node(woke, 'prepare').attempt, node(waiting, 'prepare').attempt + 1)
  assert.equal((await activationEvents()).length, 1)
  assert.equal((await move(test, 'in_progress', 409)).code, 'plan_activity_predecessors_incomplete_for_start')
  await act(gated, 'prepare')
  const reviewed = await act(gated, 'audit')
  assert.equal(node(reviewed, 'publish').state, 'active')
  await assertBlockedConfirmation(api, projectPath, recordPath(gated.id), 'publish', actors)
  await move(await move(test, 'in_progress'), 'done')
  assert.equal((await act(gated, 'publish')).status, 'done')
}
