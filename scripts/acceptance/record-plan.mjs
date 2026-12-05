import assert from 'node:assert/strict'
import { publishProjectDefinition, startPilot } from './harness.mjs'

const externalReviewPreset = {
  id: 'external-review', peerKey: 'review-source', nodeId: 'audit', direction: 'peer_to_local',
  sourceDate: 'start', targetDate: 'start', offsetWorkdays: 3,
}

const pilot = await startPilot('record-plan')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ suffix, api, actors, page }) {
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
  const preflight = await api('POST', '/projects:preview', config)
  assert.equal(preflight.canCreate, true)
  const project = await api('POST', '/projects', { ...config, previewHash: preflight.previewHash })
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
  const planRecordKey = (id) => 'record:' + id
  const rowsByID = (plan) => Object.fromEntries(plan.rows.map((row) => [row.id, row]))
  assert.equal(overview.canEdit, true)
  assert.deepEqual(overview.settings, { revision: 0, nodeSchedules: [], milestones: [] })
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
    recordRevision: overview.recordRevision, revision: overview.settings.revision,
    nodeSchedules: [{ nodeId: 'prepare', schedule: { startDate: '2026-12-04', dueDate: '2026-12-07', estimateMinutes: 180 } }],
    milestones: [],
  }
  const denied = await api('GET', planPath, undefined, { role: 'viewer' })
  assert.equal(denied.canEdit, false)
  await api('PUT', planPath, initial, { role: 'viewer', status: 403 })
  const saved = await api('PUT', planPath, initial, member)
  assert.equal(saved.revision, 1)
  const stale = await api('PUT', planPath, initial, { ...member, status: 409 })
  assert.equal(stale.code, 'stale_record_plan_revision')

  const editor = await page('memberA')
  await editor.navigate()
  await editor.pick('当前项目', project.name)
  await editor.click('button.record-name', parent.title)
  await editor.click('label', '计划表')
  await editor.hasText('准备节点')
  await editor.hasText('验收质量')
  await editor.click('button', '编辑计划')
  await editor.field('截止日期', '2026-12-08', '[aria-label="节点排期 准备节点"]')
  await editor.click('button', '添加里程碑')
  await editor.field('里程碑名称', '版本交付')
  await editor.field('里程碑日期', '2026-12-09')
  await editor.click('button', '保存计划')
  await editor.hasText('版本交付')
  await editor.click('label', '时间轴')
  await editor.waitFor(() => {
    const timeline = document.querySelector('[aria-label="计划时间轴"]')
    return Boolean(timeline?.querySelector('[aria-label="2026-12-05 休息日"]') && timeline.querySelector('.plan-timeline-milestone'))
  })
  const changed = await api('GET', planPath, undefined, member)
  assert.equal(changed.recordRevision, overview.recordRevision)
  assert.equal(changed.settings.revision, 2)
  assert.equal(changed.settings.milestones[0].title, '版本交付')
  const marker = changed.rows.find(({ kind }) => kind === 'milestone')
  assert.deepEqual(marker.schedule, { startDate: '2026-12-09', dueDate: '2026-12-09' })
  assert.deepEqual(rowsByID(changed)[prepare].schedule, { ...initial.nodeSchedules[0].schedule, dueDate: '2026-12-08' })

  const reader = await page('viewer')
  await reader.navigate()
  await reader.pick('当前项目', project.name)
  await reader.click('button.record-name', parent.title)
  await reader.click('label', '计划表')
  await reader.waitFor(() => [...document.querySelectorAll('[aria-label="计划任务表"] tbody tr')].some((row) =>
    [...row.cells].some((cell) => cell.innerText.trim() === '版本交付')))
  assert.equal(await reader.evaluate(() => [...document.querySelectorAll('[aria-label="工作项计划表"] button')]
    .some((button) => button.innerText.trim() === '编辑计划')), false)
  assert.equal(await reader.evaluate(() => document.querySelector('[aria-label="工作项计划表"]').innerText.includes('隐藏层级中的子项')), false)

  const edited = await api('PATCH', recordPath(build.id), { revision: build.revision, schedule: { startDate: '2026-12-07' } }, member)
  const updated = await api('GET', planPath, undefined, member)
  assert.deepEqual(rowsByID(updated)[planRecordKey(build.id)].schedule, edited.schedule)
  const flowPath = recordPath(parent.id) + '/node-flow'
  const flow = await api('GET', flowPath, undefined, member)
  await api('POST', flowPath + '/nodes/prepare:act', {
    revision: flow.revision, attempt: flow.nodes.find(({ nodeId }) => nodeId === 'prepare').attempt, action: 'confirm',
  }, member)
  const completed = await api('GET', planPath, undefined, member)
  assert.ok(Number.isFinite(Date.parse(rowsByID(completed)[prepare].actualEndAt)))
  assert.ok(Number.isFinite(Date.parse(rowsByID(completed)[publish].actualStartAt)))
  const staleRecord = await api('PUT', planPath, { ...changed.settings, recordRevision: changed.recordRevision }, { ...member, status: 409 })
  assert.equal(staleRecord.code, 'stale_revision')

  const dependencyPath = (id) => planPath + '/task-dependencies/' + id
  const fs = (predecessorId) => ({ predecessorId, kind: 'finish_to_start' })
  const ff = (predecessorId) => ({ predecessorId, kind: 'finish_to_finish' })
  const scheduled = (edge, scheduleLinked = true) => ({ ...edge, scheduleLinked })
  const beforeStart = await api('PATCH', recordPath(test.id), { revision: test.revision, status: 'in_progress' }, { ...member, status: 409 })
  assert.equal(beforeStart.code, 'task_predecessors_incomplete')
  const cycle = await api('PATCH', dependencyPath(build.id), { revision: edited.revision, set: [fs(test.id)] }, { ...member, status: 409 })
  assert.equal(cycle.code, 'task_dependency_cycle')
  await api('PATCH', dependencyPath(test.id), { revision: test.revision, set: [ff(concealed.id)] }, { ...member, status: 404 })
  await api('PATCH', dependencyPath(test.id), { revision: test.revision, set: [ff(build.id)] }, { role: 'viewer', status: 403 })
  assert.equal(await reader.evaluate(() => !!document.querySelector('[aria-label="编辑依赖 验收质量"]')), false)

  await editor.click('label', '表格')
  const dependencyEditor = '[aria-label="编辑任务依赖"]'
  await editor.buttonByName('编辑依赖 验收质量')
  await editor.pick('依赖类型 实现产品', '完成后完成', false, dependencyEditor)
  await uncheckScheduleLink(editor, dependencyEditor, '实现产品')
  await editor.click(dependencyEditor + ' button', '保存依赖')
  await editor.hasText('实现产品（完成后完成 · 仅约束流转）')
  const afterDependency = await api('GET', planPath, undefined, member)
  const testRow = rowsByID(afterDependency)[planRecordKey(test.id)]
  assert.equal(testRow.recordRevision, test.revision + 1)
  assert.equal(afterDependency.settings.revision, changed.settings.revision)
  assert.deepEqual(testRow.taskDependencies, [scheduled(ff(build.id), false)])
  const staleDependency = await api('PATCH', dependencyPath(test.id), { revision: test.revision, remove: [build.id] }, { ...member, status: 409 })
  assert.equal(staleDependency.code, 'stale_revision')
  const equivalent = await api('PATCH', dependencyPath(test.id), { revision: testRow.recordRevision, set: [ff(build.id)] }, member)
  assert.equal(equivalent.revision, testRow.recordRevision)

  const underway = await api('PATCH', recordPath(test.id), { revision: testRow.recordRevision, status: 'in_progress' }, member)
  assert.equal(underway.status, 'in_progress')
  const beforeFinish = await api('PATCH', recordPath(test.id), { revision: underway.revision, status: 'done' }, { ...member, status: 409 })
  assert.equal(beforeFinish.code, 'task_predecessors_incomplete_for_finish')
  const buildUnderway = await api('PATCH', recordPath(build.id), { revision: edited.revision, status: 'in_progress' }, member)
  await api('PATCH', recordPath(build.id), { revision: buildUnderway.revision, status: 'done' }, member)
  const passed = await api('PATCH', recordPath(test.id), { revision: underway.revision, status: 'done' }, member)
  assert.equal(passed.status, 'done')
  await editor.click('button', '刷新计划')
  await editor.buttonByName('编辑依赖 验收质量')
  await editor.buttonByName('移除依赖 实现产品', dependencyEditor)
  await editor.click(dependencyEditor + ' button', '保存依赖')
  await editor.waitFor((scope) => !document.querySelector(scope), dependencyEditor)
  const without = await api('GET', planPath, undefined, member)
  assert.equal(rowsByID(without)[planRecordKey(test.id)].taskDependencies, undefined)
  await editor.buttonByName('编辑依赖 验收质量')
  await editor.pick('前置任务', '实现产品', false, dependencyEditor)
  await editor.pick('依赖类型', '完成后开始', false, dependencyEditor)
  await editor.click(dependencyEditor + ' button', '添加依赖')
  await editor.click(dependencyEditor + ' button', '保存依赖')
  await editor.waitFor((scope) => !document.querySelector(scope), dependencyEditor)
  await editor.hasText('实现产品（完成后开始）')
  const restored = await api('GET', planPath, undefined, member)
  assert.deepEqual(rowsByID(restored)[planRecordKey(test.id)].taskDependencies, [scheduled(fs(build.id))])

  const nextBatch = await api('POST', projectPath + '/records', { ownerId: parent.id, title: '第二批交付', typeId: 'task' }, member)
  const repeatedBuild = await api('POST', projectPath + '/records', { ownerId: nextBatch.id, title: build.title, typeId: 'task' }, member)
  const locked = await api('POST', projectPath + '/records', { ownerId: parent.id, title: '仅创建者可编辑', typeId: 'locked-task' })
  await editor.click('button', '刷新计划')
  await editor.waitFor(() => document.querySelector('[aria-label="计划任务表"]')?.innerText.includes('仅创建者可编辑'))
  assert.equal(await editor.evaluate(() => !!document.querySelector('[aria-label="编辑依赖 仅创建者可编辑"]')), false)
  const rowAccess = rowsByID(await api('GET', planPath, undefined, member))
  assert.equal(rowAccess[planRecordKey(locked.id)].canEditTaskDependencies ?? false, false)
  assert.equal(rowAccess[planRecordKey(nextBatch.id)].canEditTaskDependencies, true)
  await editor.buttonByName('编辑依赖 第二批交付')
  await editor.pick('前置任务', '实现产品（版本交付计划 / 第二批交付）', false, dependencyEditor)
  await editor.click(dependencyEditor + ' button', '添加依赖')
  await editor.click(dependencyEditor + ' button', '保存依赖')
  await editor.waitFor((scope) => !document.querySelector(scope), dependencyEditor)
  await editor.hasText('实现产品（版本交付计划 / 第二批交付）（完成后开始）')
  const repeated = await api('GET', planPath, undefined, member)
  assert.deepEqual(rowsByID(repeated)[planRecordKey(nextBatch.id)].taskDependencies, [scheduled(fs(repeatedBuild.id))])

  const activityPath = planPath + '/activity-dependencies'
  const audit = 'node:' + parent.id + ':audit'
  const makeTask = (title) => api('POST', projectPath + '/records', { ownerId: parent.id, title, typeId: 'task' }, member)
  const materials = await makeTask('复核材料')
  const notes = await makeTask('发布说明')
  const postReview = await makeTask('发布复盘')
  const linkedTask = planRecordKey(materials.id)
  const notesKey = planRecordKey(notes.id)
  const postReviewKey = planRecordKey(postReview.id)
  const nodeRevision = rowsByID(repeated)[publish].recordRevision
  assert.equal(nodeRevision, repeated.recordRevision)
  const activityEditor = '[aria-label="编辑流程依赖"]'
  await editor.click('button', '刷新计划')
  await editor.waitFor(() => document.querySelector('[aria-label="计划任务表"]')?.innerText.includes('复核材料'))
  await editor.buttonByName('编辑流程依赖 发布节点')
  await editor.pick('前置项', materials.title, false, activityEditor)
  await editor.click(activityEditor + ' button', '添加依赖')
  await uncheckScheduleLink(editor, activityEditor, materials.title)
  await editor.click(activityEditor + ' button', '保存依赖')
  await editor.hasText('复核材料（完成后完成 · 仅约束流转）')

  const withMaterial = await api('GET', planPath, undefined, member)
  const nodeRow = rowsByID(withMaterial)[publish]
  assert.equal(nodeRow.recordRevision, nodeRevision + 1)
  assert.equal(withMaterial.settings.revision, repeated.settings.revision)
  assert.deepEqual(nodeRow.activityDependencies, [scheduled(ff(linkedTask), false)])
  const staleActivity = await api('PATCH', activityPath, { targetId: publish, revision: nodeRevision, set: [ff(audit)] }, { ...member, status: 409 })
  assert.equal(staleActivity.code, 'stale_revision')
  await api('PATCH', activityPath, { targetId: publish, revision: nodeRow.recordRevision, set: [ff(planRecordKey(concealed.id))] }, { ...member, status: 404 })
  await api('PATCH', activityPath, { targetId: publish, revision: nodeRow.recordRevision, set: [ff(audit)] }, { role: 'viewer', status: 403 })
  const withAudit = await api('PATCH', activityPath, { targetId: publish, revision: nodeRow.recordRevision, set: [ff(audit)] }, member)
  const notesLinked = await api('PATCH', activityPath, { targetId: notesKey, revision: notes.revision, set: [fs(publish)] }, member)
  const reviewLinked = await api('PATCH', activityPath, { targetId: postReviewKey, revision: postReview.revision, set: [ff(publish)] }, member)
  assert.equal(withAudit.recordId, parent.id)
  assert.equal(notesLinked.recordId, notes.id)
  const mixedCycle = await api('PATCH', dependencyPath(materials.id), { revision: materials.revision, set: [ff(notes.id)] }, { ...member, status: 409 })
  assert.equal(mixedCycle.code, 'task_dependency_cycle')

  const confirm = (id, revision, attempt, status) => api('POST', flowPath + '/nodes/' + id + ':act', { revision, attempt, action: 'confirm' }, { ...member, status })
  const currentFlow = await api('GET', flowPath, undefined, member)
  const publishAttempt = currentFlow.nodes.find(({ nodeId }) => nodeId === 'publish').attempt
  const auditAttempt = currentFlow.nodes.find(({ nodeId }) => nodeId === 'audit').attempt
  const notesBlocked = await api('PATCH', recordPath(notes.id), { revision: notesLinked.revision, status: 'in_progress' }, { ...member, status: 409 })
  assert.equal(notesBlocked.code, 'plan_activity_predecessors_incomplete_for_start')
  const reviewStarted = await api('PATCH', recordPath(postReview.id), { revision: reviewLinked.revision, status: 'in_progress' }, member)
  const reviewBlocked = await api('PATCH', recordPath(postReview.id), { revision: reviewStarted.revision, status: 'done' }, { ...member, status: 409 })
  assert.equal(reviewBlocked.code, 'plan_activity_predecessors_incomplete_for_finish')
  const publishBlocked = await confirm('publish', currentFlow.revision, publishAttempt, 409)
  assert.equal(publishBlocked.code, 'plan_activity_predecessors_incomplete_for_finish')
  const rejected = await api('GET', flowPath, undefined, member)
  assert.equal(rejected.revision, currentFlow.revision)
  assert.deepEqual(rejected.nodes.find(({ nodeId }) => nodeId === 'publish').confirmedMemberIds, [])
  const materialStarted = await api('PATCH', recordPath(materials.id), { revision: materials.revision, status: 'in_progress' }, member)
  await api('PATCH', recordPath(materials.id), { revision: materialStarted.revision, status: 'done' }, member)
  await confirm('publish', currentFlow.revision, publishAttempt, 409)
  const auditDone = await confirm('audit', currentFlow.revision, auditAttempt, 200)
  const publishDone = await confirm('publish', auditDone.revision, publishAttempt, 200)
  assert.equal(publishDone.status, 'done')
  const notesStarted = await api('PATCH', recordPath(notes.id), { revision: notesLinked.revision, status: 'in_progress' }, member)
  const reviewDone = await api('PATCH', recordPath(postReview.id), { revision: reviewStarted.revision, status: 'done' }, member)
  assert.equal(notesStarted.status, 'in_progress')
  assert.equal(reviewDone.status, 'done')

  await editor.click('button', '刷新计划')
  await editor.buttonByName('编辑流程依赖 发布节点')
  await editor.buttonByName('移除依赖 复核材料', activityEditor)
  await editor.click(activityEditor + ' button', '保存依赖')
  await editor.waitFor((scope) => !document.querySelector(scope), activityEditor)
  const finalPlan = await api('GET', planPath, undefined, member)
  assert.deepEqual(rowsByID(finalPlan)[publish].activityDependencies, [scheduled(ff(audit))])
  const readerRows = rowsByID(await api('GET', planPath, undefined, { role: 'viewer' }))
  assert.equal(readerRows[publish].canEditActivityDependencies ?? false, false)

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
  const actOnStartFlow = (nodeFlow, id, status = 200) => api('POST', startFlowPath + '/nodes/' + id + ':act', {
    revision: nodeFlow.revision, attempt: Math.max(1, startNode(nodeFlow, id).attempt), action: 'confirm',
  }, { ...member, status })
  const impossible = await api('PATCH', startActivityPath, { targetId: startKey('prepare'), revision: startParent.revision, set: [fs(planRecordKey(gate.id))] }, { ...member, status: 409 })
  assert.equal(impossible.code, 'plan_activity_dependency_predecessor_incomplete')

  await editor.navigate()
  await editor.pick('当前项目', project.name)
  await editor.click('button.record-name', startParent.title)
  await editor.click('label', '计划表')
  await editor.buttonByName('编辑流程依赖 发布节点')
  await editor.pick('前置项', gate.title, false, activityEditor)
  await editor.pick('依赖类型', '完成后开始', false, activityEditor)
  await editor.click(activityEditor + ' button', '添加依赖')
  await editor.click(activityEditor + ' button', '保存依赖')
  await editor.hasText('发布前置任务（完成后开始）')
  const nodeStartDraft = await startPlan()
  assert.deepEqual(rowsByID(nodeStartDraft)[startKey('publish')].activityDependencies, [scheduled(fs(planRecordKey(gate.id)))])
  const auditGates = await api('PATCH', startActivityPath, { targetId: startKey('audit'), revision: nodeStartDraft.recordRevision,
    set: [fs(startKey('publish')), fs(planRecordKey(removableGate.id))] }, member)
  const ready = await getStartFlow()
  assert.equal(ready.revision, auditGates.revision)
  const waiting = await actOnStartFlow(ready, 'prepare')
  assert.equal(waiting.status, 'active')
  for (const id of ['publish', 'audit']) {
    assert.equal(startNode(waiting, id).state, 'waiting')
    assert.equal(startNode(waiting, id).attempt, 0)
    assert.equal(waiting.attempts.some(({ nodeId }) => nodeId === id), false)
  }
  const rejectedEarly = await actOnStartFlow(waiting, 'publish', 409)
  assert.equal(rejectedEarly.code, 'node_not_active')
  const waitingRows = rowsByID(await startPlan())
  assert.equal(waitingRows[startKey('publish')].status, 'waiting')
  assert.equal(waitingRows[startKey('publish')].actualStartAt, undefined)
  await editor.click('button', '刷新计划')
  await editor.hasText('等待前置完成')

  await editor.navigate()
  await editor.pick('当前项目', project.name)
  await editor.click('button.record-name', startParent.title)
  await editor.click('label', '节点流程')
  await editor.hasText('等待前置完成')
  assert.equal(await editor.evaluate(() => !!document.querySelector('button[aria-label="确认节点 发布节点"]')), false)

  const gateStarted = await api('PATCH', recordPath(gate.id), { revision: gate.revision, status: 'in_progress' }, member)
  await api('PATCH', recordPath(gate.id), { revision: gateStarted.revision, status: 'done' }, member)
  const woke = await getStartFlow()
  assert.equal(woke.revision, waiting.revision + 1)
  assert.equal(startNode(woke, 'publish').state, 'active')
  assert.equal(startNode(woke, 'audit').state, 'waiting')
  const justStarted = rowsByID(await startPlan())[startKey('publish')]
  assert.ok(Number.isFinite(Date.parse(justStarted.actualStartAt)))
  assert.equal(justStarted.actualStartAt, woke.attempts.find(({ nodeId }) => nodeId === 'publish').openedAt)
  await editor.click('button', '刷新节点流程')
  await editor.waitFor(() => document.querySelector('button[aria-label="确认节点 发布节点"]')?.matches(':enabled'))
  await editor.click('label', '计划表')
  const publishFirst = await actOnStartFlow(woke, 'publish')
  assert.equal(startNode(publishFirst, 'audit').state, 'waiting')

  await editor.click('button', '刷新计划')
  await editor.buttonByName('编辑流程依赖 复审节点')
  await editor.buttonByName('移除依赖 可解除的复审前置', activityEditor)
  await editor.click(activityEditor + ' button', '保存依赖')
  await editor.waitFor((scope) => !document.querySelector(scope), activityEditor)
  const afterRemoval = await getStartFlow()
  assert.equal(afterRemoval.revision, publishFirst.revision + 1)
  assert.equal(startNode(afterRemoval, 'audit').state, 'active')
  assert.equal((await actOnStartFlow(afterRemoval, 'audit')).status, 'done')

  const { admin, version } = await verifyWorkflowPreset({ api, page, actors, space, name, draftPath, release, project, projectPath, recordPath })
  await verifyLinkedSchedule({ api, editor, actors, project, projectPath, recordPath, concealedPlanPath: planPath })
  await verifyDirectScheduleDraft({ api, editor, actors, project, projectPath, recordPath })
  await verifyTaskTemplateNodePresets({ api, admin, actors, space, name, draftPath, version: version + 1, project, projectPath, recordPath })
  await verifyCrossProjectDependencies({ api, actors, space, template, release, projectPath, recordPath })
  assert.equal(rowsByID(await api('GET', planPath, undefined, member))[planRecordKey(build.id)].baseDurationWorkdays, 1)
  editor.assertHealthy()
  reader.assertHealthy()
  console.log('record plan: verified project default date rule bindings, preset activation, scope discovery, scheduling, undo and permissions')
}

