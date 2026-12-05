import assert from 'node:assert/strict'
import { startPilot } from './harness.mjs'

const pilot = await startPilot('node-date-change-linkage')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ api, page, actors, suffix }) {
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
    const projectPreview = await api('POST', '/projects:preview', config)
    const project = await api('POST', '/projects', { ...config, previewHash: projectPreview.previewHash })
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
    await api('PUT', planPath, { recordRevision: root.revision, revision: 0, milestones: [], nodeSchedules: [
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
    const editor = await page('memberA')
    await editor.navigate()
    await editor.pick('当前项目', project.name)
    await editor.click('button.record-name', root.title)
    await editor.click('label', '计划表')
    await editor.click('[aria-label="计划任务表"] button.record-name', child.title)
    await editor.click('label', '详情')
    await editor.field('开始日期', '2027-01-13')
    await editor.field('截止日期', '2027-01-15')
    await editor.field('预估工时（分钟）', '0')
    await editor.click('button', '预览联动变更')
    const form = 'form[aria-label="预览联动变更"]'
    await editor.hasText('表单预估工时 0 分钟')
    await editor.click(form + ' button', '预览排期')
    await expectProposal(taskRow(child), '2027-01-13 至 2027-01-15', '本次调整')
    await expectProposal(nodeRow('build'), '2027-01-11 至 2027-01-15', '覆盖子任务日期 · ' + child.title)
    await expectProposal(taskRow(downstream), '2027-01-19', '受 开发节点 影响')
    assert.equal(await editor.evaluate((rowId) => Boolean(document.querySelector(`[data-plan-schedule-row="${CSS.escape(rowId)}"]`)),
      taskRow(unrelated)), false)
    assert.deepEqual(await getPlan(), before)

    await toggleKept('开发节点')
    await editor.hasText('请更新预览后再应用。')
    await editor.click(form + ' button', '更新预览')
    await editor.hasText('保留的日期与本次联动的依赖约束冲突')
    assert.deepEqual(await getPlan(), before)
    await toggleKept('开发节点')
    await toggleKept(sibling.title)
    await editor.click(form + ' button', '更新预览')
    await editor.waitFor((id) => document.querySelector(`[data-plan-schedule-row="${CSS.escape(id)}"]`)?.innerText
      .includes('已保留原日期'), taskRow(sibling))
    await editor.click(form + ' button', '应用排期')
    await editor.hasText('已应用排期。')
    const committed = await getPlan()
    const row = (plan, rowId) => plan.rows.find(({ id }) => id === rowId)
    assert.deepEqual(row(committed, taskRow(child)).schedule, { ...range('2027-01-13', '2027-01-15'), estimateMinutes: 0 })
    assert.deepEqual(row(committed, nodeRow('build')).schedule, { ...range('2027-01-11', '2027-01-15'), estimateMinutes: 90 })
    assert.deepEqual(row(committed, taskRow(downstream)).schedule, range('2027-01-19'))
    for (const id of [taskRow(sibling), taskRow(unrelated), nodeRow('prepare')]) {
      assert.deepEqual(row(committed, id), row(before, id))
    }

    await editor.click('button', '撤回排期')
    await editor.hasText('已撤回排期。')
    const restored = await getPlan()
    assert.deepEqual(restored.settings.nodeSchedules, before.settings.nodeSchedules)
    for (const activity of [child, sibling, downstream, unrelated]) {
      assert.deepEqual(row(restored, taskRow(activity)).schedule, row(before, taskRow(activity)).schedule)
    }
    editor.assertHealthy()
    console.log('single date change linkage: exact dates and zero estimate, node coverage, sibling preservation, holiday shift, keep conflict, apply and undo')

    async function expectProposal(id, dates, reason) {
      await editor.waitFor((id, dates, reason) => {
        const row = document.querySelector(`[data-plan-schedule-row="${CSS.escape(id)}"]`)
        return row?.cells[3]?.innerText.trim() === dates && row.cells[4]?.innerText.trim() === reason
      }, id, dates, reason)
    }

    async function toggleKept(title) {
      await editor.waitFor((selector, label) => {
        const checkbox = document.querySelector(`${selector} input[aria-label="${label}"]`)
        if (!checkbox || checkbox.disabled) return false
        checkbox.click()
        return true
      }, form, '保留原日期 ' + title)
    }
  }
}
