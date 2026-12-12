import assert from 'node:assert/strict'
import { createProject, startPilot } from './harness.mjs'
import { planVersion, startSchedule } from './planning-helpers.mjs'

await run(await startPilot('milestone-joint-schedule'))

async function run({ api, actors, suffix }) {
  const calendarPath = '/tenant/work-calendar'
  const calendar = await api('GET', calendarPath)
  const rules = calendar.rules ?? []
  const exceptions = new Set(['2027-01-14', '2027-01-18'])
  const changedCalendar = await api('PUT', calendarPath, {
    revision: calendar.revision,
    workingWeekdays: calendar.workingWeekdays,
    rules: [...rules.filter(({ date }) => !exceptions.has(date)),
      ...[...exceptions].map((date) => ({ date, working: false }))],
  })
  try {
    await verifyPlan()
  } finally {
    await api('PUT', calendarPath, {
      revision: changedCalendar.revision, workingWeekdays: calendar.workingWeekdays, rules,
    })
  }

  async function verifyPlan() {
    const space = await api('POST', '/spaces', { name: '里程碑联合排期空间 ' + suffix })
    const name = '联合排期模板 ' + suffix
    const template = await api('POST', '/templates', { spaceId: space.id, name, draftOnly: true })
    const draftPath = `/templates/${template.id}/draft`
    const blank = await api('GET', draftPath)
    const type = (id, name, extra) => ({ id, key: id, name, workflowIds: [], fieldBindings: [], roleIds: [], ...extra })
    const node = (id, name, extra) => ({ id, name, completion: 'any', roleIds: ['lead'], ...extra })
    const draft = await api('PUT', draftPath, { draftRevision: blank.draftRevision, name, definition: {
      ...blank.definition,
      types: [type('delivery', '版本交付', { roleIds: ['lead'], workflowIds: ['flow'], defaultWorkflowId: 'flow' }),
        type('task', '交付任务', { isTask: true })],
      roles: [{ id: 'lead', key: 'lead', name: '交付负责人' }],
      workflows: [{ id: 'flow', key: 'flow', name: '版本交付流程', initialStatusId: 'todo', transitions: [], statuses: [
        { id: 'todo', name: '待处理', category: 'todo' }, { id: 'active', name: '进行中', category: 'in_progress' },
        { id: 'done', name: '已完成', category: 'done' },
      ], nodeFlow: { startNodeId: 'prepare', inProgressStatusId: 'active', completedStatusId: 'done',
        nodes: [node('prepare', '准备发布包', { baseDurationWorkdays: 2 }), node('review', '发布评审', { milestone: true }),
          node('announce', '发布公告')],
        edges: [{ from: 'prepare', to: 'review' }, { from: 'review', to: 'announce' }] } }],
    } })
    const release = await api('POST', draftPath + ':publish', { draftRevision: draft.draftRevision })
    const input = { name: '发布联合排期 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: release.revision }
    const project = await createProject(api, input)
    const projectPath = `/projects/${project.id}`
    await api('PUT', `${projectPath}/members/${actors.memberA}`, { role: 'editor' })
    const root = await api('POST', `${projectPath}/records`, { typeId: 'delivery', title: '版本联合排期',
      roleAssignments: { lead: [actors.memberA] } })
    const bound = await api('POST', `${projectPath}/records`, { typeId: 'task', ownerId: root.id, ownerNodeId: 'review',
      title: '归档评审材料', schedule: { startDate: '2027-01-05', dueDate: '2027-01-06', estimateMinutes: 45 } })
    const independent = await api('POST', `${projectPath}/records`, { typeId: 'task', ownerId: root.id,
      title: '独立培训任务', schedule: { startDate: '2027-01-27', dueDate: '2027-01-27' } })
    const anchorDate = '2027-01-15'
    const planPath = `${projectPath}/records/${root.id}/plan`
    const nodeRow = (id) => `node:${root.id}:${id}`
    const taskRow = (id) => `record:${id}`
    const plan = () => api('GET', planPath)
    const savedNodes = [{ nodeId: 'review', schedule: { dueDate: anchorDate } }]
    const markers = [{ id: 'notice', title: '团队同步日', date: '2027-01-26' }]
    await api('PUT', planPath, { ...await planVersion(api, planPath), milestones: markers, nodeSchedules: savedNodes })
    const before = await plan()

    const preview = await startSchedule(api, planPath, { milestoneNodeId: 'review' })
    assert.equal(preview.item(nodeRow('prepare')).milestonePhase, 'before')
    assert.equal(preview.item(taskRow(bound.id)).milestonePhase, 'before')
    assert.equal(preview.item(nodeRow('review')).milestonePhase, 'anchor')
    assert.equal(preview.item(nodeRow('review')).fixed, true)
    assert.equal(preview.item(nodeRow('announce')).milestonePhase, 'after')
    assert.ok(!preview.items.some(item => item.rowId === taskRow(independent.id)))
    assert.deepEqual(await plan(), before)

    const undo = await preview.apply()
    const after = await plan()
    const rowOf = (snapshot, id) => snapshot.rows.find((row) => row.id === id)
    assert.deepEqual(rowOf(after, nodeRow('review')).schedule, savedNodes[0].schedule)
    assert.deepEqual(rowOf(after, nodeRow('prepare')).schedule, { startDate: '2027-01-12', dueDate: '2027-01-13' })
    assert.deepEqual(rowOf(after, nodeRow('announce')).schedule, { startDate: '2027-01-19', dueDate: '2027-01-19' })
    assert.deepEqual(rowOf(after, taskRow(bound.id)).schedule, { startDate: '2027-01-13', dueDate: '2027-01-15', estimateMinutes: 45 })
    const original = rowOf(before, taskRow(independent.id))
    assert.match(original.scheduleRevision, /^[a-f0-9]{64}$/)
    const checkIndependentTask = snapshot => {
      const current = rowOf(snapshot, taskRow(independent.id))
      assert.match(current.scheduleRevision, /^[a-f0-9]{64}$/)
      assert.notEqual(current.scheduleRevision, original.scheduleRevision)
      assert.deepEqual(current, { ...original, scheduleRevision: current.scheduleRevision })
      return current.scheduleRevision
    }
    const appliedRevision = checkIndependentTask(after)
    assert.deepEqual(after.settings.milestones, markers)

    await undo()
    const restored = await plan()
    assert.deepEqual(restored.settings.nodeSchedules, before.settings.nodeSchedules)
    assert.deepEqual(restored.settings.milestones, before.settings.milestones)
    assert.deepEqual(rowOf(restored, taskRow(bound.id)).schedule, rowOf(before, taskRow(bound.id)).schedule)
    assert.notEqual(checkIndependentTask(restored), appliedRevision)
    console.log('milestone joint schedule: workday exceptions, owned task, both segments, isolated activity, apply and undo')
  }
}