async function verifyCrossProjectDependencies({ api, actors, space, template, release, projectPath, recordPath }) {
  const peerConfig = { name: '跨项目 WBS 上游', spaceId: space.id, templateId: template.id, templateRevision: release.revision }
  const preview = await api('POST', '/projects:preview', peerConfig)
  assert.equal(preview.canCreate, true)
  const peer = await api('POST', '/projects', { ...peerConfig, previewHash: preview.previewHash })
  const peerPath = '/projects/' + peer.id
  const memberPath = peerPath + '/members/' + actors.memberA
  const member = { role: 'memberA' }
  const target = await api('POST', projectPath + '/records', { typeId: 'task', title: '跨项目下游任务' }, member)
  const predecessor = await api('POST', peerPath + '/records', { typeId: 'task', title: '跨项目上游任务' })
  const route = (path) => path + '/plan/cross-project-dependencies'
  const targetRoute = route(recordPath(target.id))
  const predecessorPath = peerPath + '/records/' + predecessor.id
  const edit = {
    revision: target.revision, targetId: 'record:' + target.id, kind: 'finish_to_start',
    predecessor: { projectId: peer.id, rootRecordId: predecessor.id, activityId: 'record:' + predecessor.id },
  }
  const denied = await api('PATCH', targetRoute, edit, { ...member, status: 404 })
  assert.equal(denied.code, 'cross_project_plan_dependency_not_found')
  await api('PUT', memberPath, { role: 'editor' })
  const changed = await api('PATCH', targetRoute, edit, member)
  assert.equal(changed.revision, target.revision + 1)
  const incoming = await api('GET', targetRoute, undefined, member)
  assert.equal(incoming.items.length, 1)
  assert.deepEqual(incoming.items[0].predecessor, edit.predecessor)
  assert.deepEqual(await api('GET', route(predecessorPath), undefined, member), incoming)
  const start = { revision: changed.revision, status: 'in_progress' }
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
  const confirm = (path, flow, nodeId, options) => api('POST', path + '/node-flow/nodes/' + nodeId + ':act', {
    revision: flow.revision, attempt: node(flow, nodeId).attempt, action: 'confirm',
  }, options)
  await api('PATCH', route(nextPath), {
    revision: nextRoot.revision, targetId: 'node:' + nextRoot.id + ':publish', kind: 'finish_to_start',
    predecessor: { projectId: peer.id, rootRecordId: sourceRoot.id, activityId: 'node:' + sourceRoot.id + ':prepare' },
  })
  const prepared = await confirm(nextPath, await getFlow(nextPath, member), 'prepare', member)
  const waiting = await confirm(nextPath, prepared, 'audit', member)
  assert.equal(node(waiting, 'publish').state, 'waiting')
  await confirm(sourceRootPath, await getFlow(sourceRootPath), 'prepare')
  const deadline = Date.now() + 6000
  let activated = waiting
  while (node(activated, 'publish').state !== 'active' && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100))
    activated = await getFlow(nextPath, member)
  }
  assert.equal(node(activated, 'publish').state, 'active', 'normal serve must consume cross-project node wakeups')
  assert.equal(activated.revision, waiting.revision + 1)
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
  await api('PATCH', targetRoute, { ...edit, revision: started.revision, scheduleLinked: true })
  assert.equal((await api('GET', targetRoute)).items[0].scheduleLinked, true)
  const jointScope = await api('GET', scopePath(recordPath(target.id)))
  assert.equal(jointScope.mode, 'joint')
  assert.equal(jointScope.plans.length, 2)
  assert.deepEqual(await api('GET', scopePath(predecessorPath)), jointScope)
  const hiddenScope = await api('GET', scopePath(recordPath(target.id)), undefined, { ...member, status: 409 })
  assert.equal(hiddenScope.code, 'record_plan_schedule_incomplete_scope')
  assert.equal(JSON.stringify(hiddenScope).includes(peer.id), false)
  const schedule = {
    plans: jointScope.plans.map(({ projectId, recordId }) => ({ projectId, recordId })),
    anchorDate: '2026-12-14',
    direction: 'forward',
    durations: [{ ...edit.predecessor, workdays: 2 }],
  }
  const scheduleRoute = '/cross-project-plan-schedules:'
  await api('POST', scheduleRoute + 'preview', schedule, { ...member, status: 404 })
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
  await api('POST', scheduleRoute + 'undo', undo, { ...member, status: 404 })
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

  const afterSingle = await api('GET', recordPath(target.id))
  const runtimeOnly = await api('PATCH', targetRoute, { ...edit, revision: afterSingle.revision, scheduleLinked: false })
  assert.equal((await api('GET', scopePath(recordPath(target.id)))).mode, 'local')
  const rulesPath = (path) => path + '/plan/cross-project-date-rules'
  const rule = {
    targetId: edit.targetId, source: edit.predecessor, revision: runtimeOnly.revision,
    sourceDate: 'start', targetDate: 'start', offsetWorkdays: 3, plans: schedule.plans,
  }
  const savedRule = await api('PATCH', rulesPath(recordPath(target.id)), rule)
  assert.equal(savedRule.revision, runtimeOnly.revision + 1)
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
    targetId: edit.targetId, source: edit.predecessor, revision: afterRuleUndo.revision,
    sourceDate: 'start', targetDate: 'start', remove: true,
  })
  assert.deepEqual(await api('GET', rulesPath(recordPath(target.id))), { items: [] })
  const disconnected = await api('POST', scheduleRoute + 'preview', single, { status: 409 })
  assert.equal(disconnected.code, 'record_plan_schedule_incomplete_scope')
  assert.equal((await api('GET', scopePath(predecessorPath))).mode, 'local')

  const workflowPlan = await api('GET', nextPath + '/plan')
  assert.deepEqual(workflowPlan.crossProjectDateRulePresets, [externalReviewPreset])
  assert.deepEqual(await api('GET', rulesPath(nextPath)), { items: [] })
  const peerTask = await api('GET', predecessorPath)
  const presetInput = {
    revision: workflowPlan.recordRevision,
    bindings: [{ ...edit.predecessor, key: externalReviewPreset.peerKey, revision: peerTask.revision }],
    plans: [
      { projectId: incoming.items[0].target.projectId, recordId: nextRoot.id },
      { projectId: peer.id, recordId: predecessor.id },
    ],
  }
  const applyPresetPath = rulesPath(nextPath) + ':apply-presets'
  await api('POST', applyPresetPath, presetInput, { ...member, status: 404 })
  const presetApplied = await api('POST', applyPresetPath, presetInput)
  assert.equal(presetApplied.changedCount, 1)
  const presetRules = await api('GET', rulesPath(nextPath))
  assert.equal(presetRules.items[0].target.activityId, 'node:' + nextRoot.id + ':audit')
  assert.deepEqual(presetRules.items[0].source, edit.predecessor)
  assert.equal((await api('POST', applyPresetPath, { ...presetInput, revision: presetApplied.revision })).changedCount, 0)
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
  assert.deepEqual((await api('GET', configuredPath + '/workspace')).records, [])
  const bindingPath = configuredPath + '/cross-project-date-rule-bindings'
  const defaults = await api('GET', bindingPath)
  assert.deepEqual(defaults.bindings, [defaultBinding])
  const configuredRecord = { typeId: 'delivery', title: '自动绑定的交付', taskTemplate: { skip: true } }
  const automatic = await api('POST', configuredPath + '/records', configuredRecord)
  assert.equal(automatic.revision, 2)
  const automaticPath = configuredPath + '/records/' + automatic.id
  const automaticRules = await api('GET', rulesPath(automaticPath))
  assert.equal(automaticRules.items[0].target.activityId, 'node:' + automatic.id + ':audit')
  assert.deepEqual(automaticRules.items[0].source, edit.predecessor)
  const automaticScope = await api('GET', scopePath(automaticPath))
  assert.equal(automaticScope.mode, 'joint')
  assert.equal(automaticScope.plans.length, 3, 'include the peer and its previously bound work item')
  const cleared = await api('PUT', bindingPath, { expectedRevision: defaults.revision, expectedConfigRevision: defaults.configRevision, bindings: [] })
  assert.equal(cleared.revision, defaults.revision + 1)
  const plain = await api('POST', configuredPath + '/records', { ...configuredRecord, title: '停用绑定后创建' })
  assert.equal(plain.revision, 1)
  assert.deepEqual(await api('GET', rulesPath(configuredPath + '/records/' + plain.id)), { items: [] })
  assert.deepEqual(await api('GET', rulesPath(automaticPath)), automaticRules)
}

