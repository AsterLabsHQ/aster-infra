import assert from 'node:assert/strict'
import { createProject, startPilot } from './harness.mjs'
import { planVersion, startSchedule } from './planning-helpers.mjs'

await run(await startPilot('node-date-change-linkage'))

async function run({ api, actors, suffix }) {
  const calendarPath = '/tenant/work-calendar'
  const calendar = await api('GET', calendarPath)
  const rules = calendar.rules ?? []
  const holiday = '2027-01-18'
  const changedCalendar = await api('PUT', calendarPath, {
    revision: calendar.revision, workingWeekdays: calendar.workingWeekdays,
    rules: [...rules.filter(({ date }) => date !== holiday), { date: holiday, working: false }],
  })
  try {
    await verifyPlan()
  } finally {
    await api('PUT', calendarPath, {
      revision: changedCalendar.revision, workingWeekdays: calendar.workingWeekdays, rules,
    })
  }

  async function verifyPlan() {
    const space = await api('POST', '/spaces', { name: '单项改期联动 ' + suffix })
    const name = '单项改期交付模板 ' + suffix
    const template = await api('POST', '/templates', { spaceId: space.id, name, draftOnly: true })
    const draftPath = `/templates/${template.id}/draft`
    const blank = await api('GET', draftPath)
    const type = (id, title, extra) => ({ id, key: id, name: title, roleIds: [], workflowIds: [], fieldBindings: [], ...extra })
    const node = (id, title) => ({ id, name: title, completion: 'any', roleIds: ['lead'] })
    const draft = await api('PUT', draftPath, { draftRevision: blank.draftRevision, name, definition: {
      ...blank.definition,
      types: [type('delivery', '交付', { roleIds: ['lead'], workflowIds: ['flow'], defaultWorkflowId: 'flow' }),
        type('task', '交付任务', { isTask: true })],
      roles: [{ id: 'lead', key: 'lead', name: '交付负责人' }],
      workflows: [{ id: 'flow', key: 'flow', name: '版本交付流程', initialStatusId: 'todo', transitions: [], statuses: [
        { id: 'todo', name: '待处理', category: 'todo' }, { id: 'active', name: '进行中', category: 'in_progress' },
        { id: 'done', name: '已完成', category: 'done' },
      ], nodeFlow: { startNodeId: 'prepare', inProgressStatusId: 'active', completedStatusId: 'done',
        nodes: [node('prepare', '准备节点'), node('build', '开发节点')], edges: [{ from: 'prepare', to: 'build' }] } }],
    } })
    const release = await api('POST', draftPath + ':publish', { draftRevision: draft.draftRevision })
    const config = { name: '单项改期空间 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: release.revision }
    const project = await createProject(api, config)
    const projectPath = `/projects/${project.id}`
    await api('PUT', `${projectPath}/members/${actors.memberA}`, { role: 'editor' })
    const root = await api('POST', `${projectPath}/records`, { typeId: 'delivery', title: '联动交付计划',
      roleAssignments: { lead: [actors.memberA] } })
    const planPath = `${projectPath}/records/${root.id}/plan`
    const getPlan = () => api('GET', planPath)
    const nodeRow = (id) => `node:${root.id}:${id}`
    const taskRow = ({ id }) => `record:${id}`
    const range = (startDate, dueDate = startDate) => ({ startDate, dueDate })
    const task = (title, schedule, ownerNodeId) => api('POST', `${projectPath}/records`, {
      typeId: 'task', ownerId: root.id, ownerNodeId, title, schedule,
    })
    const child = await task('实现接口', { ...range('2027-01-11', '2027-01-12'), estimateMinutes: 45 }, 'build')
    const sibling = await task('核对版本', range('2027-01-11', '2027-01-12'), 'build')
    const downstream = await task('发布通告', range('2027-01-13'))
    const unrelated = await task('维护手册', range('2027-01-12'))
    await api('PUT', planPath, { ...await planVersion(api, planPath), milestones: [], nodeSchedules: [
      { nodeId: 'prepare', schedule: range('2027-01-08') },
      { nodeId: 'build', schedule: { ...range('2027-01-11', '2027-01-12'), estimateMinutes: 90 } },
    ] })
    const settings = await getPlan()
    const startsAfter = (sourceRowId, targetRowId) => ({
      sourceRowId, sourceDate: 'finish', targetRowId, targetDate: 'start', offsetWorkdays: 0,
    })
    await api('PUT', `${planPath}/date-rules`, { recordRevision: settings.recordRevision, revision: settings.settings.revision, rules: [
      startsAfter(nodeRow('prepare'), taskRow(child)), startsAfter(nodeRow('prepare'), taskRow(sibling)),
      startsAfter(nodeRow('build'), taskRow(downstream)),
    ] })

    const before = await getPlan()
    const row = (plan, rowId) => plan.rows.find(({ id }) => id === rowId)
    const expectedScheduleRevision = row(before, taskRow(child)).scheduleRevision
    assert.match(expectedScheduleRevision, /^[a-f0-9]{64}$/)
    const options = keepRowIds => ({ direction: 'forward', change: {
      rowId: taskRow(child), expectedScheduleRevision, keepRowIds,
      schedule: { ...range('2027-01-13', '2027-01-15'), estimateMinutes: 0 },
    } })
    const initial = await startSchedule(api, planPath, options([]))
    assert.equal(initial.item(taskRow(child)).reason, 'requested')
    assert.equal(initial.item(nodeRow('build')).reason, 'node_task_containment')
    assert.deepEqual(initial.item(taskRow(downstream)).schedule, range('2027-01-19'))
    assert.ok(!initial.items.some(row => row.rowId === taskRow(unrelated)))
    assert.deepEqual(await getPlan(), before)
    const conflict = await api('POST', planPath + '/schedule:preview', options([nodeRow('build')]), {
      status: 409,
    })
    assert.equal(conflict.code, 'record_plan_schedule_change_keep_conflict')
    assert.deepEqual(await getPlan(), before)
    const preview = await startSchedule(api, planPath, options([taskRow(sibling)]))
    assert.equal(preview.item(taskRow(sibling)).fixed, true)
    const undo = await preview.apply()
    const committed = await getPlan()
    assert.deepEqual(row(committed, taskRow(child)).schedule, { ...range('2027-01-13', '2027-01-15'), estimateMinutes: 0 })
    assert.deepEqual(row(committed, nodeRow('build')).schedule, { ...range('2027-01-11', '2027-01-15'), estimateMinutes: 90 })
    assert.deepEqual(row(committed, taskRow(downstream)).schedule, range('2027-01-19'))
    for (const id of [taskRow(sibling), taskRow(unrelated), nodeRow('prepare')]) {
      const previous = row(before, id)
      const current = row(committed, id)
      assert.match(previous.scheduleRevision, /^[a-f0-9]{64}$/)
      assert.match(current.scheduleRevision, /^[a-f0-9]{64}$/)
      assert.notEqual(current.scheduleRevision, previous.scheduleRevision)
      assert.deepEqual(current, { ...previous, scheduleRevision: current.scheduleRevision })
    }

    await undo()
    const restored = await getPlan()
    assert.deepEqual(restored.settings.nodeSchedules, before.settings.nodeSchedules)
    for (const activity of [child, sibling, downstream, unrelated]) {
      assert.deepEqual(row(restored, taskRow(activity)).schedule, row(before, taskRow(activity)).schedule)
    }
    console.log('single date change linkage: exact dates and zero estimate, node coverage, sibling preservation, holiday shift, keep conflict, apply and undo')
  }
}
