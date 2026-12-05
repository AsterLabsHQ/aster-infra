import assert from 'node:assert/strict'
import { startPilot } from './harness.mjs'

const pilot = await startPilot('work-calendar')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ suffix, api, page, actors }) {
  const calendarPath = '/tenant/work-calendar'
  const baseline = await api('GET', calendarPath)
  assert.equal(baseline.revision, 0)
  assert.equal(baseline.canEdit, true)
  assert.deepEqual(baseline.workingWeekdays, [1, 2, 3, 4, 5])
  assert.equal((await api('GET', calendarPath, undefined, { role: 'memberA' })).canEdit, false)
  const draftCalendar = {
    revision: baseline.revision, workingWeekdays: baseline.workingWeekdays,
    rules: [
      { date: '2026-12-05', working: true, repeatEveryDays: 14 },
      { date: '2026-12-05', working: false },
      { date: '2026-12-07', working: false },
    ],
  }
  await api('PUT', calendarPath, draftCalendar, { role: 'memberA', status: 403 })
  const period = { startDate: '2026-12-04', endDate: '2026-12-08' }
  await api('POST', calendarPath + ':preview', { ...period, calendar: draftCalendar }, { role: 'memberA', status: 403 })
  const candidate = await api('POST', calendarPath + ':preview', { ...period, calendar: draftCalendar })
  assert.equal(candidate.revision, 0)
  assert.deepEqual(candidate.days.map(({ working }) => working), [true, true, false, false, true])
  assert.equal((await api('GET', calendarPath)).revision, 0)
  const published = await api('PUT', calendarPath, draftCalendar)
  assert.equal(published.revision, 1)
  const staleCalendar = await api('PUT', calendarPath, draftCalendar, { status: 409 })
  assert.equal(staleCalendar.code, 'stale_work_calendar_revision')
  const dates = await api('POST', calendarPath + ':preview', period, { role: 'memberA' })
  assert.equal(dates.revision, 1)
  assert.deepEqual(dates.days, candidate.days)

  const admin = await page()
  await admin.navigate()
  await admin.click('aside button', '企业工作日历')
  await admin.field('预览开始日期', period.startDate)
  await admin.field('预览结束日期', period.endDate)
  await admin.click('button', '预览日历')
  await admin.waitFor(() => [...document.querySelectorAll('[aria-label="工作日历预览"] tbody tr')].some((row) =>
    row.innerText.includes('2026-12-05') && row.innerText.includes('工作日')))

  const space = await api('POST', '/spaces', { name: '计划空间 ' + suffix })
  const templateName = '发布项目模板 ' + suffix
  const template = await api('POST', '/templates', {
    spaceId: space.id, name: templateName, draftOnly: true,
  })
  const draftPath = '/templates/' + template.id + '/draft'
  const blank = await api('GET', draftPath)
  const type = (id, name, extra = {}) => ({
    id, key: id, name, workflowIds: [], fieldBindings: [], roleIds: [], ...extra,
  })
  const entries = [
    { id: 'release', title: '发布确认', typeId: 'task', dependsOn: ['build', 'qa'] },
    { id: 'build', title: '研发实现', typeId: 'task', durationWorkdays: 2, dependsOn: ['design'] },
    { id: 'qa', title: '质量检查', typeId: 'task', durationWorkdays: 1, dependsOn: ['design'] },
    { id: 'design', title: '方案设计', typeId: 'task', durationWorkdays: 2, estimateMinutes: 360 },
  ]
  const draft = await api('PUT', draftPath, {
    draftRevision: blank.draftRevision, name: templateName,
    definition: { ...blank.definition, types: [type('delivery', '发布'), type('task', '发布任务', { isTask: true })] },
    taskTemplates: [{ id: 'release-pack', name: '发布工序', parentTypeId: 'delivery', items: entries }],
  })
  const release = await api('POST', draftPath + ':publish', { draftRevision: draft.draftRevision })
  const setup = { name: '工作日排期 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: release.revision }
  const projectPreview = await api('POST', '/projects:preview', setup)
  assert.equal(projectPreview.canCreate, true)
  const project = await api('POST', '/projects', { ...setup, previewHash: projectPreview.previewHash })
  const projectPath = '/projects/' + project.id
  await api('PUT', projectPath + '/members/' + actors.memberA, { role: 'editor' })
  await api('PUT', projectPath + '/members/' + actors.viewer, { role: 'viewer' })
  const config = await api('GET', projectPath + '/configuration')
  assert.equal(config.taskTemplates[0].items.find(({ id }) => id === 'design').durationWorkdays, 2)
  const createParent = (title, taskTemplate) => api('POST', projectPath + '/records', { typeId: 'delivery', title, taskTemplate }, { role: 'memberA' })
  const forward = await createParent('排期从开始日推算')
  const backward = await createParent('排期从交付日反推')
  const templateAction = (parent, action) => projectPath + '/records/' + parent.id + '/task-templates/release-pack:' + action
  const start = { anchorDate: '2026-12-04', scheduleDirection: 'forward' }
  const finish = { anchorDate: '2026-12-10', scheduleDirection: 'backward' }
  await api('POST', templateAction(forward, 'preview-schedule'), start, { role: 'viewer', status: 403 })
  const plan = await api('POST', templateAction(forward, 'preview-schedule'), start, { role: 'memberA' })
  assert.equal(plan.calendarRevision, 1)
  assert.deepEqual(plan.items.map(({ itemId, schedule }) => [itemId, schedule.startDate, schedule.dueDate]), [
    ['release', '2026-12-10', '2026-12-10'], ['build', '2026-12-08', '2026-12-09'],
    ['qa', '2026-12-08', '2026-12-08'], ['design', '2026-12-04', '2026-12-05'],
  ])
  assert.equal(plan.items.find(({ itemId }) => itemId === 'design').schedule.estimateMinutes, 360)
  const planBack = await api('POST', templateAction(backward, 'preview-schedule'), finish, { role: 'memberA' })
  assert.deepEqual(planBack.items.map(({ itemId, schedule }) => [itemId, schedule.startDate, schedule.dueDate]), [
    ['release', '2026-12-10', '2026-12-10'], ['build', '2026-12-08', '2026-12-09'],
    ['qa', '2026-12-09', '2026-12-09'], ['design', '2026-12-04', '2026-12-05'],
  ])

  const editor = await page('memberA')
  await editor.navigate()
  await editor.pick('当前项目', project.name)
  await editor.click('button.record-name', forward.title)
  await editor.click('button', '套用任务模板')
  const dialog = '.mantine-Modal-content[role="dialog"]'
  await editor.pick('排期方式', '按计划开始日正排', false, dialog)
  await editor.field('计划开始日期', start.anchorDate, dialog)
  await editor.click(dialog + ' button', '预览排期')
  await editor.waitFor(() => [...document.querySelectorAll('[aria-label="任务排期预览"] tbody tr')].some((row) =>
    row.innerText.includes('方案设计') && row.innerText.includes('2026-12-05')))
  await editor.click(dialog + ' button', '套用模板')
  await editor.hasText('已关联 4 项模板子任务')
  const applied = await api('POST', templateAction(forward, 'apply'), {
    ...start, expectedCalendarRevision: plan.calendarRevision, expectedConfigRevision: plan.configRevision,
  }, { role: 'memberA' })
  assert.equal(applied.calendarRevision, 1)
  assert.deepEqual(applied.items.map(({ title, schedule }) => [title, schedule]), plan.items.map(({ title, schedule }) => [title, schedule]))
  const byTitle = Object.fromEntries(applied.items.map((item) => [item.title, item]))
  assert.deepEqual(byTitle['发布确认'].predecessorIds.toSorted(), [byTitle['研发实现'].id, byTitle['质量检查'].id].toSorted())

  for (let index = 0; index < 3; index++) await admin.buttonByName('移除日历规则 1')
  await admin.click('button', '保存工作日历')
  await admin.hasText('企业工作日历已保存。')
  const nextCalendar = await api('GET', calendarPath)
  assert.equal(nextCalendar.revision, 2)
  assert.deepEqual(nextCalendar.rules, [])
  const invalidated = await api('POST', templateAction(backward, 'apply'), { ...finish, expectedCalendarRevision: 1 }, { role: 'memberA', status: 409 })
  assert.equal(invalidated.code, 'stale_work_calendar_revision')
  const retry = await api('POST', templateAction(forward, 'apply'), { ...start, expectedCalendarRevision: 2 }, { role: 'memberA' })
  assert.equal(retry.calendarRevision, 1)
  assert.deepEqual(retry.items.map(({ id, schedule }) => [id, schedule]), applied.items.map(({ id, schedule }) => [id, schedule]))
  const created = await createParent('建项时生成排期任务', { id: 'release-pack', ...start, expectedCalendarRevision: 2 })
  const childIDs = created.taskTemplateApplication?.taskIds
  assert.equal(childIDs?.length, 4)
  const children = await Promise.all(childIDs.map((id) => api('GET', projectPath + '/records/' + id, undefined, { role: 'memberA' })))
  const design = children.find(({ title }) => title === '方案设计')
  assert.equal(design.schedule.dueDate, '2026-12-07')
  await verifyTemplatePredecessorScheduleLinks({
    api, admin, editor, space, templateName, draftPath, release, project, projectPath, config,
    createParent, templateAction, start, finish, nextCalendar, forward, applied,
  })
  admin.assertHealthy()
  editor.assertHealthy()
  console.log('work calendar: verified ordered holidays, template date linkage in both directions, guarded adoption and replay')
}

async function verifyTemplatePredecessorScheduleLinks({
  api, admin, editor, space, templateName, draftPath, release, project, projectPath, config,
  createParent, templateAction, start, finish, nextCalendar, forward, applied,
}) {
  const member = { role: 'memberA' }
  const futureParent = await createParent('分离流转与排期')
  const preview = (parent, input) => api('POST', templateAction(parent, 'preview-schedule'), input, member)
  const oldPreview = await preview(futureParent, start)
  const previewDates = (plan) => plan.items.map(({ itemId, schedule }) => [itemId, schedule.startDate, schedule.dueDate])
  assert.equal(oldPreview.items.find(({ itemId }) => itemId === 'release').schedule.startDate, '2026-12-10')
  const recordPath = (id) => projectPath + '/records/' + id
  const readPlan = (record) => api('GET', recordPath(record.id) + '/plan', undefined, member)
  const flags = async (record) => new Map((await readPlan(record)).rows.find(({ title }) => title === '发布确认')
    .taskDependencies.map(({ predecessorId, scheduleLinked }) => [predecessorId, scheduleLinked]))
  const oldFlags = await flags(forward)
  assert.deepEqual([...oldFlags.values()], [true, true])

  await admin.navigate()
  await admin.click('aside button', '项目模板')
  await admin.pick('当前空间', space.name)
  await admin.buttonByName('编辑草稿 ' + templateName)
  await admin.click('[aria-label="模板配置"] [role="tab"]', '项目配置')
  await admin.click('[aria-label="模板项目配置"] [role="tab"]', '任务模板', true)
  const target = '[aria-label="任务模板 发布工序"] [aria-label="子任务 发布确认"]'
  const checkbox = (name) => target + ' input[type="checkbox"][aria-label="联动排期 ' + name + '"]'
  await admin.waitFor((selector) => document.querySelector(selector)?.checked === true, checkbox('质量检查'))
  await admin.waitFor((selector) => {
    const input = document.querySelector(selector)
    if (!input?.checked || input.disabled) return false
    input.click()
    return true
  }, checkbox('研发实现'))
  await admin.waitFor((selector) => document.querySelector(selector)?.checked === false, checkbox('研发实现'))
  await admin.click('button', '保存草稿')
  await admin.hasText('已保存草稿修订')
  const saved = await api('GET', draftPath)
  const itemFrom = (templates) => templates.find(({ id }) => id === 'release-pack').items.find(({ id }) => id === 'release')
  const savedItem = itemFrom(saved.configuration.taskTemplates)
  assert.deepEqual(savedItem.dependsOn, ['build', 'qa'])
  assert.deepEqual(savedItem.scheduleExcludedPredecessorIds, ['build'])
  const latest = await api('POST', draftPath + ':publish', { draftRevision: saved.draftRevision })
  assert.equal(latest.revision, release.revision + 1)

  const published = await api('PUT', projectPath + '/configuration', {
    revision: config.revision, taskTemplates: latest.configuration.taskTemplates,
  })
  assert.deepEqual(itemFrom(published.taskTemplates).scheduleExcludedPredecessorIds, ['build'])
  const stale = await api('POST', templateAction(futureParent, 'apply'), {
    ...start, expectedConfigRevision: oldPreview.configRevision, expectedCalendarRevision: oldPreview.calendarRevision,
  }, { ...member, status: 409 })
  assert.equal(stale.code, 'stale_config_revision')
  assert.equal((await readPlan(futureParent)).rows.length, 1)

  const newPreview = await preview(futureParent, start)
  assert.deepEqual(previewDates(newPreview), [
    ['release', '2026-12-09', '2026-12-09'], ['build', '2026-12-08', '2026-12-09'],
    ['qa', '2026-12-08', '2026-12-08'], ['design', '2026-12-04', '2026-12-07'],
  ])
  assert.deepEqual(previewDates(await preview(futureParent, finish)), [
    ['release', '2026-12-10', '2026-12-10'], ['build', '2026-12-09', '2026-12-10'],
    ['qa', '2026-12-09', '2026-12-09'], ['design', '2026-12-07', '2026-12-08'],
  ])
  await editor.navigate()
  await editor.pick('当前项目', project.name)
  await editor.click('button.record-name', futureParent.title)
  await editor.click('button', '套用任务模板')
  const dialog = '.mantine-Modal-content[role="dialog"]'
  await editor.hasText('仅约束流转')
  await editor.pick('排期方式', '按计划开始日正排', false, dialog)
  await editor.field('计划开始日期', start.anchorDate, dialog)
  await editor.click(dialog + ' button', '预览排期')
  await editor.waitFor(() => [...document.querySelectorAll('[aria-label="任务排期预览"] tbody tr')].some((row) =>
    row.innerText.includes('发布确认') && row.innerText.includes('2026-12-09')))
  await editor.click(dialog + ' button', '套用模板')
  await editor.hasText('已关联 4 项模板子任务')
  const result = await api('POST', templateAction(futureParent, 'apply'), {
    ...start, expectedConfigRevision: newPreview.configRevision, expectedCalendarRevision: nextCalendar.revision,
  }, member)
  assert.deepEqual(result.items.map(({ title, schedule }) => [title, schedule]), newPreview.items.map(({ title, schedule }) => [title, schedule]))
  const tasks = Object.fromEntries(result.items.map((task) => [task.title, task]))
  const targetTask = tasks['发布确认']
  const expected = new Map([[tasks['研发实现'].id, false], [tasks['质量检查'].id, true]])
  assert.deepEqual(await flags(futureParent), expected)

  const move = (task, status, code = 200) => api('PATCH', recordPath(task.id), { revision: task.revision, status }, { ...member, status: code })
  for (const title of ['方案设计', '质量检查']) {
    await move(await move(tasks[title], 'in_progress'), 'done')
  }
  assert.equal((await move(targetTask, 'in_progress', 409)).code, 'task_predecessors_incomplete')
  await move(await move(tasks['研发实现'], 'in_progress'), 'done')
  assert.equal((await move(targetTask, 'in_progress')).status, 'in_progress')

  const replayed = await api('POST', templateAction(forward, 'apply'), {
    ...start, expectedConfigRevision: newPreview.configRevision, expectedCalendarRevision: nextCalendar.revision,
  }, member)
  assert.deepEqual(replayed.items.map(({ id, schedule }) => [id, schedule]), applied.items.map(({ id, schedule }) => [id, schedule]))
  assert.deepEqual(await flags(forward), oldFlags)
  const auto = await createParent('按新版直接生成', { id: 'release-pack', ...start, expectedCalendarRevision: nextCalendar.revision })
  const autoPlan = await readPlan(auto)
  const generatedRelease = autoPlan.rows.find(({ title }) => title === '发布确认')
  const generatedBuild = autoPlan.rows.find(({ title }) => title === '研发实现')
  assert.equal(auto.taskTemplateApplication.taskIds.length, 4)
  assert.equal(generatedRelease.schedule.startDate, '2026-12-09')
  assert.equal(generatedRelease.taskDependencies.find(({ predecessorId }) => predecessorId === generatedBuild.recordId).scheduleLinked, false)
}
