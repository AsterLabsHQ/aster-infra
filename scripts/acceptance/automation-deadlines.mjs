import assert from 'node:assert/strict'
import { startPilot, eventually } from './harness.mjs'
import { setupAutomation } from './automation-helpers.mjs'

const { api, suffix, actors } = await startPilot('automation-deadlines')
const definition = {
  types: [
    { id: 'issue', key: 'issue', name: '事项', workflowIds: [], roleIds: ['reviewer'],
      fieldBindings: [{ fieldId: 'launch' }, { fieldId: 'private_date', readRoleIds: ['reviewer'] }, { fieldId: 'marker' }] },
    { id: 'pipeline', key: 'pipeline', name: '流程交付', roleIds: ['reviewer'],
      workflowIds: ['pipeline-flow'], defaultWorkflowId: 'pipeline-flow', fieldBindings: [{ fieldId: 'marker' }] },
  ],
  roles: [{ id: 'reviewer', key: 'reviewer', name: '复核人' }],
  fields: [
    { id: 'launch', key: 'launch', name: '计划上线日', kind: 'date' },
    { id: 'private_date', key: 'private_date', name: '内部日期', kind: 'date' },
    { id: 'marker', key: 'marker', name: '期限标记', kind: 'text' },
  ],
  workflows: [{
    id: 'pipeline-flow', key: 'pipeline-flow', name: '交付审批流',
    initialStatusId: 'todo', transitions: [], statuses: [
      { id: 'todo', name: '待开始', category: 'todo' },
      { id: 'doing', name: '处理中', category: 'in_progress' },
      { id: 'done', name: '已结束', category: 'done' },
    ],
    nodeFlow: {
      startNodeId: 'accept', inProgressStatusId: 'doing', completedStatusId: 'done',
      nodes: [
        { id: 'accept', name: '受理节点', roleIds: ['reviewer'], completion: 'any' },
        { id: 'verify', name: '复核节点', roleIds: ['reviewer'], completion: 'any' },
        { id: 'archive', name: '归档节点', roleIds: ['reviewer'], completion: 'any' },
      ],
      edges: [{ from: 'accept', to: 'verify' }, { from: 'accept', to: 'archive' }],
    },
  }],
}
const preset = {
  id: 'launch', name: '上线提醒',
  trigger: {
    eventType: 'work_item.date_reached', typeId: 'issue', fieldId: 'launch',
    deadline: { source: 'date_field', offsetDays: -1, localTime: '10:15', timeZone: 'Asia/Shanghai',
      recurrence: { everyDays: 2, stopWhen: [{ fieldId: 'marker', equals: '停止提醒' }] } },
  },
  action: { kind: 'set_fields', values: { marker: '即将上线' } },
}
const nodePreset = {
  id: 'dwell', name: '停留提醒',
  trigger: { eventType: 'work_item.dwell_elapsed', typeId: 'pipeline', workflowId: 'pipeline-flow',
    nodeIds: ['accept', 'verify'], dwell: { source: 'node', durationMinutes: 60 } },
  action: { kind: 'set_fields', values: { marker: '超时' } },
}
const { projectPath, rulesPath, activate, installationId } = await setupAutomation(api, suffix, definition, [preset, nodePreset])
const launch = await activate(preset)
await activate(nodePreset)
const preview = (rule, record, options) => api('POST', rulesPath + '/' + rule.id + ':preview',
  { recordId: record.id, expectedRevision: rule.revision, ...options })
const future = new Date(Date.now() + 5 * 86_400_000)
const launchDate = future.toISOString().slice(0, 10)
const launchDeadline = new Date(launchDate + 'T02:15:00Z')
launchDeadline.setUTCDate(launchDeadline.getUTCDate() - 1)
const title = '日期试算事项'
const item = await api('POST', projectPath + '/records', {
  typeId: 'issue', title, values: { launch: launchDate },
})
const undated = await api('POST', projectPath + '/records', { typeId: 'issue', title: '尚无上线日期的事项' })
const planned = await preview(launch, item)
assert.equal(planned.status, 'would_apply')
assert.equal(Date.parse(planned.scheduledFor), launchDeadline.valueOf())
assert.equal(planned.datePhase, 'early')
assert.equal((await api('GET', projectPath + '/records/' + item.id)).revision, item.revision)
const stopped = await api('PATCH', projectPath + '/records/' + item.id, { revision: item.revision, values: { marker: '停止提醒' } })
assert.equal((await preview(launch, stopped)).reasonCode, 'recurrence_stopped')
assert.equal((await preview(launch, undated)).status, 'skipped')

