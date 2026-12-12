import assert from 'node:assert/strict'
import { createProject, startPilot } from './harness.mjs'

await run(await startPilot('node-tasks'))

async function run({ api, actors, suffix }) {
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
      items: [{ id: 'prepare', ownerNodeId: 'review', title: '模板生成的评审工序', typeId: 'task' },
        { id: 'ordinary', title: '模板生成的普通工序', typeId: 'task' }] },
    { id: 'private-pack', name: '受限节点任务包', parentTypeId: 'delivery', parentWorkflowId: 'flow',
      items: [{ id: 'check', title: '归属受限节点的模板任务', typeId: 'task', ownerNodeId: 'verify' }] },
  ] })
  const draft = await api('GET', draftPath)
  assert.equal(draft.configuration.taskTemplates.find(({ id }) => id === 'review-pack').items[0].ownerNodeId, 'review')
  const release = await api('POST', `${draftPath}:publish`, { draftRevision: draft.draftRevision })
  const input = { name: '节点任务交付 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: release.revision }
  const project = await createProject(api, input)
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
  assert.equal(review.canSubmit, undefined)
  assert.deepEqual(review.assigneeIds, [actors.memberA])
  const privateApplyPath = `${parentPath}/task-templates/private-pack:apply`
  const beforeApply = await api('POST', privateApplyPath, {}, { role: 'memberB', status: 404 })
  await api('POST', privateApplyPath, {})
  const replay = await api('POST', privateApplyPath, {}, { role: 'memberB', status: 404 })
  const changedReplay = await api('POST', privateApplyPath, { assigneeIds: [actors.memberB] }, { role: 'memberB', status: 404 })
  assert.equal(replay.code, beforeApply.code)
  assert.equal(changedReplay.code, beforeApply.code)

  const visible = await tasks('review', 'memberB')
  assert.deepEqual(new Set(visible.items.map(task => task.id)), new Set([participant.id, preset.id]))
  const authored = await createTask({ title: '新增节点任务', ownerNodeId: 'review' })
  const ownerPath = id => parentPath + '/tasks/' + id + '/node'
  const binding = await api('GET', ownerPath(authored.id))
  assert.equal(binding.nodeId, 'review')
  await api('PUT', ownerPath(authored.id), { bindingRevision: binding.bindingRevision, nodeId: 'verify' })
  const movedTask = (await tasks('verify')).items.find(task => task.id === authored.id)
  assert.equal(movedTask?.title, authored.title)

  const setPath = ownerPath(participant.id)
  const move = { bindingRevision: (await api('GET', setPath)).bindingRevision, nodeId: 'verify' }
  await api('PUT', setPath, move, { role: 'viewer', status: 403 })
  const moved = await api('PUT', setPath, move)
  assert.equal(moved.nodeId, 'verify')
  assert.ok(!(await tasks('review')).items.some(task => task.id === participant.id))
  assert.ok((await tasks('verify')).items.some(task => task.id === participant.id))
  const stale = await api('PUT', setPath, { ...move, nodeId: null }, { status: 409 })
  assert.equal(stale.code, 'stale_task_node_binding_revision')
  const detached = await api('PUT', setPath, { bindingRevision: moved.bindingRevision, nodeId: null })
  assert.equal(detached.nodeId, undefined)
  assert.ok(!(await tasks('verify')).items.some(task => task.id === participant.id))
  const ordinaryAgain = await api('GET', `${projectPath}/records/${participant.id}`)
  assert.equal(ordinaryAgain.ownerId, parent.id)
  console.log('node tasks: reusable template binding, individual task creation, visibility, confirmation separation, move and detach')
}