async function uncheckScheduleLink(browser, scope, name) {
  const selector = scope + ' input[type="checkbox"][aria-label="联动排期 ' + name + '"]'
  await browser.waitFor((selector) => {
    const input = document.querySelector(selector)
    if (!input?.checked || input.disabled) return false
    input.click()
    return true
  }, selector)
  await browser.waitFor((selector) => document.querySelector(selector)?.checked === false, selector)
}

async function verifyWorkflowPreset({ api, page, actors, space, name, release, project, projectPath, recordPath, draftPath }) {
  const member = { role: 'memberA' }
  const createDelivery = (title) => api('POST', projectPath + '/records', {
    title, typeId: 'delivery', roleAssignments: { publisher: [actors.memberA] },
  })
  const legacy = await createDelivery('预配置旧版实例')
  const admin = await page('admin')
  await admin.navigate()
  await admin.click('aside button', '项目模板')
  await admin.pick('当前空间', space.name)
  await admin.buttonByName('编辑草稿 ' + name)
  await admin.click('[aria-label="模板业务定义"] [role="tab"]', '工作流管理')
  await admin.click('.config-nav button.config-type', '发布流程')
  const dependencies = '[role="group"][aria-label="高级依赖"]'
  await admin.pick('依赖目标节点', '发布节点', false, dependencies)
  await admin.pick('依赖前置节点', '复审节点', false, dependencies)
  await admin.pick('依赖类型', '完成后开始', false, dependencies)
  await admin.click(dependencies + ' button', '添加依赖')
  await admin.buttonByName('编辑节点 复审节点')
  await admin.field('基准工期（工作日）', '3', '[aria-label="节点设置 · 复审节点"]')
  const dateRules = '[role="group"][aria-label="日期规则"]'
  await admin.pick('参考活动', '准备节点', false, dateRules)
  await admin.pick('目标活动', '复审节点', false, dateRules)
  await admin.field('偏移工作日', '1', dateRules)
  await admin.click(dateRules + ' button', '添加日期规则')
  await admin.click('.config-nav button.config-type', '快速发布流程')
  await admin.pick('依赖目标节点', '发布节点', false, dependencies)
  await admin.pick('依赖前置节点', '复审节点', false, dependencies)
  await admin.pick('依赖类型', '完成后开始', false, dependencies)
  await admin.click(dependencies + ' button', '添加依赖')
  await uncheckScheduleLink(admin, dependencies, '复审节点 到 发布节点')
  await admin.click('button', '保存草稿')
  await admin.hasText('已保存草稿修订')
  const currentDraft = await api('GET', draftPath)
  const publishedDependency = { targetNodeId: 'publish', predecessorNodeId: 'audit', kind: 'finish_to_start' }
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

  const version = release.revision + 1
  await publishTemplate(admin, name, version)
  await publishProjectDefinition(api, projectPath, currentDraft.definition)

  const fresh = await createDelivery('预配置新版实例')
  const override = await createDelivery('预配置独立调整实例')
  const nodeKey = (record, id) => 'node:' + record.id + ':' + id
  const flowPath = (record) => recordPath(record.id) + '/node-flow'
  const getFlow = (record) => api('GET', flowPath(record), undefined, member)
  const node = (flow, id) => flow.nodes.find(({ nodeId }) => nodeId === id)
  const act = (record, flow, nodeId) => api('POST', flowPath(record) + '/nodes/' + nodeId + ':act', {
    revision: flow.revision, attempt: node(flow, nodeId).attempt, action: 'confirm',
  }, member)
  const getPlan = (record) => api('GET', recordPath(record.id) + '/plan', undefined, member)
  const nodeRow = (plan, record, id) => plan.rows.find(({ id: rowId }) => rowId === nodeKey(record, id))
  const legacyFlow = await getFlow(legacy)
  const freshFlow = await getFlow(fresh)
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
  assert.equal(node(await act(legacy, legacyFlow, 'prepare'), 'publish').state, 'active')
  const waiting = await act(fresh, freshFlow, 'prepare')
  assert.equal(node(waiting, 'publish').state, 'waiting')
  assert.equal(node(await act(fresh, waiting, 'audit'), 'publish').state, 'active')

  await api('PATCH', recordPath(override.id) + '/plan/activity-dependencies', {
    revision: override.revision, targetId: nodeKey(override, 'publish'), remove: [nodeKey(override, 'audit')],
  }, member)
  assert.equal(node(await act(override, await getFlow(override), 'prepare'), 'publish').state, 'active')
  assert.deepEqual(nodeRow(await getPlan(fresh), fresh, 'publish').activityDependencies, [linkedPreset])

  const fast = await api('POST', projectPath + '/records', {
    title: '只约束流转的流程预设', typeId: 'delivery', workflowId: 'fast-delivery',
    roleAssignments: { publisher: [actors.memberA] },
  })
  assert.deepEqual(nodeRow(await getPlan(fast), fast, 'publish').activityDependencies, [{
    predecessorId: nodeKey(fast, 'audit'), kind: publishedDependency.kind, scheduleLinked: false,
  }])
  const fastDates = await api('POST', recordPath(fast.id) + '/plan/schedule:preview', {
    anchorDate: '2026-12-04', direction: 'forward',
  }, member)
  const fastStart = (id) => fastDates.items.find(({ rowId }) => rowId === nodeKey(fast, id)).schedule.startDate
  assert.equal(fastStart('publish'), fastStart('audit'))
  const fastWaiting = await act(fast, await getFlow(fast), 'prepare')
  assert.equal(node(fastWaiting, 'publish').state, 'waiting')
  assert.equal(node(await act(fast, fastWaiting, 'audit'), 'publish').state, 'active')
  admin.assertHealthy()
  return { admin, version }
}

