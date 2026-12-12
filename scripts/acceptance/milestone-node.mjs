import assert from 'node:assert/strict'
import { createProject, startPilot } from './harness.mjs'
import { planVersion, startSchedule } from './planning-helpers.mjs'

await run(await startPilot('milestone-node'))

async function run({ api, actors, suffix }) {
  const space = await api('POST', '/spaces', { name: '里程碑节点空间 ' + suffix })
  const name = '发布里程碑模板 ' + suffix
  const template = await api('POST', '/templates', { spaceId: space.id, name, draftOnly: true })
  const draftPath = `/templates/${template.id}/draft`
  const blank = await api('GET', draftPath)
  const kind = (id, title, extras) => ({ id, key: id, name: title, roleIds: [], workflowIds: [], fieldBindings: [], ...extras })
  await api('PUT', draftPath, { draftRevision: blank.draftRevision, name, definition: {
    ...blank.definition,
    types: [kind('delivery', '版本交付', { roleIds: ['lead'], workflowIds: ['flow'], defaultWorkflowId: 'flow' }),
      kind('task', '交付任务', { isTask: true })],
    roles: [{ id: 'lead', key: 'lead', name: '交付负责人' }],
    workflows: [{ id: 'flow', key: 'flow', name: '发布评审流程', initialStatusId: 'todo', transitions: [], statuses: [
      { id: 'todo', name: '待处理', category: 'todo' }, { id: 'active', name: '进行中', category: 'in_progress' },
      { id: 'done', name: '已完成', category: 'done' },
    ], nodeFlow: { startNodeId: 'review', inProgressStatusId: 'active', completedStatusId: 'done',
      nodes: [{ id: 'review', name: '发布评审', completion: 'any', roleIds: ['lead'],
        milestone: true }], edges: [] } }],
  } })
  const authored = await api('GET', draftPath)
  const node = authored.definition.workflows[0].nodeFlow.nodes[0]
  assert.equal(node.milestone, true)
  assert.equal(node.baseDurationWorkdays, undefined)
  assert.equal(node.defaultScheduleMode, undefined)
  const release = await api('POST', draftPath + ':publish', { draftRevision: authored.draftRevision })
  const input = { name: '发布里程碑交付 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: release.revision }
  const project = await createProject(api, input)
  const projectPath = `/projects/${project.id}`
  await api('PUT', `${projectPath}/members/${actors.memberA}`, { role: 'editor' })
  const root = await api('POST', `${projectPath}/records`, { typeId: 'delivery', title: '版本交付评审',
    roleAssignments: { lead: [actors.memberA] } })
  const path = `${projectPath}/records/${root.id}`
  const plan = () => api('GET', `${path}/plan`)
  const milestones = [{ id: 'notice', title: '旧日期标记', date: '2026-12-14' }]
  const planPath = path + '/plan'
  await api('PUT', planPath, { ...await planVersion(api, planPath), milestones, nodeSchedules: [] })
  const task = await api('POST', `${projectPath}/records`, {
    typeId: 'task', title: '发布材料核对', ownerId: root.id, ownerNodeId: 'review',
    schedule: { startDate: '2026-12-09', dueDate: '2026-12-11' },
  })

  const editor = { role: 'memberA' }
  const tasks = await api('GET', path + '/nodes/review/tasks', undefined, editor)
  assert.deepEqual(tasks.items.map(row => row.id), [task.id])
  assert.equal((await api('GET', planPath, undefined, editor)).settings.revision, undefined)
  const version = await planVersion(api, planPath)
  const save = (dueDate, status) => api('PUT', planPath, {
    ...version, milestones, nodeSchedules: [{ nodeId: 'review', schedule: { dueDate } }],
  }, { status })
  assert.equal((await save('2026-12-10', 409)).code, 'record_milestone_date_conflict')
  assert.equal((await plan()).settings.nodeSchedules.length, 0)
  await save('2026-12-11', 200)
  const saved = await plan()
  assert.deepEqual(saved.settings.nodeSchedules, [{ nodeId: 'review', schedule: { dueDate: '2026-12-11' } }])
  assert.deepEqual(saved.settings.milestones, milestones)
  assert.equal(saved.rows.find(({ nodeId }) => nodeId === 'review').isMilestone, true)

  const preview = await startSchedule(api, planPath, { direction: 'forward', anchorDate: '2026-12-07' })
  const anchor = preview.item('node:' + root.id + ':review')
  assert.equal(anchor.fixed, true)
  assert.equal(anchor.isMilestone, true)
  assert.deepEqual(anchor.schedule, { dueDate: '2026-12-11' })
  console.log('milestone nodes: template publication, due-only plan, owned task guard and separate timeline marker')
}
