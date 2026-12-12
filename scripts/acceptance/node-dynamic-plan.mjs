import assert from 'node:assert/strict'
import { createProject, startPilot } from './harness.mjs'
import { planVersion, updatePersonalPlan } from './planning-helpers.mjs'

await run(await startPilot('node-dynamic-plan'))

async function run({ api, actors, suffix }) {
  const space = await api('POST', '/spaces', { name: '动态估分空间 ' + suffix })
  const name = '动态分配交付模板 ' + suffix
  const template = await api('POST', '/templates', { spaceId: space.id, name, draftOnly: true })
  const draftPath = `/templates/${template.id}/draft`
  const blank = await api('GET', draftPath)
  const kind = (id, name, extras = {}) => ({ id, key: id, name, fieldBindings: [], roleIds: [], workflowIds: [], ...extras })
  await api('PUT', draftPath, { draftRevision: blank.draftRevision, name, definition: {
    ...blank.definition,
    types: [kind('delivery', '交付', { roleIds: ['owner'], workflowIds: ['delivery-flow'], defaultWorkflowId: 'delivery-flow' }),
      kind('task', '交付工序', { isTask: true }), kind('private-task', '受限工序', { isTask: true, visibility: 'participants' })],
    roles: [{ id: 'owner', key: 'owner', name: '节点负责人', multiple: true }],
    workflows: [{ id: 'delivery-flow', key: 'delivery-flow', name: '交付流程', initialStatusId: 'todo', transitions: [], statuses: [
      { id: 'todo', name: '待处理', category: 'todo' }, { id: 'active', name: '进行中', category: 'in_progress' },
      { id: 'done', name: '已完成', category: 'done' },
    ], nodeFlow: { startNodeId: 'review', inProgressStatusId: 'active', completedStatusId: 'done',
      nodes: [{ id: 'review', name: '交付评审', defaultScheduleMode: 'dynamic', completion: 'all', roleIds: ['owner'] }], edges: [] } }],
  } })
  const draft = await api('GET', draftPath)
  assert.equal(draft.definition.workflows[0].nodeFlow.nodes[0].defaultScheduleMode, 'dynamic')
  const release = await api('POST', `${draftPath}:publish`, { draftRevision: draft.draftRevision })

  const input = { name: '动态估分交付 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: release.revision }
  const project = await createProject(api, input)
  const projectPath = `/projects/${project.id}`
  for (const role of ['memberA', 'memberB', 'viewer']) {
    await api('PUT', `${projectPath}/members/${actors[role]}`, { role: role === 'viewer' ? 'viewer' : 'editor' })
  }
  const parent = await api('POST', `${projectPath}/records`, { typeId: 'delivery', title: '节点动态分配',
    roleAssignments: { owner: [actors.memberA, actors.memberB, actors.admin] } })
  const parentPath = `${projectPath}/records/${parent.id}`
  const personalPath = `${parentPath}/nodes/review/personal-plan`
  const read = role => api('GET', personalPath, undefined, { role })
  const planPath = parentPath + '/plan'
  await api('PUT', planPath, { ...await planVersion(api, planPath), milestones: [],
    nodeSchedules: [{ nodeId: 'review', schedule: { startDate: '2026-12-01', dueDate: '2026-12-07', estimateMinutes: 600 } }] })
  const createTask = (title, assignee, estimate, typeId = 'task', withinNode = true) => api('POST', `${projectPath}/records`, {
    typeId, title, ownerId: parent.id, ...(withinNode ? { ownerNodeId: 'review' } : {}), assigneeIds: [actors[assignee]],
    schedule: { startDate: '2026-12-03', dueDate: '2026-12-05', estimateMinutes: estimate },
  })
  await createTask('准备材料', 'memberA', 240)
  await createTask('执行记录', 'viewer', 90)
  await createTask('仅挂到工作项', 'memberB', 900, 'task', false)
  const first = await read('memberA')
  assert.equal(first.mode, 'dynamic')
  assert.equal(first.configuredMode, 'dynamic')
  assert.equal(first.dynamic.baselineEstimateMinutes, 600)
  assert.equal(first.dynamic.visibleTaskCount, 2)
  assert.equal(first.dynamic.taskEstimateMinutes, 330)
  assert.equal(first.ownSchedule.estimateMinutes, 240)
  assert.equal((await read('memberB')).ownSchedule.estimateMinutes, 135)
  assert.equal((await read('admin')).ownSchedule.estimateMinutes, 135)
  assert.equal((await read('viewer')).ownSchedule.estimateMinutes, 90)

  await createTask('内部核算', 'memberB', 800, 'private-task')
  assert.deepEqual(await read('memberA'), first)
  assert.equal((await read('admin')).dynamic.overAllocatedEstimateMinutes, 530)

  const participant = await read('viewer')
  assert.equal(participant.ownSchedule.estimateMinutes, 90)
  assert.equal(participant.canEditOwn, false)
  assert.equal(participant.canChangeMode, false)
  await updatePersonalPlan(api, personalPath, 'viewer', participant, { mode: 'per_person' }, 403)
  const save = async changes => updatePersonalPlan(api, personalPath, 'memberA', await read('memberA'), changes)
  await save({ mode: 'per_person' })
  const manual = await read('memberA')
  assert.equal(manual.dynamic, undefined)
  assert.equal(manual.ownSchedule, undefined)
  await save({ schedule: { estimateMinutes: 45 } })
  await save({ mode: 'dynamic' })
  assert.equal((await read('memberA')).ownSchedule.estimateMinutes, 240)
  await save({ mode: 'per_person' })
  assert.equal((await read('memberA')).ownSchedule.estimateMinutes, 45)
  console.log('node dynamic planning: published mode, restricted tasks, task-only participant, and retained personal schedule')
}