async function verifyLinkedSchedule({ api, editor, actors, project, projectPath, recordPath, concealedPlanPath }) {
  const member = { role: 'memberA' }
  const calendarPath = '/tenant/work-calendar'
  const calendar = await api('GET', calendarPath)
  const published = await api('PUT', calendarPath, {
    revision: calendar.revision, workingWeekdays: [1, 2, 3, 4, 5],
    rules: [{ date: '2026-12-05', working: true }, { date: '2026-12-07', working: false }],
  })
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
  const getPlan = () => api('GET', planPath, undefined, member)
  const nodeKey = (id) => 'node:' + root.id + ':' + id
  const buildKey = 'record:' + build.id
  const reviewKey = 'record:' + review.id
  for (const [targetId, revision, predecessorId, kind] of [
    [buildKey, build.revision, nodeKey('prepare'), 'finish_to_start'],
    [reviewKey, review.revision, nodeKey('publish'), 'finish_to_finish'],
  ]) {
    await api('PATCH', planPath + '/activity-dependencies', { targetId, revision, set: [{ predecessorId, kind }] }, member)
  }
  const milestones = [{ id: 'delivery-point', title: '交付里程碑', date: '2026-12-11' }]
  await api('PUT', planPath, { recordRevision: root.revision, revision: 0, nodeSchedules: [], milestones }, member)
  const initial = await getPlan()
  const input = { anchorDate: '2026-12-04', direction: 'forward', durations: [{ rowId: buildKey, workdays: 2 }] }
  await api('POST', previewPath, input, { role: 'viewer', status: 403 })
  const incomplete = await api('POST', concealedPlanPath + '/schedule:preview', {
    anchorDate: input.anchorDate, direction: 'forward',
  }, { ...member, status: 409 })
  assert.equal(incomplete.code, 'record_plan_schedule_incomplete_scope')

  const preview = await api('POST', previewPath, input, member)
  assert.equal(preview.calendarRevision, published.revision)
  assert.equal(preview.planRevision, initial.settings.revision)
  assert.equal((await api('POST', previewPath, input, member)).previewHash, preview.previewHash)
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

  const form = 'form[aria-label="联动排期"]'
  await editor.navigate()
  await editor.pick('当前项目', project.name)
  await editor.click('button.record-name', root.title)
  await editor.click('label', '计划表')
  await editor.click('button', '联动排期')
  await editor.waitFor((rowId) => document.querySelector('[data-plan-schedule-row="' + rowId + '"]')?.innerText
    .includes('基准工期 · 3 个工作日'), nodeKey('audit'))
  await editor.field('排期基准日期', input.anchorDate, form)
  await editor.field('工期（工作日） ' + build.title, '2', form)
  await editor.click(form + ' button', '预览排期')
  await editor.hasText('建议日期')
  await editor.waitFor((rowId) => {
    const proposed = document.querySelector('[data-plan-schedule-row="' + rowId + '"]')?.lastElementChild?.innerText
    return proposed?.includes('2026-12-05') && proposed?.includes('2026-12-08')
  }, buildKey)
  assert.deepEqual(await getPlan(), initial)
  await editor.click(form + ' button', '应用排期')
  await editor.hasText('已应用排期。')
  const committed = await getPlan()
  assert.equal(committed.recordRevision, initial.recordRevision)
  assert.equal(committed.settings.revision, initial.settings.revision + 1)
  assert.deepEqual(committed.settings.milestones, milestones)
  const committedRows = new Map(committed.rows.map((row) => [row.id, row]))
  for (const [id, schedule] of expected) assert.deepEqual(committedRows.get(id).schedule, schedule)
  for (const id of [buildKey, reviewKey]) {
    assert.equal(committedRows.get(id).recordRevision, initial.rows.find((row) => row.id === id).recordRevision + 1)
  }
  const stale = await api('POST', applyPath, { ...input, previewHash: preview.previewHash }, { ...member, status: 409 })
  assert.equal(stale.code, 'stale_record_plan_schedule_preview')
  const unchanged = await api('POST', previewPath, input, member)
  assert.ok(unchanged.items.every(({ changed }) => !changed))
  assert.equal((await api('POST', applyPath, { ...input, previewHash: unchanged.previewHash }, member)).changedCount, 0)
  assert.deepEqual(await getPlan(), committed)

  const rulesPath = planPath + '/date-rules'
  const payload = (plan, rules) => ({ recordRevision: plan.recordRevision, revision: plan.settings.revision, rules })
  const cycle = {
    sourceRowId: nodeKey('publish'), sourceDate: 'finish', targetRowId: nodeKey('prepare'), targetDate: 'start', offsetWorkdays: 0,
  }
  const rejectedCycle = await api('PUT', rulesPath, payload(committed, [cycle]), { ...member, status: 409 })
  assert.equal(rejectedCycle.code, 'record_plan_schedule_cycle')
  await api('PUT', rulesPath, payload(committed, []), { role: 'viewer', status: 403 })
  const concealed = await api('GET', concealedPlanPath, undefined, member)
  const rejectedHidden = await api('PUT', concealedPlanPath + '/date-rules', payload(concealed, []), { ...member, status: 409 })
  assert.equal(rejectedHidden.code, 'record_plan_schedule_incomplete_scope')
  await editor.click('button', '编辑日期规则')
  const rulesEditor = '[role="group"][aria-label="计划表日期规则"]'
  await editor.buttonByName('移除日期规则 准备节点 结束日期 到 复审节点 开始日期', rulesEditor)
  await editor.pick('参考活动', '准备节点', false, rulesEditor)
  await editor.pick('参考日期', '开始日期', false, rulesEditor)
  await editor.pick('目标活动', build.title, false, rulesEditor)
  await editor.field('偏移工作日', '3', rulesEditor)
  await editor.click(rulesEditor + ' button', '添加日期规则')
  await editor.click(rulesEditor + ' button', '保存日期规则')
  await editor.hasText('已保存日期规则。')
  const overridden = await getPlan()
  assert.equal(overridden.settings.revision, committed.settings.revision + 1)
  assert.equal(overridden.dateRulesOverridden, true)
  assert.deepEqual(overridden.dateRules, [{
    sourceRowId: nodeKey('prepare'), sourceDate: 'start', targetRowId: buildKey, targetDate: 'start', offsetWorkdays: 3,
  }])
  assert.deepEqual(overridden.rows, committed.rows)
  const oldHash = await api('POST', applyPath, { ...input, previewHash: unchanged.previewHash }, { ...member, status: 409 })
  assert.equal(oldHash.code, 'stale_record_plan_schedule_preview')
  const overriddenPreview = await api('POST', previewPath, input, member)
  assert.equal(overriddenPreview.items.find(({ rowId }) => rowId === buildKey).schedule.startDate, '2026-12-09')
  assert.equal(overriddenPreview.items.find(({ rowId }) => rowId === nodeKey('audit')).schedule.startDate, '2026-12-05')
  const preserved = await api('PUT', planPath, {
    recordRevision: overridden.recordRevision, revision: overridden.settings.revision,
    nodeSchedules: overridden.settings.nodeSchedules, milestones: [],
  }, member)
  const afterPlanEdit = await getPlan()
  assert.equal(afterPlanEdit.settings.revision, preserved.revision)
  assert.deepEqual(afterPlanEdit.dateRules, overridden.dateRules)
  const cleared = await api('PUT', rulesPath, payload(afterPlanEdit, []), member)
  const withoutRules = await getPlan()
  assert.equal(withoutRules.settings.revision, cleared.revision)
  assert.equal(withoutRules.dateRulesOverridden, true)
  assert.equal(withoutRules.dateRules, undefined)
  assert.equal((await api('PUT', rulesPath, payload(withoutRules, []), member)).revision, cleared.revision)
  await editor.click('button', '刷新计划')
  await editor.click('button', '编辑日期规则')
  await editor.click(rulesEditor + ' button', '恢复流程预设')
  await editor.hasText('已恢复流程预设。')
  const inherited = await getPlan()
  assert.equal(inherited.dateRulesOverridden, undefined)
  assert.deepEqual(inherited.dateRules, initial.dateRules)
  await verifyActivityScheduleChange({ api, editor, member, planPath, getPlan, root, build, review, initial: inherited })
  await verifyScheduleKeepAndUndo({ api, editor, member, projectPath, planPath, getPlan, recordPath, root, review })

  const standalone = await api('POST', projectPath + '/records', { typeId: 'task', title: '单项倒排验收' }, member)
  await editor.navigate()
  await editor.pick('当前项目', project.name)
  await editor.click('button.record-name', standalone.title)
  await editor.click('label', '计划表')
  await editor.click('button', '联动排期')
  await editor.field('排期基准日期', '2026-12-07', form)
  await editor.pick('排期方向', '倒排', false, form)
  await editor.click(form + ' button', '预览排期')
  await editor.hasText('建议日期')
  await editor.evaluate(() => { window.planPanelBeforeSchedule = document.querySelector('[aria-label="工作项计划表"]') })
  await editor.click(form + ' button', '应用排期')
  await editor.waitFor(() => {
    const panel = document.querySelector('[aria-label="工作项计划表"]')
    return panel && panel !== window.planPanelBeforeSchedule &&
      panel.innerText.includes('已应用排期。') && panel.innerText.includes('2026-12-05')
  })
  const scheduledTask = await api('GET', recordPath(standalone.id), undefined, member)
  assert.equal(scheduledTask.revision, standalone.revision + 1)
  assert.deepEqual(scheduledTask.schedule, { startDate: '2026-12-05', dueDate: '2026-12-05' })
}

