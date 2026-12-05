import assert from 'node:assert/strict'
import { startPilot } from './harness.mjs'

const pilot = await startPilot('node-personal-plan')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ api, page, actors, suffix }) {
  const space = await api('POST', '/spaces', { name: '多人排期空间 ' + suffix })
  const name = '交付排期模板 ' + suffix
  const template = await api('POST', '/templates', {
    spaceId: space.id, name, draftOnly: true,
  })
  const draftPath = `/templates/${template.id}/draft`
  const blank = await api('GET', draftPath)
  await api('PUT', draftPath, { draftRevision: blank.draftRevision, name, definition: {
    ...blank.definition,
    types: [{ id: 'delivery', key: 'delivery', name: '交付', fieldBindings: [], roleIds: ['reviewer'],
      workflowIds: ['delivery-flow'], defaultWorkflowId: 'delivery-flow' }],
    roles: [{ id: 'reviewer', key: 'reviewer', name: '交付负责人', multiple: true }],
    workflows: [{ id: 'delivery-flow', key: 'delivery-flow', name: '交付流程', initialStatusId: 'todo', transitions: [], statuses: [
      { id: 'todo', name: '待处理', category: 'todo' }, { id: 'active', name: '进行中', category: 'in_progress' },
      { id: 'done', name: '已完成', category: 'done' },
    ], nodeFlow: { startNodeId: 'review', inProgressStatusId: 'active', completedStatusId: 'done',
      nodes: [{ id: 'review', name: '交付评审', completion: 'all', roleIds: ['reviewer'] }], edges: [] } }],
  } })
  const admin = await page('admin')
  await admin.navigate()
  await admin.click('aside button', '项目模板')
  await admin.pick('当前空间', space.name)
  await admin.buttonByName('编辑草稿 ' + name)
  await admin.click('[aria-label="模板配置"] [role="tab"]', '业务定义')
  await admin.click('[aria-label="模板业务定义"] [role="tab"]', '工作流管理')
  await admin.click('button.config-type', '交付流程')
  await admin.buttonByName('编辑节点 交付评审')
  await admin.pick('默认排期方式', '按人汇总')
  await admin.click('button', '保存草稿')
  await admin.hasText('已保存草稿修订')
  const authored = await api('GET', draftPath)
  assert.equal(authored.definition.workflows[0].nodeFlow.nodes[0].defaultScheduleMode, 'per_person')
  await admin.click('button', '发布预检')
  await admin.hasText('发布预检通过')
  await admin.click('button', '发布模板')
  await admin.click('button', '确认发布')
  await admin.hasText('已发布「' + name + '」版本 1')

  const input = { name: '交付排期 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: 1 }
  const preview = await api('POST', '/projects:preview', input)
  const project = await api('POST', '/projects', { ...input, previewHash: preview.previewHash })
  const projectPath = `/projects/${project.id}`
  for (const role of ['memberA', 'memberB', 'viewer']) {
    await api('PUT', `${projectPath}/members/${actors[role]}`, { role: role === 'viewer' ? 'viewer' : 'editor' })
  }
  const item = await api('POST', `${projectPath}/records`, { typeId: 'delivery', title: '多人排期交付',
    roleAssignments: { reviewer: [actors.memberA, actors.memberB] } })
  const itemPath = `${projectPath}/records/${item.id}`
  const personalPath = `${itemPath}/nodes/review/personal-plan`
  const personal = role => api('GET', personalPath, undefined, { role })
  const a = await page('memberA')
  const b = await page('memberB')
  const viewer = await page('viewer')
  const dialog = '.mantine-Modal-content[role="dialog"]'
  await openPlan(a)
  await openPlan(b)
  const first = await personal('memberA')
  assert.equal(first.mode, 'per_person')
  assert.equal(first.configuredMode, 'per_person')
  assert.equal(first.revision, 0)
  assert.equal(first.canEditOwn, true)
  await save(a, '2026-12-03', '2026-12-04', '90')
  await a.hasText('已保存我的排期。')
  const afterA = await personal('memberA')
  assert.deepEqual(afterA.ownSchedule, { startDate: '2026-12-03', dueDate: '2026-12-04', estimateMinutes: 90 })
  assert.deepEqual(afterA.summary, afterA.ownSchedule)
  assert.equal(afterA.contributorCount, 1)

  await save(b, '2026-12-02', '2026-12-08', '150')
  await b.click(`${dialog} button`, '刷新排期')
  await b.waitFor(scope => [...(document.querySelector(scope)?.querySelectorAll('button') ?? [])]
    .some(button => button.innerText.trim() === '保存我的排期' && !button.disabled), dialog)
  await save(b, '2026-12-02', '2026-12-08', '150')
  await b.hasText('已保存我的排期。')
  const afterB = await personal('memberB')
  assert.deepEqual(afterB.ownSchedule, { startDate: '2026-12-02', dueDate: '2026-12-08', estimateMinutes: 150 })
  assert.deepEqual(afterB.summary, { startDate: '2026-12-02', dueDate: '2026-12-08', estimateMinutes: 240 })
  assert.equal(afterB.contributorCount, 2)
  await b.hasText('汇总排期')

  await openPlan(viewer)
  const readOnly = await personal('viewer')
  assert.deepEqual(readOnly.summary, afterB.summary)
  assert.equal(readOnly.ownSchedule, undefined)
  assert.equal(readOnly.canEditOwn, false)
  assert.equal(readOnly.canChangeMode, false)
  assert.equal(await viewer.evaluate(scope => [...(document.querySelector(scope)?.querySelectorAll('button') ?? [])]
    .some(button => button.innerText.trim() === '保存我的排期'), dialog), false)

  await b.click(`${dialog} button`, '清除我的排期')
  await b.hasText('已清除我的排期。')
  const afterClear = await personal('memberB')
  assert.equal(afterClear.ownSchedule, undefined)
  assert.deepEqual(afterClear.summary, afterA.summary)

  await b.pick('排期方式', '节点总排期', false, dialog)
  await b.click(`${dialog} button`, '保存排期方式')
  await b.hasText('当前方式 · 节点总排期')
  assert.equal((await personal('memberA')).ownSchedule, undefined)
  await b.pick('排期方式', '按人汇总', false, dialog)
  await b.click(`${dialog} button`, '保存排期方式')
  await b.hasText('当前方式 · 按人汇总')
  assert.deepEqual((await personal('memberA')).ownSchedule, afterA.ownSchedule)
  for (const browser of [admin, a, b, viewer]) browser.assertHealthy()
  console.log('node personal planning: published template default, two editors, stale refresh, read-only summary, clear and mode preservation')

  async function openPlan(browser) {
    await browser.navigate()
    await browser.pick('当前项目', project.name)
    await browser.click('button.record-name', item.title)
    await browser.click('label', '节点流程')
    await browser.buttonByName('节点排期 交付评审')
    await browser.hasText('汇总排期')
  }

  async function save(browser, start, due, estimate) {
    await browser.field('我的计划开始日', start, dialog)
    await browser.field('我的计划截止日', due, dialog)
    await browser.field('我的预计工时（分钟）', estimate, dialog)
    await browser.click(`${dialog} button`, '保存我的排期')
  }
}
