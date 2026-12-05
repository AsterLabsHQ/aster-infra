import assert from 'node:assert/strict'
import { startPilot } from './harness.mjs'

const pilot = await startPilot('node-dynamic-plan')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ api, page, actors, suffix }) {
  const space = await api('POST', '/spaces', { name: '动态估分空间 ' + suffix })
  const name = '动态分配交付模板 ' + suffix
  const template = await api('POST', '/templates', { spaceId: space.id, name, draftOnly: true })
  const draftPath = `/templates/${template.id}/draft`
  const blank = await api('GET', draftPath)
  const kind = (id, name, extras = {}) => ({ id, key: id, name, fieldBindings: [], roleIds: [], workflowIds: [], ...extras })
  await api('PUT', draftPath, { draftRevision: blank.draftRevision, name, definition: {
    ...blank.definition,
    types: [kind('delivery', '交付', { roleIds: ['owner'], workflowIds: ['delivery-flow'], defaultWorkflowId: 'delivery-flow' }),
      kind('task', '交付工序', { isTask: true }), kind('private-task', '受限工序', { isTask: true, visibility: 'participants' })],
    roles: [{ id: 'owner', key: 'owner', name: '节点负责人', multiple: true }],
    workflows: [{ id: 'delivery-flow', key: 'delivery-flow', name: '交付流程', initialStatusId: 'todo', transitions: [], statuses: [
      { id: 'todo', name: '待处理', category: 'todo' }, { id: 'active', name: '进行中', category: 'in_progress' },
      { id: 'done', name: '已完成', category: 'done' },
    ], nodeFlow: { startNodeId: 'review', inProgressStatusId: 'active', completedStatusId: 'done',
      nodes: [{ id: 'review', name: '交付评审', completion: 'all', roleIds: ['owner'] }], edges: [] } }],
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
  await admin.pick('默认排期方式', '动态计算')
  await admin.click('button', '保存草稿')
  await admin.hasText('已保存草稿修订')
  const draft = await api('GET', draftPath)
  assert.equal(draft.definition.workflows[0].nodeFlow.nodes[0].defaultScheduleMode, 'dynamic')
  const release = await api('POST', `${draftPath}:publish`, { draftRevision: draft.draftRevision })

  const input = { name: '动态估分交付 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: release.revision }
  const preview = await api('POST', '/projects:preview', input)
  const project = await api('POST', '/projects', { ...input, previewHash: preview.previewHash })
  const projectPath = `/projects/${project.id}`
  for (const role of ['memberA', 'memberB', 'viewer']) {
    await api('PUT', `${projectPath}/members/${actors[role]}`, { role: role === 'viewer' ? 'viewer' : 'editor' })
  }
  const parent = await api('POST', `${projectPath}/records`, { typeId: 'delivery', title: '节点动态分配',
    roleAssignments: { owner: [actors.memberA, actors.memberB, actors.admin] } })
  const parentPath = `${projectPath}/records/${parent.id}`
  const personalPath = `${parentPath}/nodes/review/personal-plan`
  const read = role => api('GET', personalPath, undefined, { role })
  await api('PUT', `${parentPath}/plan`, { recordRevision: parent.revision, revision: 0, milestones: [],
    nodeSchedules: [{ nodeId: 'review', schedule: { startDate: '2026-12-01', dueDate: '2026-12-07', estimateMinutes: 600 } }] })
  const createTask = (title, assignee, estimate, typeId = 'task', withinNode = true) => api('POST', `${projectPath}/records`, {
    typeId, title, ownerId: parent.id, ...(withinNode ? { ownerNodeId: 'review' } : {}), assigneeIds: [actors[assignee]],
    schedule: { startDate: '2026-12-03', dueDate: '2026-12-05', estimateMinutes: estimate },
  })
  await createTask('准备材料', 'memberA', 240)
  await createTask('执行记录', 'viewer', 90)
  await createTask('仅挂到工作项', 'memberB', 900, 'task', false)
  const first = await read('memberA')
  assert.equal(first.mode, 'dynamic')
  assert.equal(first.configuredMode, 'dynamic')
  assert.equal(first.dynamic.baselineEstimateMinutes, 600)
  assert.equal(first.dynamic.visibleTaskCount, 2)
  assert.equal(first.dynamic.taskEstimateMinutes, 330)
  assert.equal(first.ownSchedule.estimateMinutes, 240)
  assert.equal((await read('memberB')).ownSchedule.estimateMinutes, 135)
  assert.equal((await read('admin')).ownSchedule.estimateMinutes, 135)
  assert.equal((await read('viewer')).ownSchedule.estimateMinutes, 90)

  await createTask('内部核算', 'memberB', 800, 'private-task')
  assert.deepEqual(await read('memberA'), first)
  assert.equal((await read('admin')).dynamic.overAllocatedEstimateMinutes, 530)

  const owner = await page('memberA')
  const participant = await page('viewer')
  await openPlan(owner)
  await openPlan(participant)
  await expectOwn(owner, 240)
  await expectOwn(participant, 90)
  const dialog = '.mantine-Modal-content[role="dialog"]'
  assert.equal(await participant.evaluate(scope => [...document.querySelectorAll(`${scope} button`)]
    .some(button => button.innerText.trim() === '保存排期方式' || button.innerText.trim() === '保存我的排期'), dialog), false)
  await participant.click(`${dialog} button`, '查看计划表')
  await participant.waitFor(() => Boolean(document.querySelector('[aria-label="工作项计划表"]')))

  await owner.pick('排期方式', '按人汇总', false, dialog)
  await owner.click(`${dialog} button`, '保存排期方式')
  await owner.hasText('当前方式 · 按人汇总')
  const manual = await read('memberA')
  assert.equal(manual.dynamic, undefined)
  assert.equal(manual.ownSchedule, undefined)
  await owner.field('我的预计工时（分钟）', '45', dialog)
  await owner.click(`${dialog} button`, '保存我的排期')
  await owner.hasText('已保存我的排期。')
  await owner.pick('排期方式', '动态计算', false, dialog)
  await owner.click(`${dialog} button`, '保存排期方式')
  await expectOwn(owner, 240)
  await owner.pick('排期方式', '按人汇总', false, dialog)
  await owner.click(`${dialog} button`, '保存排期方式')
  await owner.hasText('当前方式 · 按人汇总')
  assert.equal((await read('memberA')).ownSchedule.estimateMinutes, 45)
  for (const browser of [admin, owner, participant]) browser.assertHealthy()
  console.log('node dynamic planning: published mode, restricted tasks, task-only participant, and retained personal schedule')

  async function openPlan(browser) {
    await browser.navigate()
    await browser.pick('当前项目', project.name)
    await browser.click('button.record-name', parent.title)
    await browser.click('label', '节点流程')
    await browser.buttonByName('节点排期 交付评审')
    await browser.hasText('动态排期汇总')
  }

  async function expectOwn(browser, minutes) {
    await browser.waitFor((minutes) => document.querySelector('[data-testid="node-dynamic-plan-own"]')?.innerText.includes(`${minutes} 分钟`), minutes)
  }
}
