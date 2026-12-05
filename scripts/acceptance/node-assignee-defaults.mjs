import assert from 'node:assert/strict'
import { startPilot } from './harness.mjs'

const pilot = await startPilot('node-assignee-defaults')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ api, page, actors, suffix }) {
  const space = await api('POST', '/spaces', { name: '默认负责人空间 ' + suffix })
  const name = '默认负责人模板 ' + suffix
  const template = await api('POST', '/templates', { spaceId: space.id, name, draftOnly: true })
  const templatePath = '/templates/' + template.id
  const draftPath = templatePath + '/draft'
  const blank = await api('GET', draftPath)
  const typeId = 'delivery'
  const nodes = [
    { id: 'intake', name: '交付预检', completion: 'any', roleIds: [], assigneeMode: 'direct' },
    { id: 'review', name: '交付评审', completion: 'all', roleIds: ['reviewer'], assigneeMode: 'role_scope' },
  ]
  await api('PUT', draftPath, { draftRevision: blank.draftRevision, name, definition: {
    ...blank.definition,
    fields: [{ id: 'urgent', key: 'urgent', name: '紧急交付', kind: 'boolean' }],
    types: [{ id: typeId, key: typeId, name: '交付', fieldBindings: [{ fieldId: 'urgent' }], roleIds: ['reviewer'],
      workflowIds: ['delivery-flow'], defaultWorkflowId: 'delivery-flow' }],
    roles: [{ id: 'reviewer', key: 'reviewer', name: '评审角色', multiple: true }],
    workflows: [{ id: 'delivery-flow', key: 'delivery-flow', name: '交付流程', initialStatusId: 'todo', transitions: [], statuses: [
      { id: 'todo', name: '待处理', category: 'todo' }, { id: 'active', name: '进行中', category: 'in_progress' },
      { id: 'done', name: '已完成', category: 'done' },
    ], nodeFlow: { startNodeId: 'intake', inProgressStatusId: 'active', completedStatusId: 'done', nodes,
      edges: [{ from: 'intake', to: 'review' }] } }],
  } })

  const admin = await page('admin')
  await admin.navigate()
  await admin.click('aside button', '项目模板')
  await admin.pick('当前空间', space.name)
  await admin.buttonByName('编辑草稿 ' + name)
  await admin.click('[aria-label="模板配置"] [role="tab"]', '业务定义')
  await admin.click('[aria-label="模板业务定义"] [role="tab"]', '工作流管理')
  await admin.click('button.config-type', '交付流程')
  await admin.buttonByName('编辑节点 交付预检')
  await admin.pick('节点默认负责人', '按条件分配')
  await admin.pick('条件匹配方式', '取并集')
  const firstGroup = '[role="group"][aria-label="条件组 1"]'
  await admin.field('人员映射键', 'urgent-owners', firstGroup)
  await admin.click(firstGroup + ' button', '添加字段条件')
  await admin.pick('条件字段 1', '紧急交付', false, firstGroup)
  await admin.pick('匹配值 1', '是', false, firstGroup)
  await admin.click('label', '配置未命中时的默认负责人')
  await admin.field('默认人员映射键', 'routine-owners')
  await admin.buttonByName('编辑节点 交付评审')
  await admin.pick('节点默认负责人', '统一默认负责人')
  await admin.pick('默认来源角色', '评审角色')
  await admin.click('button', '保存草稿')
  await admin.hasText('已保存草稿修订')

  const draft = await api('GET', draftPath)
  const authored = draft.definition.workflows[0].nodeFlow.nodes
  assert.equal(authored[0].assigneeDefaults.mode, 'union')
  assert.deepEqual(authored[0].assigneeDefaults.rules[0].conditions, [{ fieldId: 'urgent', equals: true }])
  assert.deepEqual(authored[1].assigneeDefaults.fallback, { roleIds: ['reviewer'] })
  const nodeOf = (flow, id) => flow.nodes.find(({ nodeId }) => nodeId === id)
  const simulationInput = {
    draftRevision: draft.draftRevision, typeId, values: { urgent: true }, roleAssignments: { reviewer: ['sample-reviewer'] },
    nodeAssigneeBindings: { 'urgent-owners': ['sample-urgent'], 'routine-owners': ['sample-routine'] },
    steps: [{ action: 'confirm', actorId: 'sample-urgent', nodeId: 'intake' }],
  }
  const simulate = input => api('POST', templatePath + '/draft:simulate', input)
  const simulation = await simulate(simulationInput)
  assert.equal(simulation.steps[0].accepted, true)
  assert.deepEqual(nodeOf(simulation.nodeFlow, 'review').assigneeIds, ['sample-reviewer'])
  const clearedSample = await simulate({ ...simulationInput, nodeAssignees: { intake: [] } })
  assert.equal(clearedSample.steps[0].issue.code, 'node_assignee_required')

  await admin.click('button', '发布预检')
  await admin.hasText('发布预检通过')
  await admin.click('button', '发布模板')
  await admin.click('button', '确认发布')
  await admin.hasText('已发布「' + name + '」版本 1')
  const project = await createProject('默认分配验收 ' + suffix)
  const path = '/projects/' + project.id
  const bindingsPath = path + '/role-default-bindings'
  assert.deepEqual((await api('GET', bindingsPath)).keys, ['routine-owners', 'urgent-owners'])
  const formPath = path + '/record-types/' + typeId + '/create-form'
  assert.equal((await api('GET', formPath)).roleDefaultsRevision, 0)
  const [memberA, memberB] = await Promise.all(['memberA', 'memberB'].map(role => api('GET', '/me', undefined, { role })))
  await admin.navigate()
  await admin.pick('当前项目', project.name)
  await admin.click('aside button', '项目设置')
  await admin.click('button.config-type', '角色默认人员')
  await admin.pick('映射 urgent-owners', memberA.name)
  await admin.pick('映射 routine-owners', memberB.name)
  await admin.click('button', '保存人员映射')
  await admin.hasText('已保存角色默认人员。')
  assert.deepEqual((await api('GET', bindingsPath)).bindings, [
    { key: 'routine-owners', memberIds: [actors.memberB] }, { key: 'urgent-owners', memberIds: [actors.memberA] },
  ])
  const create = (projectPath, title, urgent, extra = {}, status) => api('POST', projectPath + '/records', {
    typeId, title, values: { urgent }, roleAssignments: { reviewer: [actors.memberA, actors.memberB] }, ...extra,
  }, { status })
  const stale = await create(path, '旧映射未提交', true, { expectedRoleDefaultsRevision: 0 }, 409)
  assert.equal(stale.code, 'stale_role_defaults_revision')
  const form = await api('GET', formPath)
  const urgent = await create(path, '紧急交付使用条件默认', true, { expectedRoleDefaultsRevision: form.roleDefaultsRevision })
  const routine = await create(path, '常规交付走兜底', false)
  const flow = (projectPath, id) => api('GET', projectPath + '/records/' + id + '/node-flow')
  const urgentFlow = await flow(path, urgent.id)
  assert.equal(urgentFlow.revision, 1)
  assert.deepEqual(nodeOf(urgentFlow, 'intake').assigneeIds, [actors.memberA])
  assert.deepEqual(nodeOf(urgentFlow, 'review').assigneeIds, [actors.memberA, actors.memberB])
  assert.deepEqual(nodeOf(await flow(path, routine.id), 'intake').assigneeIds, [actors.memberB])
  const second = await createProject('模板独立项目 ' + suffix)
  const secondPath = '/projects/' + second.id
  const unbound = await create(secondPath, '尚未设置项目映射', true)
  assert.deepEqual(nodeOf(await flow(secondPath, unbound.id), 'intake').assigneeIds ?? [], [])
  await api('PUT', secondPath + '/role-default-bindings', { expectedRevision: 0,
    bindings: [{ key: 'urgent-owners', memberIds: [actors.memberB] }] })
  const rebound = await create(secondPath, '相同模板独立映射', true)
  assert.deepEqual(nodeOf(await flow(secondPath, rebound.id), 'intake').assigneeIds, [actors.memberB])

  await admin.navigate()
  await admin.pick('当前项目', project.name)
  await admin.click('button.record-name', urgent.title)
  await admin.click('label', '节点流程')
  await admin.hasText(memberA.name)
  await admin.buttonByName('编辑节点负责人 交付预检')
  const memberPill = await admin.waitFor(personName => [...document.querySelectorAll('[role="dialog"]')].some((dialog) =>
    dialog.textContent.includes('编辑节点负责人 · 交付预检') && dialog.textContent.includes(personName)), memberA.name)
  assert.equal(memberPill, true)
  await admin.buttonByName('关闭流程操作')
  await admin.buttonByName('关闭工作项详情')

  const needsMatch = await create(path, '字段变更后按条件补齐 ' + suffix, false, { roleAssignments: {} })
  const needsFallback = await create(path, '字段变更后按兜底补齐 ' + suffix, true, { roleAssignments: {} })
  const changeRosterByField = async (item, nextValue, option, role, member) => {
    const recordPath = path + '/records/' + item.id
    const cleared = await api('PUT', recordPath + '/node-flow/nodes/intake/assignees', { revision: item.revision, memberIds: [] })
    assert.deepEqual(nodeOf(cleared, 'intake').assigneeIds ?? [], [])
    assert.equal((await api('GET', '/my-work', undefined, { role })).items.some(({ record }) => record.id === item.id), false)
    // Reload the workbench to read the latest work item and edit the actual detail form.
    await admin.navigate()
    await admin.pick('当前项目', project.name)
    await admin.click('button.record-name', item.title)
    await admin.pick('紧急交付', option)
    await admin.click('button', '保存变更')
    await admin.waitFor(() => Boolean(document.querySelector('[aria-label="工作项详情内容"] input[value="nodes"]:enabled')))
    await admin.click('label', '节点流程')
    await admin.buttonByName('编辑节点负责人 交付预检')
    await admin.waitFor(personName => [...document.querySelectorAll('[role="dialog"]')].some(dialog =>
      dialog.textContent.includes('编辑节点负责人 · 交付预检') && dialog.textContent.includes(personName)), member.name)
    await admin.buttonByName('关闭流程操作')
    const saved = await api('GET', recordPath)
    assert.equal(saved.revision, cleared.revision + 1)
    assert.equal(saved.values.urgent, nextValue)
    assert.deepEqual(nodeOf(await flow(path, item.id), 'intake').assigneeIds, [actors[role]])
    await admin.click('label', '计划表')
    await admin.waitFor((nodeName, personName) => [...document.querySelectorAll('[aria-label="工作项计划表"] tbody tr')]
      .some(row => row.cells[0]?.textContent.includes(nodeName) && row.cells[7]?.textContent === personName), '交付预检', member.name)
    await admin.buttonByName('关闭工作项详情')

    const assigned = await page(role)
    await assigned.navigate()
    await assigned.click('aside button', '我的工作')
    await assigned.click('[aria-label="我的工作"] button.record-name', item.title)
    await assigned.hasText(item.title)
    assigned.assertHealthy()
  }
  await changeRosterByField(needsMatch, true, '是', 'memberA', memberA)
  await changeRosterByField(needsFallback, false, '否', 'memberB', memberB)
  admin.assertHealthy()
  console.log('node assignee defaults: browser authoring, simulation, binding revision, independent projects, and matched/fallback refill in detail, plan and My Work')

  async function createProject(projectName) {
    const input = { name: projectName, spaceId: space.id, templateId: template.id, templateRevision: 1 }
    const preview = await api('POST', '/projects:preview', input)
    const result = await api('POST', '/projects', { ...input, previewHash: preview.previewHash })
    for (const memberId of [actors.memberA, actors.memberB]) {
      await api('PUT', '/projects/' + result.id + '/members/' + memberId, { role: 'editor' })
    }
    return result
  }
}
