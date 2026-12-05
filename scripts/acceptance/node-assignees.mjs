import assert from 'node:assert/strict'
import { startPilot } from './harness.mjs'

const pilot = await startPilot('node-assignees')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ api, page, actors, suffix }) {
  const space = await api('POST', '/spaces', { name: '节点负责人空间 ' + suffix })
  const name = '交付职责模板 ' + suffix
  const template = await api('POST', '/templates', { spaceId: space.id, name, draftOnly: true })
  const templatePath = '/templates/' + template.id
  const draftPath = templatePath + '/draft'
  const blank = await api('GET', draftPath)
  const nodes = [
    { id: 'triage', name: '分派交付', completion: 'all', roleIds: ['reviewer'] },
    { id: 'review', name: '范围评审', completion: 'any', roleIds: ['reviewer'] },
    { id: 'ship', name: '交付确认', completion: 'any', roleIds: ['reviewer', 'publisher'] },
  ]
  await api('PUT', draftPath, { draftRevision: blank.draftRevision, name, definition: {
    ...blank.definition,
    types: [{ id: 'delivery', key: 'delivery', name: '交付', fieldBindings: [], roleIds: ['reviewer', 'publisher'],
      workflowIds: ['delivery-flow'], defaultWorkflowId: 'delivery-flow' }],
    roles: [{ id: 'reviewer', key: 'reviewer', name: '评审角色' }, { id: 'publisher', key: 'publisher', name: '发布角色' }],
    workflows: [{ id: 'delivery-flow', key: 'delivery-flow', name: '交付流程', initialStatusId: 'todo', transitions: [], statuses: [
      { id: 'todo', name: '待处理', category: 'todo' }, { id: 'active', name: '进行中', category: 'in_progress' },
      { id: 'done', name: '已完成', category: 'done' },
    ], nodeFlow: { startNodeId: 'triage', inProgressStatusId: 'active', completedStatusId: 'done', nodes,
      edges: [{ from: 'triage', to: 'review' }, { from: 'review', to: 'ship' }] } }],
  } })
  const admin = await page('admin')
  await admin.navigate()
  await admin.click('aside button', '项目模板')
  await admin.pick('当前空间', space.name)
  await admin.buttonByName('编辑草稿 ' + name)
  await admin.click('[aria-label="模板配置"] [role="tab"]', '业务定义')
  await admin.click('[aria-label="模板业务定义"] [role="tab"]', '工作流管理')
  await admin.click('button.config-type', '交付流程')
  await admin.buttonByName('编辑节点 分派交付')
  await admin.pick('负责人分配方式', '直接指定项目成员')
  await admin.buttonByName('编辑节点 范围评审')
  await admin.pick('负责人分配方式', '从指定流程角色中选择')
  await admin.click('button', '保存草稿')
  await admin.hasText('已保存草稿修订')
  const authored = (await api('GET', draftPath)).definition.workflows[0].nodeFlow.nodes
  assert.equal(authored.find(({ id }) => id === 'triage').assigneeMode, 'direct')
  assert.deepEqual(authored.find(({ id }) => id === 'triage').roleIds, [])
  assert.equal(authored.find(({ id }) => id === 'review').assigneeMode, 'role_scope')
  await admin.click('button', '发布预检')
  await admin.hasText('发布预检通过')
  await admin.click('button', '发布模板')
  await admin.click('button', '确认发布')
  await admin.hasText('已发布「' + name + '」版本 1')

  const input = { name: '不同节点负责人 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: 1 }
  const preview = await api('POST', '/projects:preview', input)
  const project = await api('POST', '/projects', { ...input, previewHash: preview.previewHash })
  const projectPath = '/projects/' + project.id
  for (const role of ['memberA', 'memberB', 'viewer']) {
    await api('PUT', projectPath + '/members/' + actors[role], { role: role === 'viewer' ? 'viewer' : 'editor' })
  }
  const item = await api('POST', projectPath + '/records', { typeId: 'delivery', title: '交付节点分工',
    roleAssignments: { reviewer: [actors.memberA], publisher: [actors.memberB] } })
  const recordPath = projectPath + '/records/' + item.id
  const flowPath = recordPath + '/node-flow'
  const flow = role => api('GET', flowPath, undefined, { role })
  const node = (state, id) => state.nodes.find(({ nodeId }) => nodeId === id)
  const ownsWork = async role => (await api('GET', '/my-work', undefined, { role })).items.some(({ record }) => record.id === item.id)

  await openFlow(admin)
  await edit('分派交付', ['memberA', 'memberB'])
  assert.deepEqual(node(await flow('admin'), 'triage').assigneeIds, [actors.memberA, actors.memberB])
  const plan = await api('GET', recordPath + '/plan')
  assert.deepEqual(plan.rows.find(row => row.nodeId === 'triage').assigneeIds, [actors.memberA, actors.memberB])
  await edit('范围评审', ['memberA'])
  assert.deepEqual(node(await flow('admin'), 'review').assigneeIds, [actors.memberA])
  assert.ok(await ownsWork('memberA'))
  assert.ok(await ownsWork('memberB'))
  assert.equal(node(await flow('viewer'), 'triage').canEditAssignees, undefined)
  const a = await page('memberA')
  await openFlow(a)
  await a.buttonByName('确认节点 分派交付')
  await a.click('button', '提交确认')
  await a.waitFor(() => !document.querySelector('button[aria-label="关闭流程操作"]'))
  assert.deepEqual(node(await flow('admin'), 'triage').confirmedMemberIds, [actors.memberA])

  const before = await flow('admin')
  await api('PUT', flowPath + '/nodes/triage/assignees', { revision: before.revision, memberIds: [actors.memberB] })
  assert.deepEqual(node(await flow('admin'), 'triage').confirmedMemberIds, [])
  assert.equal(await ownsWork('memberA'), false)
  await bodyConfirm('memberB', 'triage')
  assert.ok(await ownsWork('memberA'))
  assert.equal(await ownsWork('memberB'), false)
  await bodyConfirm('memberA', 'review')
  assert.ok(await ownsWork('memberB'))
  assert.deepEqual((await api('GET', recordPath)).roleAssignments, { reviewer: [actors.memberA], publisher: [actors.memberB] })

  await openFlow(admin)
  const linkedFlow = await flow('admin')
  assert.deepEqual([...node(linkedFlow, 'ship').editableAssigneeRoleIds].sort(), ['publisher', 'reviewer'])
  assert.equal(node(await flow('memberA'), 'ship').canEditAssignees, undefined)
  const dialog = '.mantine-Modal-content[role="dialog"]'
  await admin.buttonByName('编辑节点负责人 交付确认')
  await admin.waitFor(scope => {
    const modal = document.querySelector(scope)
    return modal && ![...modal.querySelectorAll('input')].some(input => [...(input.labels ?? [])]
      .some(label => label.innerText.trim().startsWith('节点负责人')))
  }, dialog)
  await admin.pick('联动角色', '发布角色', false, dialog)
  const firstMember = await api('GET', '/me', undefined, { role: 'memberA' })
  const secondMember = await api('GET', '/me', undefined, { role: 'memberB' })
  await admin.waitFor((scope, currentName) => [...(document.querySelector(scope)?.querySelectorAll('input') ?? [])]
    .some(input => input.value === currentName && [...(input.labels ?? [])].some(label => label.innerText.trim().startsWith('节点负责人'))),
  dialog, secondMember.name)
  await admin.pick('节点负责人', firstMember.name, false, dialog)
  await admin.click(dialog + ' button', '保存负责人')
  await admin.waitFor(() => !document.querySelector('button[aria-label="关闭流程操作"]'))
  const linkedUpdated = await flow('admin')
  assert.equal(linkedUpdated.revision, linkedFlow.revision + 1)
  assert.deepEqual(node(linkedUpdated, 'ship').assigneeIds, [actors.memberA])
  assert.deepEqual((await api('GET', recordPath)).roleAssignments, { reviewer: [actors.memberA], publisher: [actors.memberA] })
  assert.deepEqual((await api('GET', recordPath + '/plan')).rows.find(row => row.nodeId === 'ship').assigneeIds, [actors.memberA])
  assert.ok(await ownsWork('memberA'))
  assert.equal(await ownsWork('memberB'), false)

  admin.assertHealthy()
  a.assertHealthy()
  console.log('node assignees: browser configuration, linked-role selection and updates, confirmations, vote revocation, plans, and active My Work')

  async function openFlow(browser) {
    await browser.navigate()
    await browser.pick('当前项目', project.name)
    await browser.click('button.record-name', item.title)
    await browser.click('label', '节点流程')
    await browser.hasText('节点处理记录')
  }
  async function edit(nodeName, roles) {
    await admin.buttonByName('编辑节点负责人 ' + nodeName)
    for (const role of roles) {
      const member = await api('GET', '/me', undefined, { role })
      await admin.pick('节点负责人', member.name, false, '.mantine-Modal-content[role="dialog"]')
    }
    await admin.click('.mantine-Modal-content[role="dialog"] button', '保存负责人')
    await admin.waitFor(() => !document.querySelector('button[aria-label="关闭流程操作"]'))
  }
  async function bodyConfirm(role, id) {
    const state = await flow(role)
    await api('POST', flowPath + '/nodes/' + id + ':act', {
      action: 'confirm', revision: state.revision, attempt: node(state, id).attempt,
    }, { role })
  }
}