async function verifyActivityScheduleChange({ api, editor, member, planPath, getPlan, root, build, review, initial }) {
  const nodeKey = (id) => 'node:' + root.id + ':' + id
  const auditKey = nodeKey('audit')
  const publishKey = nodeKey('publish')
  const prepareKey = nodeKey('prepare')
  const reviewKey = 'record:' + review.id
  const buildKey = 'record:' + build.id
  const rows = (plan) => new Map(plan.rows.map((row) => [row.id, row]))
  const previewPath = planPath + '/schedule:preview'
  const applyPath = planPath + '/schedule:apply'
  const getPreview = (input, status = 200) => api('POST', previewPath, input, { ...member, status })
  const forward = { direction: 'forward', change: { rowId: auditKey, date: '2026-12-09' } }
  const noChangeInput = { direction: 'forward', change: { rowId: auditKey, date: '2026-12-08' } }
  const noChange = await getPreview(noChangeInput)
  assert.deepEqual(noChange.items.map(({ rowId, changed }) => [rowId, changed]), [[auditKey, false]])
  assert.equal((await api('POST', applyPath, { ...noChangeInput, previewHash: noChange.previewHash }, member)).changedCount, 0)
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

  const form = 'form[aria-label="调整活动排期"]'
  await editor.buttonByName('联动调整排期 复审节点')
  await editor.field('开始日期', forward.change.date, form)
  await editor.click(form + ' button', '预览排期')
  await editor.hasText('调整原因')
  await editor.waitFor((rowId) => {
    const row = document.querySelector('[data-plan-schedule-row="' + rowId + '"]')
    return row?.innerText.includes('2026-12-14') && row.innerText.includes('受 复审节点 影响')
  }, publishKey)
  assert.equal(await editor.evaluate((rowId) => !!document.querySelector('[data-plan-schedule-row="' + rowId + '"]'), buildKey), false)
  assert.deepEqual(await getPlan(), initial)
  await editor.click(form + ' button', '应用排期')
  await editor.hasText('已应用排期。')
  const moved = await getPlan()
  assert.equal(moved.settings.revision, initial.settings.revision + 1)
  assert.deepEqual(rows(moved).get(buildKey), rows(initial).get(buildKey))
  assert.deepEqual(rows(moved).get(prepareKey), rows(initial).get(prepareKey))
  assert.equal(rows(moved).get(reviewKey).schedule.dueDate, '2026-12-14')
  const stale = await api('POST', applyPath, { ...forward, previewHash: proposed.previewHash }, { ...member, status: 409 })
  assert.equal(stale.code, 'stale_record_plan_schedule_preview')

  const backward = { direction: 'backward', change: { rowId: reviewKey, date: '2026-12-11' } }
  const reversed = await getPreview(backward)
  assert.deepEqual(new Set(reversed.items.map(({ rowId }) => rowId)), new Set([prepareKey, auditKey, publishKey, reviewKey]))
  assert.deepEqual(reversed.items.find(({ rowId }) => rowId === auditKey).schedule, rows(initial).get(auditKey).schedule)
  const applied = await api('POST', applyPath, { ...backward, previewHash: reversed.previewHash }, member)
  assert.equal(applied.changedCount, 3)
  const restored = await getPlan()
  assert.deepEqual(rows(restored).get(buildKey), rows(initial).get(buildKey))
  assert.deepEqual(rows(restored).get(reviewKey).schedule, rows(initial).get(reviewKey).schedule)
}

