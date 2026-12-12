import assert from 'node:assert/strict'
import { createProject, startPilot } from './harness.mjs'
import { planVersion, startSchedule } from './planning-helpers.mjs'

await run(await startPilot('node-date-coverage'))

async function run({ api, actors, suffix }) {
  const space = await api('POST', '/spaces', { name: '节点日期覆盖 ' + suffix })
  const name = '交付日期模板 ' + suffix
  const template = await api('POST', '/templates', { spaceId: space.id, name, draftOnly: true })
  const draftPath = `/templates/${template.id}/draft`
  const blank = await api('GET', draftPath)
  const kind = (id, name, extras = {}) => ({ id, key: id, name, roleIds: [], workflowIds: [], fieldBindings: [], ...extras })
  const draft = await api('PUT', draftPath, { draftRevision: blank.draftRevision, name, definition: {
    ...blank.definition,
    types: [kind('delivery', '交付', { roleIds: ['lead', 'verifier'], workflowIds: ['flow'], defaultWorkflowId: 'flow' }),
      kind('task', '只读边界任务', { isTask: true, actionPolicy: { update: { creator: true } } }),
      kind('private-task', '受限边界任务', { isTask: true, visibility: 'participants' })],
    roles: [{ id: 'lead', key: 'lead', name: '交付负责人' }, { id: 'verifier', key: 'verifier', name: '复核负责人' }],
    workflows: [{ id: 'flow', key: 'flow', name: '交付流程', initialStatusId: 'todo', transitions: [], statuses: [
      { id: 'todo', name: '待处理', category: 'todo' }, { id: 'active', name: '进行中', category: 'in_progress' },
      { id: 'done', name: '已完成', category: 'done' },
    ], nodeFlow: { startNodeId: 'review', inProgressStatusId: 'active', completedStatusId: 'done',
      nodes: [{ id: 'review', name: '交付评审', completion: 'any', roleIds: ['lead'] },
        { id: 'verify', name: '受限复核', completion: 'any', roleIds: ['verifier'], restricted: true }],
      edges: [{ from: 'review', to: 'verify' }] } }],
  } })
  const release = await api('POST', `${draftPath}:publish`, { draftRevision: draft.draftRevision })
  const config = { name: '日期覆盖交付 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: release.revision }
  const project = await createProject(api, config)
  const projectPath = `/projects/${project.id}`
  await api('PUT', `${projectPath}/members/${actors.memberA}`, { role: 'editor' })
  await api('PUT', `${projectPath}/members/${actors.viewer}`, { role: 'viewer' })
  const root = await api('POST', `${projectPath}/records`, { typeId: 'delivery', title: '节点覆盖计划',
    roleAssignments: { lead: [actors.memberA], verifier: [actors.admin] } })
  const rootPath = `${projectPath}/records/${root.id}`
  const planPath = `${rootPath}/plan`
  const before = { startDate: '2026-12-08', dueDate: '2026-12-10', estimateMinutes: 75 }
  await api('PUT', planPath, { ...await planVersion(api, planPath), milestones: [],
    nodeSchedules: [{ nodeId: 'review', schedule: before }] })
  const task = (title, startDate, dueDate, node = 'review', typeId = 'task') => api('POST', `${projectPath}/records`, {
    typeId, ownerId: root.id, ...(node ? { ownerNodeId: node } : {}), title, schedule: { startDate, dueDate },
  })
  const first = await task('前段固定任务', '2026-12-07', '2026-12-09')
  const second = await task('后段固定任务', '2026-12-09', '2026-12-11')
  await task('普通子任务日期范围', '2026-12-01', '2026-12-30', '')
  const getSchedule = async () => (await api('GET', planPath)).settings.nodeSchedules.find(({ nodeId }) => nodeId === 'review').schedule

  const options = { containNodeId: 'review' }
  const previewPath = planPath + '/schedule:preview'
  await api('POST', previewPath, options, { role: 'viewer', status: 403 })
  const proposal = await startSchedule(api, planPath, options)
  const rowId = 'node:' + root.id + ':review'
  assert.deepEqual(proposal.item(rowId).schedule, { ...before, startDate: '2026-12-07', dueDate: '2026-12-11' })
  assert.deepEqual(await getSchedule(), before)

  const added = await task('预览后新增的固定任务', '2026-12-04', '2026-12-07')
  assert.equal((await proposal.apply(409)).code, 'stale_record_plan_schedule_preview')
  assert.deepEqual(await getSchedule(), before)
  const updated = await startSchedule(api, planPath, options)
  assert.deepEqual(updated.item(rowId).schedule, { ...before, startDate: '2026-12-04', dueDate: '2026-12-11' })
  const undo = await updated.apply()
  assert.deepEqual(await getSchedule(), { startDate: '2026-12-04', dueDate: '2026-12-11', estimateMinutes: 75 })
  for (const item of [first, second, added]) {
    const current = await api('GET', `${projectPath}/records/${item.id}`)
    assert.deepEqual(current.schedule, item.schedule)
    assert.equal(current.revision, item.revision)
  }

  await undo()
  assert.deepEqual(await getSchedule(), before)

  await task('隐藏的日期边界名称', '2026-12-01', '2026-12-31', 'review', 'private-task')
  const hidden = await api('POST', previewPath, options, { role: 'memberA', status: 403 })
  assert.equal(hidden.code, 'record_plan_schedule_authority_required')
  assert.doesNotMatch(JSON.stringify(await api('GET', planPath, undefined, { role: 'memberA' })), /隐藏的日期边界名称/)
  assert.deepEqual(await getSchedule(), before)
  console.log('node date coverage: fixed children, permission hints, preview staleness, apply, undo, hidden scope')
}
