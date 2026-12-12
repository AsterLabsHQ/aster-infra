import assert from 'node:assert/strict'
import { createProject, startPilot } from './harness.mjs'
import { planVersion } from './planning-helpers.mjs'

await run(await startPilot('shared-plan-draft'))

async function run({ suffix, api, actors }) {
  const space = await api('POST', '/spaces', { name: '共享草稿空间 ' + suffix })
  const name = '共享草稿模板 ' + suffix
  const template = await api('POST', '/templates', { spaceId: space.id, name, draftOnly: true })
  const draftPath = `/templates/${template.id}/draft`
  const blank = await api('GET', draftPath)
  const type = (id, name, extra) => ({ id, key: id, name, workflowIds: [], fieldBindings: [], roleIds: [], ...extra })
  await api('PUT', draftPath, { draftRevision: blank.draftRevision, name, definition: {
    ...blank.definition,
    types: [type('delivery', '交付', { workflowIds: ['flow'], defaultWorkflowId: 'flow', roleIds: ['lead', 'operator'],
      fieldBindings: [{ fieldId: 'delivery-note' }] }),
      type('task', '交付任务', { isTask: true, fieldBindings: [{ fieldId: 'delivery-note' }], planDeliverables: {
        fieldIds: ['delivery-note'], relations: [{ relationId: 'evidence-link', direction: 'outbound' }],
      } }),
      type('evidence', '证据工作项', {})],
    fields: [{ id: 'delivery-note', key: 'delivery_note', name: '交付说明', kind: 'text' }],
    relations: [{ id: 'evidence-link', name: '交付证据', reverseName: '来源任务', sourceTypeId: 'task', targetTypeId: 'evidence', sourceMax: 2, targetMax: 1 }],
    roles: [{ id: 'lead', key: 'lead', name: '交付负责人' }, { id: 'operator', key: 'operator', name: '交付执行者' }],
    workflows: [{ id: 'flow', key: 'flow', name: '交付草稿流程', initialStatusId: 'todo', transitions: [], statuses: [
      { id: 'todo', name: '待处理', category: 'todo' }, { id: 'active', name: '进行中', category: 'in_progress' },
      { id: 'done', name: '已完成', category: 'done' },
    ], nodeFlow: { startNodeId: 'prepare', inProgressStatusId: 'active', completedStatusId: 'done',
      planDraftPermissions: { editRoleIds: ['operator'], publishRoleIds: ['lead'] }, nodes: [
      { id: 'prepare', name: '准备节点', completion: 'any', roleIds: ['lead'] },
      { id: 'build', name: '开发节点', completion: 'any', roleIds: ['operator'] },
    ], edges: [{ from: 'prepare', to: 'build' }] } }],
  } })

  const authored = await api('GET', draftPath)
  assert.deepEqual(authored.definition.types.find(({ id }) => id === 'task').planDeliverables, {
    fieldIds: ['delivery-note'], relations: [{ relationId: 'evidence-link', direction: 'outbound' }],
  })
  assert.equal(authored.definition.workflows[0].nodeFlow.nodes.find(({ id }) => id === 'prepare').planDeliverables, undefined)
  assert.deepEqual(authored.definition.workflows[0].nodeFlow.planDraftPermissions, {
    editRoleIds: ['operator'], publishRoleIds: ['lead'],
  })
  const release = await api('POST', draftPath + ':publish', { draftRevision: authored.draftRevision })
  const input = { name: '共享草稿项目 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: release.revision }
  const project = await createProject(api, input)
  const path = `/projects/${project.id}`
  for (const member of [actors.memberA, actors.memberB]) await api('PUT', `${path}/members/${member}`, { role: 'editor' })
  const root = await api('POST', `${path}/records`, { typeId: 'delivery', title: '交付计划',
    roleAssignments: { lead: [actors.memberB], operator: [actors.memberA] } })
  const child = await api('POST', `${path}/records`, { ownerId: root.id, title: '交付材料', typeId: 'task' })
  const evidence = await api('POST', `${path}/records`, { title: '证据工作项 A', typeId: 'evidence' })
  const member = (await api('GET', path + '/members')).items.find(item => item.id === actors.memberA)
  assert.ok(member)
  const planPath = `${path}/records/${root.id}/plan`
  const range = (startDate) => ({ startDate, dueDate: startDate })
  await api('PUT', planPath, { ...await planVersion(api, planPath), milestones: [], nodeSchedules: [
    { nodeId: 'prepare', schedule: range('2027-01-11') }, { nodeId: 'build', schedule: range('2027-01-12') },
  ] })
  const online = await api('GET', planPath)
  const shared = planPath + '/draft'
  const read = (role = 'admin') => api('GET', shared, undefined, { role })
  const initial = await read('memberA')
  assert.equal(initial.canEdit, true)
  assert.equal(initial.canPublish, false)
  assert.equal((await read('memberB')).canPublish, false)
  const prepare = 'node:' + root.id + ':prepare'
  const task = 'record:' + child.id
  const saved = await api('PATCH', shared, { revision: initial.revision, changes: [
    { rowId: prepare, dates: range('2027-01-13') },
    { rowId: task, estimate: { minutes: 0 }, assignees: [actors.memberA],
      dependencies: [{ predecessorId: prepare, kind: 'finish_to_start' }],
      deliverables: {
        fields: { 'delivery-note': '待发布的交付说明' },
        links: [{ relationId: 'evidence-link', direction: 'outbound', targetIds: [evidence.id] }],
      } },
  ] }, { role: 'memberA' })
  await api('POST', shared + ':preview', { revision: saved.revision }, { role: 'memberA', status: 403 })
  assert.deepEqual(await api('GET', planPath), online)
  assert.deepEqual((await api('GET', `${path}/records/${child.id}/links`)).items, [])
  const publisher = await read()
  assert.equal(publisher.canPublish, true)
  assert.equal(publisher.deliverableTargetTitles[evidence.id], evidence.title)
  const review = { revision: publisher.revision, direction: 'forward' }
  const preview = await api('POST', shared + ':preview', review)
  assert.equal(preview.items.find(item => item.rowId === task).schedule.dueDate, '2027-01-14')
  assert.ok(preview.previewHash)
  await api('POST', shared + ':publish', { ...review, previewHash: preview.previewHash })
  const updated = await api('GET', planPath)
  assert.deepEqual(updated.rows.find(({ nodeId }) => nodeId === 'prepare').schedule, range('2027-01-13'))
  assert.deepEqual(updated.rows.find(({ nodeId }) => nodeId === 'build').schedule, range('2027-01-14'))
  const publishedTask = updated.rows.find(({ recordId, kind }) => recordId === child.id && kind === 'task')
  assert.deepEqual(publishedTask.schedule, { ...range('2027-01-14'), estimateMinutes: 0 })
  assert.deepEqual(publishedTask.assigneeIds, [actors.memberA])
  assert.equal(publishedTask.activityDependencies[0].predecessorId, `node:${root.id}:prepare`)
  assert.equal((await api('GET', `${path}/records/${child.id}`)).values['delivery-note'], '待发布的交付说明')
  assert.deepEqual((await api('GET', `${path}/records/${child.id}/links`)).items.map(({ record }) => record.id), [evidence.id])
  const linkedEvidence = await api('GET', `${path}/records/${evidence.id}`)
  assert.equal(linkedEvidence.revision, evidence.revision)
  assert.equal(linkedEvidence.status, evidence.status)
  const empty = await read('memberA')
  assert.deepEqual(empty.changes, [])
  await api('PATCH', shared, { revision: empty.revision, changes: [{ rowId: task, plannedDuration: { workdays: 4 } }] }, { role: 'memberA' })
  const scratch = await read()
  assert.equal(scratch.changes.find(item => item.rowId === task).plannedDuration.workdays, 4)
  await api('POST', shared + ':reset', { revision: scratch.revision })
  assert.deepEqual((await read('memberA')).changes, [])
  assert.deepEqual(await api('GET', planPath), updated)
  const currentTask = updated.rows.find(({ recordId, kind }) => recordId === child.id && kind === 'task')
  await api('PATCH', `${path}/records/${child.id}`, { revision: currentTask.recordRevision, schedule: { ...currentTask.schedule, estimateMinutes: 12 } })
  const refreshed = await api('GET', planPath, undefined, { role: 'memberA' })
  assert.equal(refreshed.rows.find(item => item.id === task).schedule.estimateMinutes, 12)
  console.log('shared plan draft: role gates, assignees, staged dependencies, deliverable fields and linked work items, publish and refresh')
}
