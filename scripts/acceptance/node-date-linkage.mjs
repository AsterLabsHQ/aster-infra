import assert from 'node:assert/strict'
import { startPilot } from './harness.mjs'

const pilot = await startPilot('node-date-linkage')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ api, page, actors, suffix }) {
  const space = await api('POST', '/spaces', { name: '自动排期联动 ' + suffix })
  const name = '版本交付流程 ' + suffix
  const template = await api('POST', '/templates', { spaceId: space.id, name, draftOnly: true })
  const draftPath = `/templates/${template.id}/draft`
  const blank = await api('GET', draftPath)
  const kind = (id, title, extras) => ({ id, key: id, name: title, roleIds: [], workflowIds: [], fieldBindings: [], ...extras })
  const node = (id, title) => ({ id, name: title, completion: 'any', roleIds: ['lead'] })
  const draft = await api('PUT', draftPath, { draftRevision: blank.draftRevision, name, definition: {
    ...blank.definition,
    types: [kind('delivery', '版本交付', { roleIds: ['lead'], workflowIds: ['flow'], defaultWorkflowId: 'flow' }),
      kind('task', '交付子任务', { isTask: true })],
    roles: [{ id: 'lead', key: 'lead', name: '交付负责人' }],
    workflows: [{ id: 'flow', key: 'flow', name: '版本交付流程', initialStatusId: 'todo', transitions: [], statuses: [
      { id: 'todo', name: '待处理', category: 'todo' }, { id: 'active', name: '进行中', category: 'in_progress' },
      { id: 'done', name: '已完成', category: 'done' },
    ], nodeFlow: { startNodeId: 'prepare', inProgressStatusId: 'active', completedStatusId: 'done',
      nodes: [node('prepare', '准备'), node('build', '开发'), node('review', '发布评审')],
      edges: [{ from: 'prepare', to: 'build' }, { from: 'build', to: 'review' }] } }],
  } })
  const release = await api('POST', `${draftPath}:publish`, { draftRevision: draft.draftRevision })
  const config = { name: '节点日期联动 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: release.revision }
  const projectPreview = await api('POST', '/projects:preview', config)
  const project = await api('POST', '/projects', { ...config, previewHash: projectPreview.previewHash })
  const projectPath = `/projects/${project.id}`
  await api('PUT', `${projectPath}/members/${actors.memberA}`, { role: 'editor' })
  const root = await api('POST', `${projectPath}/records`, { typeId: 'delivery', title: '研发交付计划',
    roleAssignments: { lead: [actors.memberA] } })
  const task = (title, ownerNodeId) => api('POST', `${projectPath}/records`, { typeId: 'task', ownerId: root.id, ownerNodeId, title })
  const first = await task('实现接口', 'build')
  const second = await task('联调验收', 'build')
  const next = await task('发布通告')
  const planPath = `${projectPath}/records/${root.id}/plan`
  const getPlan = () => api('GET', planPath)
  const nodeRow = (id) => `node:${root.id}:${id}`
  const taskRow = ({ id }) => `record:${id}`
  const nodeSettings = [{ nodeId: 'build', schedule: { estimateMinutes: 90 } },
    { nodeId: 'review', schedule: { startDate: '2026-12-14', dueDate: '2026-12-14' } }]
  const milestones = [{ id: 'release', title: '发布里程碑', date: '2026-12-14' }]
  await api('PUT', planPath, { recordRevision: root.revision, revision: 0, milestones, nodeSchedules: nodeSettings })
  const settings = await getPlan()
  const startsAfter = (sourceRowId, targetRowId, offsetWorkdays = 0) => ({
    sourceRowId, sourceDate: 'finish', targetRowId, targetDate: 'start', offsetWorkdays,
  })
  await api('PUT', `${planPath}/date-rules`, { recordRevision: settings.recordRevision, revision: settings.settings.revision, rules: [
    startsAfter(nodeRow('prepare'), nodeRow('build')),
    startsAfter(nodeRow('prepare'), taskRow(first)),
    startsAfter(nodeRow('prepare'), taskRow(second), 2),
    startsAfter(nodeRow('build'), taskRow(next)),
  ] })

  const before = await getPlan()
  const editor = await page('memberA')
  await editor.navigate()
  await editor.pick('当前项目', project.name)
  await editor.click('button.record-name', root.title)
  await editor.click('label', '计划表')
  await editor.click('button', '联动排期')
  const form = 'form[aria-label="联动排期"]'
  await editor.field('排期基准日期', '2026-12-07', form)
  await editor.field('工期（工作日） ' + first.title, '2', form)
  await editor.field('工期（工作日） ' + second.title, '2', form)
  await editor.waitFor(() => {
    const checkbox = document.querySelector('input[type="checkbox"][aria-label="锁定日期 发布评审"]')
    if (!checkbox || checkbox.disabled) return false
    if (!checkbox.checked) checkbox.click()
    return true
  })
  await editor.click(`${form} button`, '预览排期')
  await expectProposal(nodeRow('build'), '2026-12-08', '2026-12-11', '覆盖子任务日期')
  await expectProposal(taskRow(first), '2026-12-08', '2026-12-09')
  await expectProposal(taskRow(second), '2026-12-10', '2026-12-11')
  await expectProposal(taskRow(next), '2026-12-14', '2026-12-14')
  await expectProposal(nodeRow('review'), '2026-12-14', '2026-12-14', '', '已锁定')
  assert.deepEqual(await getPlan(), before)

  await editor.click(`${form} button`, '应用排期')
  await editor.hasText('已应用排期。')
  const committed = await getPlan()
  const storedSchedule = (plan, id) => plan.rows.find((row) => row.id === id).schedule
  assert.deepEqual(storedSchedule(committed, nodeRow('build')), { startDate: '2026-12-08', dueDate: '2026-12-11', estimateMinutes: 90 })
  assert.deepEqual(storedSchedule(committed, nodeRow('review')), nodeSettings[1].schedule)
  assert.deepEqual(storedSchedule(committed, taskRow(next)), { startDate: '2026-12-14', dueDate: '2026-12-14' })
  assert.deepEqual(committed.settings.milestones, milestones)
  await editor.click('button', '撤回排期')
  await editor.hasText('已撤回排期。')
  const restored = await getPlan()
  assert.deepEqual(restored.settings.nodeSchedules, before.settings.nodeSchedules)
  assert.deepEqual(restored.settings.milestones, before.settings.milestones)
  for (const item of [first, second, next]) assert.equal(storedSchedule(restored, taskRow(item)), undefined)
  editor.assertHealthy()
  console.log('node date linkage: configured task ranges, fixed review, downstream dates, apply and undo')

  async function expectProposal(id, start, finish, reason = '', rowText = '') {
    await editor.waitFor((id, start, finish, reason, rowText) => {
      const row = document.querySelector(`[data-plan-schedule-row="${CSS.escape(id)}"]`)
      const proposed = row?.lastElementChild?.innerText
      return Boolean(proposed?.includes(start) && proposed.includes(finish) && proposed.includes(reason) && row.innerText.includes(rowText))
    }, id, start, finish, reason, rowText)
  }
}