// An event preview must still work after configuring deadline-based rules.
const eventRule = await api('PUT', rulesPath + '/event-preview', {
  name: '事件试算', enabled: false, installationId,
  trigger: { eventType: 'work_item.created', typeId: 'issue' }, action: preset.action,
})
const history = await api('GET', projectPath + '/records/' + undated.id + '/history')
const createdEvent = history.items.find(event => event.type === 'work_item.created')
assert.ok(createdEvent?.id)
const eventResult = await api('POST', rulesPath + '/event-preview:preview', { eventId: createdEvent.id })
assert.equal(eventResult.status, 'would_apply')
assert.equal(eventResult.ruleId, eventRule.id)
assert.equal(eventResult.eventId, createdEvent.id)
assert.equal((await api('GET', projectPath + '/records/' + undated.id)).revision, undated.revision)

const date = launchDate
const memberId = actors.admin
const nodeTitle = '按节点日期试算的交付'
const record = await api('POST', projectPath + '/records', {
  typeId: 'pipeline', title: nodeTitle, roleAssignments: { reviewer: [memberId] },
})
const planPath = projectPath + '/records/' + record.id + '/plan'
const plan = await api('GET', planPath)
await api('PUT', planPath, {
  recordRevision: plan.recordRevision, revision: plan.settings.revision,
  nodeSchedules: [
    { nodeId: 'archive', schedule: { startDate: new Date(Date.parse(date) - 86_400_000).toISOString().slice(0, 10) } },
    { nodeId: 'verify', schedule: { startDate: date } },
    { nodeId: 'accept', schedule: { startDate: new Date(Date.parse(date) + 86_400_000).toISOString().slice(0, 10) } },
  ],
  milestones: [],
})
const nodeRule = {
  name: '选定节点开工提醒', installationId, enabled: false, action: preset.action,
  trigger: { eventType: 'work_item.date_reached', typeId: 'pipeline', workflowId: 'pipeline-flow',
    nodeIds: ['accept', 'verify'], deadline: { source: 'node_planned_start', offsetDays: 0, localTime: '09:00', timeZone: 'UTC' } },
}
const nodePath = rulesPath + '/node-start'
const selected = await api('PUT', nodePath, nodeRule)
assert.deepEqual(selected.trigger, nodeRule.trigger)
const earliest = await preview(selected, record)
assert.equal(earliest.status, 'would_apply')
assert.equal(earliest.sourceNodeId, 'verify')
assert.equal(earliest.sourceNodeAttempt, 1)
assert.equal(Date.parse(earliest.scheduledFor), Date.parse(date + 'T09:00:00Z'))
const { nodeIds, ...allNodes } = nodeRule.trigger
const cleared = await api('PUT', nodePath, { ...nodeRule, trigger: allNodes, expectedRevision: selected.revision })
assert.equal(cleared.revision, selected.revision + 1)
assert.equal(cleared.trigger.nodeId, undefined)
assert.equal(cleared.trigger.nodeIds, undefined)
assert.equal((await preview(cleared, record)).sourceNodeId, 'archive')

const statusItem = await api('POST', projectPath + '/records', { typeId: 'issue', title: '状态停留试算事项' })
await api('PATCH', projectPath + '/records/' + statusItem.id, { revision: statusItem.revision, status: 'in_progress' })
const nodeItem = await api('POST', projectPath + '/records', {
  typeId: 'pipeline', title: '节点停留试算事项', roleAssignments: { reviewer: [memberId] },
})
for (const [source, target, selector] of [
  ['status', statusItem, { typeId: 'issue', statusId: 'in_progress' }],
  ['node', nodeItem, { typeId: 'pipeline', workflowId: 'pipeline-flow', nodeIds: ['accept', 'verify'] }],
]) {
  const dwell = await api('PUT', rulesPath + '/dwell-' + source, {
    name: source + ' 停留十五分钟', enabled: false, installationId, action: preset.action,
    trigger: { ...selector, eventType: 'work_item.dwell_elapsed', dwell: { source, durationMinutes: 15 } },
  })
  assert.deepEqual(dwell.trigger, {
    ...selector, eventType: 'work_item.dwell_elapsed', dwell: { source, durationMinutes: 15 },
  })
  const result = await preview(dwell, target)
  assert.equal(result.status, 'would_apply')
  assert.equal(Date.parse(result.scheduledFor) - Date.parse(result.sourceEnteredAt), 15 * 60_000)
  if (source === 'status') assert.equal(result.sourceStatusId, 'in_progress')
  else assert.equal(result.sourceNodeId, 'accept')
}

