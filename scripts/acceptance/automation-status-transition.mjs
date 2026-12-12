import assert from 'node:assert/strict'
import { startPilot, eventually } from './harness.mjs'
import { setupAutomation } from './automation-helpers.mjs'

const { api, suffix } = await startPilot('automation-status-transition')
const definition = {
  types: [{ id: 'issue', key: 'issue', name: '待派发事项', workflowIds: ['dispatch-flow', 'alternate-flow'], defaultWorkflowId: 'dispatch-flow',
    roleIds: ['owner'], fieldBindings: [] }],
  roles: [{ id: 'owner', key: 'owner', name: '负责人' }],
  workflows: [{ id: 'dispatch-flow', key: 'dispatch-flow', name: '事项派发流程', initialStatusId: 'queued', statuses: [
    { id: 'queued', name: '待派发', category: 'todo' }, { id: 'active', name: '已派发', category: 'in_progress' },
    { id: 'done', name: '已结束', category: 'done' },
  ], transitions: [{ from: 'queued', to: 'active' }, { from: 'queued', to: 'done', roleIds: ['owner'] },
    { from: 'active', to: 'done' }] }, { id: 'alternate-flow', key: 'alternate-flow', name: '其他事项流程', initialStatusId: 'queued', statuses: [
    { id: 'queued', name: '待另一组确认', category: 'todo' }, { id: 'done', name: '另一组已确认', category: 'done' },
  ], transitions: [{ from: 'queued', to: 'done' }] }],
}
const preset = {
  id: 'dispatch', name: '新建后派发', trigger: { eventType: 'work_item.created', typeId: 'issue' },
  action: { kind: 'transition_status', workflowId: 'dispatch-flow', fromStatusId: 'queued', toStatusId: 'active' },
}
const { projectPath, rulesPath: rules, activate, installationId } = await setupAutomation(api, suffix, definition, [preset])
const records = projectPath + '/records'
const fixture = await api('POST', records, { typeId: 'issue', title: '启用前创建的试算事项' })
const history = await api('GET', `${records}/${fixture.id}/history`)
const creation = history.items.find(({ type }) => type === 'work_item.created')
assert.ok(creation)

const rule = await activate(preset)
assert.deepEqual(rule.action, preset.action)
const preview = await api('POST', rules + '/' + rule.id + ':preview', { eventId: creation.id, expectedRevision: rule.revision })
assert.equal(preview.status, 'would_apply')
assert.deepEqual((await api('GET', rules + '/' + rule.id + '/runs')).items, [])
const unmodified = await api('GET', `${records}/${fixture.id}`)
assert.deepEqual([unmodified.status, unmodified.revision], ['queued', fixture.revision])
const live = await api('POST', records, { typeId: 'issue', title: '启用后创建的派发事项' })
const receipt = await eventually(
  async () => (await api('GET', rules + '/' + rule.id + '/runs')).items.find(item => item.sourceRecordId === live.id),
  run => !!run, 'status transition receipt',
)
assert.equal(receipt.status, 'succeeded')
const completed = await api('GET', `${records}/${live.id}`)
assert.equal(completed.status, 'active')
assert.notEqual(completed.revision, live.revision)
const transitions = (await api('GET', `${records}/${live.id}/history`)).items.filter(({ type }) => type === 'work_item.status_changed')
assert.equal(transitions.length, 1)

const manual = '手动配置结单'
await api('PUT', rules + '/complete', {
  name: manual, installationId, enabled: false,
  trigger: { eventType: 'work_item.status_changed', typeId: 'issue', statusId: 'active' },
  action: { kind: 'transition_status', workflowId: 'dispatch-flow', fromStatusId: 'active', toStatusId: 'done' },
})
const projectRule = (await api('GET', rules)).items.find(({ name }) => name === manual)
assert.equal(projectRule.enabled, false)
assert.equal(projectRule.trigger.statusId, 'active')
assert.deepEqual(projectRule.action, { kind: 'transition_status', workflowId: 'dispatch-flow', fromStatusId: 'active', toStatusId: 'done' })
console.log('automation status transition: template authoring, application activation, read-only preview, and live guarded transition')