async function verifyScheduleKeepAndUndo({ api, editor, member, projectPath, planPath, getPlan, recordPath, root, review }) {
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
  }, member)
  const initial = await getPlan()
  const change = { rowId: auditKey, date: '2026-12-09' }
  const proposal = { direction: 'forward', change }
  const keptProposal = { direction: 'forward', change: { ...change, keepRowIds: [reviewKey] } }
  const conflict = await api('POST', previewPath, {
    direction: 'forward', change: { ...change, keepRowIds: [publishKey] },
  }, { ...member, status: 409 })
  assert.equal(conflict.code, 'record_plan_schedule_change_keep_conflict')
  const beforeKeep = await api('POST', previewPath, proposal, member)
  const kept = await api('POST', previewPath, keptProposal, member)
  const preserved = kept.items.find(({ rowId }) => rowId === reviewKey)
  assert.ok(preserved.fixed)
  assert.equal(preserved.changed, false)
  assert.deepEqual(preserved.schedule, rows(initial).get(reviewKey).schedule)
  const wrongHash = await api('POST', applyPath, { ...keptProposal, previewHash: beforeKeep.previewHash }, { ...member, status: 409 })
  assert.equal(wrongHash.code, 'stale_record_plan_schedule_preview')

  const form = 'form[aria-label="调整活动排期"]'
  await editor.click('button', '刷新计划')
  await editor.buttonByName('联动调整排期 复审节点')
  await editor.field('开始日期', change.date, form)
  await editor.click(form + ' button', '预览排期')
  await editor.hasText('建议日期')
  const toggleKept = (title) => editor.waitFor((label, selector) => {
    const control = [...(document.querySelector(selector)?.querySelectorAll('input[type="checkbox"]') ?? [])]
      .find(input => input.getAttribute('aria-label') === label && !input.disabled)
    if (!control) return false
    control.click()
    return true
  }, '保留原日期 ' + title, form)
  await toggleKept('发布节点')
  await editor.click(form + ' button', '更新预览')
  await editor.hasText('保留的日期与本次联动的依赖约束冲突')
  assert.deepEqual(await getPlan(), initial)
  await toggleKept('发布节点')
  await toggleKept(review.title)
  await editor.click(form + ' button', '更新预览')
  await editor.waitFor((rowId) => document.querySelector('[data-plan-schedule-row="' + rowId + '"]')?.innerText
    .includes('已保留原日期'), reviewKey)
  assert.deepEqual(await getPlan(), initial)
  await editor.click(form + ' button', '应用排期')
  await editor.hasText('已应用排期。')
  const applied = await getPlan()
  assert.equal(rows(applied).get(publishKey).schedule.startDate, '2026-12-14')
  assert.deepEqual(rows(applied).get(reviewKey), rows(initial).get(reviewKey))
  await editor.click('button', '撤回排期')
  await editor.hasText('已撤回排期。')
  const undone = await getPlan()
  assert.equal(undone.settings.revision, applied.settings.revision + 1)
  assert.deepEqual(undone.settings.nodeSchedules, initial.settings.nodeSchedules)
  assert.deepEqual(undone.rows, initial.rows)

  const locked = await api('POST', projectPath + '/records', {
    ownerId: root.id, title: '只读交付确认', typeId: 'locked-task',
    schedule: { startDate: '2026-12-16', dueDate: '2026-12-16' },
  })
  const lockedKey = 'record:' + locked.id
  await api('PATCH', planPath + '/activity-dependencies', {
    targetId: lockedKey, revision: locked.revision,
    set: [{ predecessorId: publishKey, kind: 'finish_to_finish' }],
  })
  const lockedPlan = await getPlan()
  assert.ok(!rows(lockedPlan).get(lockedKey).canEditTaskDependencies)
  const forbidden = await api('POST', previewPath, proposal, { ...member, status: 403 })
  assert.equal(forbidden.code, 'record_action_forbidden')
  await editor.click('button', '刷新计划')
  await editor.buttonByName('联动调整排期 复审节点')
  await editor.field('开始日期', change.date, form)
  await toggleKept(locked.title)
  await editor.click(form + ' button', '预览排期')
  await editor.waitFor((rowId) => document.querySelector('[data-plan-schedule-row="' + rowId + '"]')?.innerText
    .includes('已保留原日期'), lockedKey)
  assert.deepEqual(await getPlan(), lockedPlan)
  await editor.click(form + ' button', '返回计划表')
}