const deadline = new Date(Math.ceil((Date.now() + 12000) / 60000) * 60000)
const [day, clock] = deadline.toISOString().split('T')
const itemPath = projectPath + '/records/' + item.id
const rulePath = rulesPath + '/one-shot'
const options = {
  name: '计划到期执行', installationId, enabled: true,
  trigger: { eventType: 'work_item.date_reached', typeId: 'issue',
    deadline: { source: 'planned_due_date', offsetDays: 0, localTime: clock.slice(0, 5), timeZone: 'UTC' } },
  action: { kind: 'set_fields', values: { marker: '到期执行成功' } },
}
await api('PUT', rulePath, options)
const rule = (await api('GET', rulesPath)).items.find(item => item.id === 'one-shot')
assert.ok(rule)
assert.equal(rule.enabled, true)
assert.equal(rule.installationId, installationId)
assert.deepEqual(rule.trigger.deadline, options.trigger.deadline)
assert.ok(Date.parse(rule.updatedAt) <= deadline.valueOf(), 'rule must be enabled before the first slot')
await api('PATCH', itemPath, { revision: stopped.revision, schedule: { dueDate: day } })
const recurringName = '项目日期循环执行'
const recurringPath = rulesPath + '/recurring-live'
const recurring = await api('PUT', recurringPath, {
  name: recurringName, installationId, enabled: true,
  trigger: { eventType: 'work_item.date_reached', typeId: 'issue', fieldId: 'launch',
    deadline: { source: 'date_field', offsetDays: 0, localTime: clock.slice(0, 5), timeZone: 'UTC', recurrence: { everyDays: 2 } } },
  action: { kind: 'set_fields', values: { marker: '循环执行成功' } },
})
const repeatingItem = await api('POST', projectPath + '/records', {
  typeId: 'issue', title: '循环规则首次到期', values: { launch: day },
})
assert.ok(Date.now() < deadline.valueOf() - 5000, 'work item must be scheduled before the minute boundary')
assert.ok(Date.parse(recurring.updatedAt) <= deadline.valueOf(), 'recurring rule must be enabled before its first slot')
assert.deepEqual((await api('GET', rulePath + '/runs')).items, [])
console.log('automation deadlines: project rule enabled before ' + deadline.toISOString())
const [runs, recurringRuns] = await eventually(async () => Promise.all([rulePath, recurringPath].map(async path =>
  (await api('GET', path + '/runs')).items)), results => results.every(list => list.length),
  'due and recurring receipts', deadline.valueOf() - Date.now() + 25000)
assert.equal(runs.length, 1)
assert.equal(runs[0].sourceRecordId, item.id)
assert.equal(Date.parse(runs[0].scheduledFor), deadline.valueOf())
assert.ok(Date.parse(runs[0].processedAt) >= deadline.valueOf(), 'worker receipt must follow the trigger time')
assert.equal(runs[0].status, 'succeeded')
assert.equal((await api('GET', itemPath)).values.marker, '到期执行成功')
assert.equal(recurringRuns.length, 1)
assert.equal(recurringRuns[0].sourceRecordId, repeatingItem.id)
assert.equal(recurringRuns[0].occurrenceDate, day)
assert.equal(recurringRuns[0].datePhase, 'due')
assert.equal(recurringRuns[0].status, 'succeeded')
assert.equal(Date.parse(recurringRuns[0].scheduledFor), deadline.valueOf())
assert.equal((await api('GET', projectPath + '/records/' + repeatingItem.id)).values.marker, '循环执行成功')

const update = (expectedRevision, offsetDays, status) => api('PUT', rulePath, {
  ...options, expectedRevision, trigger: { ...options.trigger, deadline: { ...options.trigger.deadline, offsetDays } },
}, { status })
const revised = await update(rule.revision, 1)
assert.equal(revised.revision, rule.revision + 1)
assert.deepEqual(revised.action, rule.action)
assert.deepEqual(revised.trigger.deadline, { ...rule.trigger.deadline, offsetDays: 1 })
assert.equal((await api('GET', rulePath + '/runs')).items.length, 1)
const latest = await update(revised.revision, 3)
await update(revised.revision, 2, 409)
const persisted = (await api('GET', rulesPath)).items.find(item => item.id === rule.id)
assert.equal(persisted.revision, latest.revision)
assert.equal(persisted.trigger.deadline.offsetDays, 3)
console.log('PASS automation-deadlines: recurrence, dwell, node selection, scheduler receipts and stale revisions')
