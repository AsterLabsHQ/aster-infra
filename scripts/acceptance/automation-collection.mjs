import assert from 'node:assert/strict'
import { startPilot, eventually } from './harness.mjs'
import { setupAutomation } from './automation-helpers.mjs'

const { api, suffix } = await startPilot('automation-collection')
const definition = {
  types: [{ id: 'issue', key: 'issue', name: '事项', roleIds: [], workflowIds: ['issue-flow'], defaultWorkflowId: 'issue-flow',
    fieldBindings: [{ fieldId: 'queue' }, { fieldId: 'marker' }, { fieldId: 'target_date' }] }],
  fields: [
    { id: 'queue', key: 'queue', name: '跟进状态', kind: 'text' },
    { id: 'marker', key: 'marker', name: '周期处理结果', kind: 'text' },
    { id: 'target_date', key: 'target_date', name: '目标日期', kind: 'date' },
  ],
  workflows: [{ id: 'issue-flow', key: 'issue-flow', name: '事项状态流', initialStatusId: 'todo', statuses: [
    { id: 'todo', name: '待处理', category: 'todo' }, { id: 'done', name: '已结束', category: 'done' },
  ], transitions: [{ from: 'todo', to: 'done' }] }],
}
const start = new Date(Date.now() + 5 * 86_400_000)
const startDate = start.toISOString().slice(0, 10)
const endDate = new Date(start.getTime() + 30 * 86_400_000).toISOString().slice(0, 10)
const weekday = start.getUTCDay() || 7
const preset = {
  id: 'fortnight', name: '隔周跟进待处理事项', conditions: [{ fieldId: 'queue', equals: '待跟进' }],
  trigger: { eventType: 'automation.collection_scheduled', typeId: 'issue', collection: {
    frequency: 'week', every: 2, startDate, endDate, localTime: '09:10', timeZone: 'UTC', weekday,
    filters: [
      { kind: 'status', operator: 'in', workflowId: 'issue-flow', statusIds: ['todo'] },
      { kind: 'date_window', source: 'date_field', fieldId: 'target_date', fromDays: 0, toDays: 0 },
    ],
  } },
  action: { kind: 'set_fields', values: { marker: '周期执行成功' } },
}
const { projectPath, rulesPath, activate, installationId } = await setupAutomation(api, suffix, definition, [preset])
const match = await api('POST', projectPath + '/records', {
  typeId: 'issue', title: '符合周期条件的事项', values: { queue: '待跟进', target_date: startDate },
})
const other = await api('POST', projectPath + '/records', {
  typeId: 'issue', title: '已办结的事项', values: { queue: '待跟进', target_date: startDate },
})
await api('PATCH', projectPath + '/records/' + other.id, { revision: other.revision, status: 'done' })
const wrongDate = await api('POST', projectPath + '/records', {
  typeId: 'issue', title: '不在日期窗口的事项', values: { queue: '待跟进', target_date: endDate },
})

const presetRule = await activate(preset)
assert.equal(presetRule.name, preset.name)
assert.deepEqual(presetRule.trigger, preset.trigger)
assert.deepEqual(presetRule.conditions, preset.conditions)
const configured = await api('GET', rulesPath + '/' + presetRule.id + '/collection-preview')
assert.equal(Date.parse(configured.nextScheduledFor), Date.parse(startDate + 'T09:10:00Z'))
assert.equal(configured.filterDate, startDate)
assert.deepEqual(configured.samples.map(({ recordId }) => recordId), [match.id])
assert.equal((await api('GET', projectPath + '/records/' + match.id)).revision, match.revision)

const deadline = new Date(Math.ceil((Date.now() + 12_000) / 60_000) * 60_000)
const [day, clock] = deadline.toISOString().split('T')
await api('PATCH', projectPath + '/records/' + match.id, { revision: match.revision, schedule: { dueDate: day } })
const name = '到点运行的日周期'
await api('PUT', rulesPath + '/daily', {
  name, enabled: true, installationId, conditions: preset.conditions, action: preset.action,
  trigger: { ...preset.trigger, collection: {
    frequency: 'day', every: 1, startDate: day, localTime: clock.slice(0, 5), timeZone: 'UTC',
    filters: [{ kind: 'date_window', source: 'planned_due_date', fromDays: 0, toDays: 0 }],
  } },
})
const rule = (await api('GET', rulesPath)).items.find(item => item.name === name)
assert.equal(rule.trigger.collection.frequency, 'day')
assert.equal(rule.trigger.collection.localTime, clock.slice(0, 5))
assert.deepEqual(rule.trigger.collection.filters, [{ kind: 'date_window', source: 'planned_due_date', fromDays: 0, toDays: 0 }])
assert.ok(Date.now() < deadline.valueOf() - 5000, 'rule must be configured before its first occurrence')
const rulePath = rulesPath + '/' + rule.id
assert.deepEqual((await api('GET', rulePath + '/collection-batches')).items, [])
const batches = await eventually(
  async () => (await api('GET', rulePath + '/collection-batches')).items,
  items => items[0]?.status === 'completed', 'scheduled collection batch', deadline.valueOf() - Date.now() + 25000,
)
assert.equal(batches.length, 1)
const [batch] = batches
assert.equal(batch.status, 'completed')
assert.equal(batch.occurrenceDate, day)
assert.equal(Date.parse(batch.scheduledFor), deadline.valueOf())
assert.equal(batch.matchedCount, 1)
assert.equal(batch.succeededCount, 1)
const { items: receipts } = await api('GET', rulePath + '/runs')
assert.deepEqual(receipts.map(({ collectionBatchId, sourceRecordId }) => [collectionBatchId, sourceRecordId]), [[batch.id, match.id]])
assert.equal((await api('GET', projectPath + '/records/' + match.id)).values.marker, '周期执行成功')
assert.equal((await api('GET', projectPath + '/records/' + other.id)).values.marker, undefined)
assert.equal((await api('GET', projectPath + '/records/' + wrongDate.id)).values.marker, undefined)
console.log('automation collection: template calendar, status and date filters, read-only preview, live batch and per-item audit verified')
