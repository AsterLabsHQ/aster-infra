import assert from 'node:assert/strict'
import { createProject, startPilot } from './harness.mjs'
import { startSchedule } from './planning-helpers.mjs'

await run(await startPilot('template-date-rules'))

async function run({ suffix, api, actors }) {
  const space = await api('POST', '/spaces', { name: '模板排期空间 ' + suffix })
  const name = '交付排期模板 ' + suffix
  const template = await api('POST', '/templates', { spaceId: space.id, name, draftOnly: true })
  const draftPath = `/templates/${template.id}/draft`
  const blank = await api('GET', draftPath)
  const type = (id, name, extra) => ({ id, key: id, name, workflowIds: [], fieldBindings: [], roleIds: [], ...extra })
  await api('PUT', draftPath, { draftRevision: blank.draftRevision, name, definition: {
    ...blank.definition,
    types: [type('delivery', '交付', { workflowIds: ['flow'], defaultWorkflowId: 'flow', roleIds: ['lead'] }),
      type('task', '交付任务', { isTask: true })],
    roles: [{ id: 'lead', key: 'lead', name: '交付负责人' }],
    workflows: [{ id: 'flow', key: 'flow', name: '交付流程', initialStatusId: 'todo', transitions: [], statuses: [
      { id: 'todo', name: '待处理', category: 'todo' }, { id: 'active', name: '进行中', category: 'in_progress' },
      { id: 'done', name: '已完成', category: 'done' },
    ], nodeFlow: { startNodeId: 'prepare', inProgressStatusId: 'active', completedStatusId: 'done',
      nodes: [{ id: 'prepare', name: '准备节点', completion: 'any', roleIds: ['lead'] }], edges: [] } }],
  }, taskTemplates: [{ id: 'delivery-tasks', name: '交付任务模板', parentTypeId: 'delivery', parentWorkflowId: 'flow', defaultOnCreate: true,
    scheduleRules: [{ source: { nodeId: 'prepare' }, sourceDate: 'finish', target: { taskItemId: 'proof' }, targetDate: 'start', offsetWorkdays: 0 }],
    items: [{ id: 'proof', title: '准备材料', typeId: 'task', durationWorkdays: 2, estimateMinutes: 0 }] }] })

  const authored = await api('GET', draftPath)
  assert.deepEqual(authored.configuration.taskTemplates[0].scheduleRules, [{
    source: { nodeId: 'prepare' }, sourceDate: 'finish', target: { taskItemId: 'proof' }, targetDate: 'start', offsetWorkdays: 0,
  }])
  const release = await api('POST', draftPath + ':publish', { draftRevision: authored.draftRevision })
  const input = { name: '模板排期项目 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: release.revision }
  const project = await createProject(api, input)
  const projectPath = `/projects/${project.id}`
  await api('PUT', `${projectPath}/members/${actors.memberA}`, { role: 'editor' })
  const root = await api('POST', `${projectPath}/records`, { typeId: 'delivery', title: '交付计划', roleAssignments: { lead: [actors.memberA] } })
  const taskID = root.taskTemplateApplication.taskIds[0]
  const planPath = `${projectPath}/records/${root.id}/plan`
  const getPlan = () => api('GET', planPath)
  const node = `node:${root.id}:prepare`
  const row = `record:${taskID}`
  const taskRow = (plan) => plan.rows.find(({ id }) => id === row)

  const initial = await getPlan()
  assert.deepEqual(initial.dateRules, [{ sourceRowId: node, sourceDate: 'finish', targetRowId: row, targetDate: 'start', offsetWorkdays: 0 }])
  assert.equal(taskRow(initial).baseDurationWorkdays, 2)
  assert.deepEqual(taskRow(initial).schedule, { estimateMinutes: 0 })

  const preview = await startSchedule(api, planPath, {
    direction: 'forward', change: { rowId: row, plannedDuration: { workdays: 3 } },
  })
  assert.equal(preview.item(row).plannedDurationChanged, true)
  assert.equal(preview.item(row).plannedDurationWorkdays, 3)
  const undo = await preview.apply()
  const saved = await getPlan()
  assert.equal(taskRow(saved).plannedDurationWorkdays, 3)
  assert.equal(taskRow(saved).baseDurationWorkdays, 2)
  assert.deepEqual(taskRow(saved).schedule, { estimateMinutes: 0 })
  await undo()
  assert.equal(taskRow(await getPlan()).plannedDurationWorkdays, undefined)
  console.log('template date rules: author, publish, generate defaults, save independent planned duration and undo')
}