async function verifyDirectScheduleDraft({ api, editor, actors, project, projectPath, recordPath }) {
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
  const getPlan = () => api('GET', planPath, undefined, member)
  const nodeKey = (id) => 'node:' + root.id + ':' + id
  const taskKey = (record) => 'record:' + record.id
  const rowFor = (plan, id) => plan.rows.find((row) => row.id === id)
  await api('PUT', planPath, {
    recordRevision: root.revision, revision: 0, milestones: [],
    nodeSchedules: [
      { nodeId: 'prepare', schedule: { startDate: '2026-12-04', dueDate: '2026-12-04' } },
      { nodeId: 'audit', schedule: { startDate: '2026-12-08', dueDate: '2026-12-10' } },
      { nodeId: 'publish', schedule: { startDate: '2026-12-11', dueDate: '2026-12-11' } },
    ],
  }, member)
  await api('PATCH', planPath + '/activity-dependencies', {
    targetId: taskKey(task), revision: task.revision,
    set: [{ predecessorId: nodeKey('audit'), kind: 'finish_to_start' }],
  }, member)
  await api('PATCH', planPath + '/task-dependencies/' + next.id, {
    revision: next.revision, set: [{ predecessorId: task.id, kind: 'finish_to_start' }],
  }, member)
  const initial = await getPlan()
  await editor.navigate()
  await editor.pick('当前项目', project.name)
  await editor.click('button.record-name', root.title)
  await editor.click('label', '计划表')
  await editor.click('button', '编辑计划')
  const planEditor = 'form[aria-label="编辑工作项计划"]'
  const exactEditor = 'form[aria-label="预览联动变更"]'
  const node = '[aria-label="节点排期 复审节点"]'
  await editor.field('开始日期', '2026-12-09', node)
  await editor.field('截止日期', '2026-12-14', node)
  await editor.field('预估工时（分钟）', '45', node)
  await editor.click(planEditor + ' button', '添加里程碑')
  assert.equal(await activeLinkedPreviewButton(editor, planEditor), false)
  await editor.buttonByName('移除里程碑 1', planEditor)
  await editor.click(planEditor + ' button', '预览联动变更')
  await editor.hasText('表单日期')
  await editor.click(exactEditor + ' button', '返回编辑')
  await editor.click(planEditor + ' button', '预览联动变更')
  await editor.click(exactEditor + ' button', '预览排期')
  await editor.hasText('建议日期')
  assert.deepEqual(await getPlan(), initial)
  await editor.click(exactEditor + ' button', '应用排期')
  await editor.hasText('已应用排期。')
  const nodeApplied = await getPlan()
  assert.deepEqual(rowFor(nodeApplied, nodeKey('audit')).schedule, {
    startDate: '2026-12-09', dueDate: '2026-12-14', estimateMinutes: 45,
  })
  assert.equal(rowFor(nodeApplied, taskKey(task)).schedule.startDate, '2026-12-15')
  assert.equal(rowFor(nodeApplied, taskKey(next)).schedule.startDate, '2026-12-16')

  const oldTaskRevision = rowFor(nodeApplied, taskKey(task)).recordRevision
  await editor.click('[aria-label="计划任务表"] button.record-name', task.title)
  await editor.click('label', '详情')
  await editor.field('开始日期', '2026-12-16')
  await editor.field('截止日期', '2026-12-17')
  await editor.field('预估工时（分钟）', '0')
  await editor.field('名称', task.title + ' 草稿')
  assert.equal(await activeLinkedPreviewButton(editor, 'body'), false)
  await editor.field('名称', task.title)
  await editor.click('button', '预览联动变更')
  await editor.click(exactEditor + ' button', '返回详情')
  await editor.click('button', '预览联动变更')
  await editor.click(exactEditor + ' button', '预览排期')
  await editor.hasText('建议日期')
  assert.deepEqual(await getPlan(), nodeApplied)
  await failNextWorkspaceRead(editor, projectPath)
  await editor.click(exactEditor + ' button', '应用排期')
  await editor.hasText('已应用排期。')
  await editor.hasText('工作项详情刷新失败。')
  const taskApplied = await getPlan()
  assert.deepEqual(rowFor(taskApplied, taskKey(task)).schedule, {
    startDate: '2026-12-16', dueDate: '2026-12-17', estimateMinutes: 0,
  })
  assert.equal(rowFor(taskApplied, taskKey(next)).schedule.startDate, '2026-12-18')
  const stale = await api('POST', planPath + '/schedule:preview', {
    direction: 'forward',
    change: {
      rowId: taskKey(task), expectedRecordRevision: oldTaskRevision,
      schedule: { startDate: '2026-12-17', dueDate: '2026-12-17' },
    },
  }, { ...member, status: 409 })
  assert.equal(stale.code, 'stale_record_plan_schedule_draft')
  await editor.click('button', '重新读取工作项')
  await editor.waitFor(() => !document.body.innerText.includes('工作项详情刷新失败。'))
  assert.deepEqual(await getPlan(), taskApplied)
  await failNextWorkspaceRead(editor, projectPath)
  await editor.click('button', '撤回排期')
  await editor.hasText('已撤回排期。')
  await editor.hasText('工作项详情刷新失败。')
  const undone = await getPlan()
  for (const record of [task, next]) {
    assert.deepEqual(rowFor(undone, taskKey(record)).schedule, rowFor(nodeApplied, taskKey(record)).schedule)
  }
  await editor.click('button', '重新读取工作项')
  await editor.waitFor(() => !document.body.innerText.includes('工作项详情刷新失败。'))
  assert.deepEqual(await getPlan(), undone)

  const dateChange = {
    direction: 'forward',
    change: {
      rowId: taskKey(task), expectedRecordRevision: rowFor(undone, taskKey(task)).recordRevision,
      schedule: { startDate: '2026-12-16', dueDate: '2026-12-17' },
    },
  }
  const preview = () => api('POST', planPath + '/schedule:preview', dateChange, member)
  const beforeUnlink = await preview()
  assert.equal(beforeUnlink.items.find(({ rowId }) => rowId === taskKey(next)).schedule.startDate, '2026-12-18')
  const nextRevision = rowFor(undone, taskKey(next)).recordRevision
  const setLink = (scheduleLinked, revision) => api('PATCH', planPath + '/task-dependencies/' + next.id, {
    revision, set: [{ predecessorId: task.id, kind: 'finish_to_start', scheduleLinked }],
  }, member)
  const unlinked = await setLink(false, nextRevision)
  assert.equal(unlinked.revision, nextRevision + 1)
  const expired = await api('POST', planPath + '/schedule:apply', {
    ...dateChange, previewHash: beforeUnlink.previewHash,
  }, { ...member, status: 409 })
  assert.equal(expired.code, 'stale_record_plan_schedule_preview')
  assert.deepEqual((await preview()).items.map(({ rowId }) => rowId), [taskKey(task)])
  assert.equal(await setLink(false, unlinked.revision).then(({ revision }) => revision), unlinked.revision)
  await setLink(true, unlinked.revision)
  assert.equal((await preview()).items.find(({ rowId }) => rowId === taskKey(next)).schedule.startDate, '2026-12-18')
}

