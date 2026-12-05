import assert from 'node:assert/strict'
import { startPilot } from './harness.mjs'

const pilot = await startPilot('node-tasks')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ api, page, actors, suffix }) {
  const space = await api('POST', '/spaces', { name: '节点任务测试 ' + suffix })
  const group = await api('POST', '/tenant/permission-groups', { name: '内部工序 ' + suffix, memberIds: [actors.admin] })
  const name = '交付工序模板 ' + suffix
  const template = await api('POST', '/templates', { spaceId: space.id, name, draftOnly: true })
  const draftPath = `/templates/${template.id}/draft`
  const blank = await api('GET', draftPath)
  const type = (id, label, additional = {}) => ({ id, key: id, name: label, roleIds: [], workflowIds: [], fieldBindings: [], ...additional })
  await api('PUT', draftPath, { draftRevision: blank.draftRevision, name, definition: {
    ...blank.definition,
    types: [type('delivery', '交付', { roleIds: ['reviewer'], workflowIds: ['flow'], defaultWorkflowId: 'flow' }),
      type('task', '交付任务', { isTask: true }), type('private-task', '内部任务', { isTask: true, readGroupIds: [group.id] })],
    roles: [{ id: 'reviewer', key: 'reviewer', name: '交付确认人' }],
    workflows: [{ id: 'flow', key: 'flow', name: '交付流程', initialStatusId: 'todo', transitions: [], statuses: [
      { id: 'todo', name: '待处理', category: 'todo' }, { id: 'active', name: '进行中', category: 'in_progress' },
      { id: 'done', name: '已完成', category: 'done' },
    ], nodeFlow: { startNodeId: 'review', inProgressStatusId: 'active', completedStatusId: 'done',
      nodes: [{ id: 'review', name: '交付评审', completion: 'any', roleIds: ['reviewer'] },
        { id: 'verify', name: '交付验证', completion: 'any', roleIds: ['reviewer'], restricted: true }],
      edges: [{ from: 'review', to: 'verify' }] } }],
  }, taskTemplates: [
    { id: 'review-pack', name: '评审任务包', parentTypeId: 'delivery', parentWorkflowId: 'flow',
      items: [{ id: 'prepare', title: '模板生成的评审工序', typeId: 'task' },
        { id: 'ordinary', title: '模板生成的普通工序', typeId: 'task' }] },
    { id: 'private-pack', name: '受限节点任务包', parentTypeId: 'delivery', parentWorkflowId: 'flow',
      items: [{ id: 'check', title: '归属受限节点的模板任务', typeId: 'task', ownerNodeId: 'verify' }] },
  ] })
  const admin = await page('admin')
  await admin.navigate()
  await admin.click('aside button', '项目模板')
  await admin.pick('当前空间', space.name)
  await admin.buttonByName('编辑草稿 ' + name)
  await admin.click('[aria-label="模板配置"] [role="tab"]', '项目配置')
  await admin.click('[aria-label="模板项目配置"] [role="tab"]', '任务模板', true)
  await admin.pick('归属节点', '交付评审', false, '[aria-label="子任务 模板生成的评审工序"]')
  await admin.click('button', '保存草稿')
  await admin.hasText('已保存草稿修订')
  const draft = await api('GET', draftPath)
  assert.equal(draft.configuration.taskTemplates.find(({ id }) => id === 'review-pack').items[0].ownerNodeId, 'review')
  const release = await api('POST', `${draftPath}:publish`, { draftRevision: draft.draftRevision })
  const input = { name: '节点任务交付 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: release.revision }
  const preview = await api('POST', '/projects:preview', input)
  const project = await api('POST', '/projects', { ...input, previewHash: preview.previewHash })
  const projectPath = `/projects/${project.id}`
  for (const role of ['memberA', 'memberB', 'viewer']) {
    await api('PUT', `${projectPath}/members/${actors[role]}`, { role: role === 'viewer' ? 'viewer' : 'editor' })
  }
  const parent = await api('POST', `${projectPath}/records`, { typeId: 'delivery', title: '验收节点任务归属',
    roleAssignments: { reviewer: [actors.memberA] } })
  const parentPath = `${projectPath}/records/${parent.id}`
  const tasks = (node, role = 'admin') => api('GET', `${parentPath}/nodes/${node}/tasks`, undefined, { role })
  const createTask = (body) => api('POST', `${projectPath}/records`, { ownerId: parent.id, typeId: 'task', ...body })
  const schedulePreview = await api('POST', `${parentPath}/task-templates/review-pack:preview-schedule`, {
    anchorDate: '2026-12-03', scheduleDirection: 'forward',
  })
  assert.equal(schedulePreview.items.find(({ itemId }) => itemId === 'prepare').ownerNodeId, 'review')
  const applied = await api('POST', `${parentPath}/task-templates/review-pack:apply`, {})
  const preset = applied.items.find(task => task.title === '模板生成的评审工序')
  const ordinary = applied.items.find(task => task.title === '模板生成的普通工序')
  const participant = await createTask({ title: '参与人负责的任务', ownerNodeId: 'review', assigneeIds: [actors.memberB] })
  const beforeHidden = await tasks('review', 'memberB')
  const hidden = await createTask({ title: '不可见的内部任务', typeId: 'private-task', ownerNodeId: 'review',
    schedule: { estimateMinutes: 120 } })
  assert.deepEqual(await tasks('review', 'memberB'), beforeHidden)
  assert.deepEqual(new Set((await tasks('review')).items.map(({ id }) => id)), new Set([preset.id, participant.id, hidden.id]))
  assert.ok(!(await tasks('review')).items.some(task => task.id === ordinary.id))
  const participantFlow = await api('GET', `${parentPath}/node-flow`, undefined, { role: 'memberB' })
  const review = participantFlow.nodes.find(node => node.nodeId === 'review')
  assert.equal(review.canConfirm, undefined)
  assert.deepEqual(review.assigneeIds, [actors.memberA])
  const privateApplyPath = `${parentPath}/task-templates/private-pack:apply`
  const beforeApply = await api('POST', privateApplyPath, {}, { role: 'memberB', status: 404 })
  await api('POST', privateApplyPath, {})
  const replay = await api('POST', privateApplyPath, {}, { role: 'memberB', status: 404 })
  const changedReplay = await api('POST', privateApplyPath, { assigneeIds: [actors.memberB] }, { role: 'memberB', status: 404 })
  assert.equal(replay.code, beforeApply.code)
  assert.equal(changedReplay.code, beforeApply.code)

  const member = await page('memberB')
  await openNodeTasks(member)
  await member.hasText(participant.title)
  await member.hasText(preset.title)
  assert.equal(await member.evaluate(() => document.body.innerText.includes('不可见的内部任务')), false)
  assert.equal(await member.evaluate(() => Boolean(document.querySelector('button[aria-label="节点任务 交付验证"]'))), false)

  await openNodeTasks(admin)
  const modal = '.mantine-Modal-content[role="dialog"]'
  await admin.click(`${modal} button`, '新建节点任务')
  await admin.hasText('新建子任务')
  const authoredTitle = '通过节点入口新增的任务'
  await admin.field('名称', authoredTitle, modal)
  await admin.click(`${modal} button`, '创建')
  await admin.hasText('节点任务已创建。')
  await admin.buttonByName('更改归属 ' + authoredTitle, modal)
  await admin.pick('移动到', '交付验证', false, modal)
  await admin.click(`${modal} button`, '保存归属')
  await admin.hasText('任务已移动。')
  assert.ok((await tasks('verify')).items.some(task => task.title === authoredTitle))

  const record = await api('GET', parentPath)
  const setPath = `${parentPath}/tasks/${participant.id}/node`
  const move = { recordRevision: record.revision, taskRevision: participant.revision, nodeId: 'verify' }
  await api('PUT', setPath, move, { role: 'viewer', status: 403 })
  const moved = await api('PUT', setPath, move)
  assert.equal(moved.nodeId, 'verify')
  assert.ok(!(await tasks('review')).items.some(task => task.id === participant.id))
  assert.ok((await tasks('verify')).items.some(task => task.id === participant.id))
  await api('PUT', setPath, { ...move, nodeId: null }, { status: 409 })
  const detached = await api('PUT', setPath, { ...move, taskRevision: moved.revision, nodeId: null })
  assert.equal(detached.nodeId, undefined)
  assert.ok(!(await tasks('verify')).items.some(task => task.id === participant.id))
  const ordinaryAgain = await api('GET', `${projectPath}/records/${participant.id}`)
  assert.equal(ordinaryAgain.ownerId, parent.id)
  member.assertHealthy()
  admin.assertHealthy()
  console.log('node tasks: reusable template binding, individual task creation, visibility, confirmation separation, move and detach')

  async function openNodeTasks(browser) {
    await browser.navigate()
    await browser.pick('当前项目', project.name)
    await browser.click('button.record-name', parent.title)
    await browser.click('label', '节点流程')
    await browser.buttonByName('节点任务 交付评审')
  }
}
