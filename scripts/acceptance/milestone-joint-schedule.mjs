import assert from 'node:assert/strict'
import { startPilot } from './harness.mjs'

const pilot = await startPilot('milestone-joint-schedule')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ api, page, actors, suffix }) {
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
    const projectPreview = await api('POST', '/projects:preview', input)
    const project = await api('POST', '/projects', { ...input, previewHash: projectPreview.previewHash })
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
    await api('PUT', planPath, { recordRevision: root.revision, revision: 0, milestones: markers, nodeSchedules: savedNodes })
    const before = await plan()

    const editor = await page('memberA')
    await editor.navigate()
    await editor.pick('当前项目', project.name)
    await editor.click('button.record-name', root.title)
    await editor.click('label', '计划表')
    await editor.buttonByName('按里程碑排期 发布评审')
    const form = 'form[aria-label="按里程碑排期"]'
    await editor.hasText('固定截止日期 ' + anchorDate)
    await editor.click(`${form} button`, '预览排期')
    await expectProposal(nodeRow('prepare'), '前序 · 倒排', '2027-01-12 至 2027-01-13')
    await expectProposal(taskRow(bound.id), '前序 · 倒排', '2027-01-13 至 2027-01-15')
    await expectProposal(nodeRow('review'), '里程碑 · 固定', anchorDate + ' 截止')
    await expectProposal(nodeRow('announce'), '后序 · 正排', '2027-01-19')
    assert.equal(await editor.evaluate((id) => !!document.querySelector(
      `[aria-label="里程碑排期预览"] [data-plan-schedule-row="${CSS.escape(id)}"]`), taskRow(independent.id)), false)
    assert.deepEqual(await plan(), before)

    await editor.click(`${form} button`, '应用排期')
    await editor.hasText('已应用排期。')
    const after = await plan()
    const rowOf = (snapshot, id) => snapshot.rows.find((row) => row.id === id)
    assert.deepEqual(rowOf(after, nodeRow('review')).schedule, savedNodes[0].schedule)
    assert.deepEqual(rowOf(after, nodeRow('prepare')).schedule, { startDate: '2027-01-12', dueDate: '2027-01-13' })
    assert.deepEqual(rowOf(after, nodeRow('announce')).schedule, { startDate: '2027-01-19', dueDate: '2027-01-19' })
    assert.deepEqual(rowOf(after, taskRow(bound.id)).schedule, { startDate: '2027-01-13', dueDate: '2027-01-15', estimateMinutes: 45 })
    assert.deepEqual(rowOf(after, taskRow(independent.id)), rowOf(before, taskRow(independent.id)))
    assert.deepEqual(after.settings.milestones, markers)

    await editor.click('button', '撤回排期')
    await editor.hasText('已撤回排期。')
    const restored = await plan()
    assert.deepEqual(restored.settings.nodeSchedules, before.settings.nodeSchedules)
    assert.deepEqual(restored.settings.milestones, before.settings.milestones)
    assert.deepEqual(rowOf(restored, taskRow(bound.id)).schedule, rowOf(before, taskRow(bound.id)).schedule)
    assert.deepEqual(rowOf(restored, taskRow(independent.id)), rowOf(before, taskRow(independent.id)))
    editor.assertHealthy()
    console.log('milestone joint schedule: workday exceptions, owned task, both segments, isolated activity, apply and undo')

    async function expectProposal(id, label, date) {
      await editor.waitFor((id, label, date) => {
        const row = document.querySelector(`[aria-label="里程碑排期预览"] [data-plan-schedule-row="${CSS.escape(id)}"]`)
        return row?.innerText.includes(label) && row.lastElementChild?.textContent.trim() === date
      }, id, label, date)
    }
  }
}