function failNextWorkspaceRead(editor, projectPath) {
  return editor.evaluate((path) => {
    const fetchNormally = window.fetch
    window.fetch = (input, init) => {
      if (input === '/open/v1' + path + '/workspace') {
        window.fetch = fetchNormally
        return Promise.reject(new Error('验收用例故意中断工作区读取'))
      }
      return fetchNormally(input, init)
    }
  }, projectPath)
}

function activeLinkedPreviewButton(editor, scope) {
  return editor.evaluate((selector) => [...(document.querySelector(selector)?.querySelectorAll('button') ?? [])]
    .some(button => button.getClientRects().length && !button.disabled && button.innerText.trim() === '预览联动变更'), scope)
}

async function verifyTaskTemplateNodePresets({ api, admin, actors, space, name, draftPath, version, project, projectPath, recordPath }) {
  await admin.navigate()
  await admin.click('aside button', '项目模板')
  await admin.pick('当前空间', space.name)
  await admin.buttonByName('编辑草稿 ' + name)
  await admin.click('[aria-label="模板配置"] [role="tab"]', '项目配置')
  await admin.click('[aria-label="模板项目配置"] [role="tab"]', '任务模板', true)
  const card = '[role="group"][aria-label="任务模板 交付工序"]'
  const dependencyForm = card + ' [role="group"][aria-label="父流程节点依赖"]'
  await admin.pick('父工作项工作流', '发布流程', false, dependencyForm)
  await admin.pick('套用方式', '创建时默认套用', false, card)
  await admin.field('基准工期（工作日）', '4', card + ' [aria-label="子任务 实现产品"]')
  const inputs = [
    { task: '实现产品', taskItemId: 'build', node: '准备节点', nodeId: 'prepare', direction: 'task_before_node', kind: 'finish_to_start' },
    { task: '验收质量', taskItemId: 'test', node: '复审节点', nodeId: 'audit', direction: 'node_before_task', kind: 'finish_to_start' },
    { task: '验收质量', taskItemId: 'test', node: '发布节点', nodeId: 'publish', direction: 'task_before_node', kind: 'finish_to_finish' },
  ]
  for (const { task, node, direction, kind } of inputs) {
    await admin.pick('依赖子任务', task, false, dependencyForm)
    await admin.pick('依赖流程节点', node, false, dependencyForm)
    await admin.pick('依赖方向', direction === 'task_before_node' ? '任务先于节点' : '节点先于任务', false, dependencyForm)
    await admin.pick('依赖类型', kind === 'finish_to_start' ? '完成后开始' : '完成后完成', false, dependencyForm)
    await admin.click(dependencyForm + ' button', '添加节点依赖')
  }
  await uncheckScheduleLink(admin, dependencyForm, '实现产品 到 准备节点')
  await admin.click('button', '保存草稿')
  await admin.hasText('已保存草稿修订')
  const { configuration } = await api('GET', draftPath)
  const authored = configuration.taskTemplates.find(({ id }) => id === 'delivery-pack')
  assert.equal(authored.parentWorkflowId, 'delivery-flow')
  assert.equal(authored.defaultOnCreate, true)
  assert.equal(authored.items.find(({ id }) => id === 'build').durationWorkdays, 4)
  assert.deepEqual(authored.nodeDependencies, inputs.map(({ taskItemId, nodeId, kind, direction }, index) => ({
    taskItemId, nodeId, kind, direction, ...(index === 0 ? { scheduleLinked: false } : {}),
  })))
  await publishTemplate(admin, name, version)
  const contentPath = projectPath + '/configuration'
  const { revision } = await api('GET', contentPath)
  await api('PUT', contentPath, { revision, taskTemplates: configuration.taskTemplates })

  const member = { role: 'memberA' }
  const create = (title, extras = {}) => api('POST', projectPath + '/records', {
    title, typeId: 'delivery', roleAssignments: { publisher: [actors.memberA] }, ...extras,
  })
  const apply = (record, status) => api('POST', recordPath(record.id) + '/task-templates/delivery-pack:apply', {}, { ...member, status })
  const getPlan = (record) => api('GET', recordPath(record.id) + '/plan', undefined, member)
  const getFlow = (record) => api('GET', recordPath(record.id) + '/node-flow', undefined, member)
  const getRecord = (id) => api('GET', recordPath(id), undefined, member)
  const node = (flow, id) => flow.nodes.find(({ nodeId }) => nodeId === id)
  const act = (record, flow, id, status = 200) => api('POST', recordPath(record.id) + '/node-flow/nodes/' + id + ':act', {
    revision: flow.revision, attempt: Math.max(1, node(flow, id).attempt), action: 'confirm',
  }, { ...member, status })
  const move = (task, next, status = 200) => api('PATCH', recordPath(task.id), { revision: task.revision, status: next }, { ...member, status })

  const mismatch = await create('同名节点的其他流程', { workflowId: 'fast-delivery' })
  assert.equal(mismatch.taskTemplateApplication, undefined)
  assert.equal((await apply(mismatch, 409)).code, 'task_template_parent_workflow_mismatch')
  assert.equal((await getPlan(mismatch)).rows.some(({ kind }) => kind === 'task'), false)

  const alreadyStarted = await create('已启动后再套任务模板', { taskTemplate: { skip: true } })
  assert.equal(node(await getFlow(alreadyStarted), 'prepare').state, 'active')
  assert.equal((await apply(alreadyStarted, 409)).code, 'plan_activity_dependency_predecessor_incomplete')
  const rejectedPlan = await getPlan(alreadyStarted)
  assert.equal(rejectedPlan.recordRevision, alreadyStarted.revision)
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
  }, member)
  const proposed = schedule.items.find(({ rowId }) => rowId === 'record:' + build.id)
  assert.equal(proposed.baseDurationWorkdays, 4)
  assert.equal(proposed.workdays, 4)
  assert.deepEqual(proposed.schedule, { startDate: '2026-12-04', dueDate: '2026-12-09' })
  assert.equal(schedule.items.find(({ rowId }) => rowId === preparation.id).schedule.startDate, '2026-12-04')
  assert.equal((await act(gated, waiting, 'prepare', 409)).code, 'node_not_active')
  await move(await move(build, 'in_progress'), 'done')
  const woke = await getFlow(gated)
  assert.equal(woke.revision, gated.revision + 1)
  assert.equal(node(woke, 'prepare').attempt, 1)
  assert.equal(node(woke, 'prepare').state, 'active')
  assert.equal((await activationEvents()).length, 1)
  assert.equal((await move(test, 'in_progress', 409)).code, 'plan_activity_predecessors_incomplete_for_start')
  const prepared = await act(gated, woke, 'prepare')
  const reviewed = await act(gated, prepared, 'audit')
  assert.equal(node(reviewed, 'publish').state, 'active')
  assert.equal((await act(gated, reviewed, 'publish', 409)).code, 'plan_activity_predecessors_incomplete_for_finish')
  await move(await move(test, 'in_progress'), 'done')
  assert.equal((await act(gated, reviewed, 'publish')).status, 'done')
  admin.assertHealthy()
}

async function publishTemplate(admin, name, version) {
  await admin.click('button', '发布预检')
  await admin.hasText('发布预检通过')
  await admin.click('button', '发布模板')
  await admin.click('button', '确认发布')
  await admin.hasText(`已发布「${name}」版本 ${version}`)
}
