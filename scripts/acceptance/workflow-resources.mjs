import assert from 'node:assert/strict'
import { publishProjectDefinition, startPilot } from './harness.mjs'

const businessTabs = '[aria-label="模板业务定义"] [role="tab"]'
const projectTabs = '[aria-label="模板项目配置"] [role="tab"]'
const templateTabs = '[aria-label="模板配置"] [role="tab"]'
const nodeName = '交付审核节点'
const taskName = '准备审核资料'
const pilot = await startPilot('workflow-resources')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

function nodeWorkflow(id, name) {
  return {
    id, key: id, name, initialStatusId: 'waiting', transitions: [],
    statuses: [
      { id: 'waiting', name: '待审核', category: 'todo' },
      { id: 'active', name: '审核中', category: 'in_progress' },
      { id: 'done', name: '已审核', category: 'done' },
    ],
    nodeFlow: {
      startNodeId: 'approve', inProgressStatusId: 'active', completedStatusId: 'done',
      nodes: [{ id: 'approve', name: nodeName, completion: 'any', roleIds: ['reviewer'] }], edges: [],
    },
  }
}

async function captureSave(tab, path) {
  await tab.evaluate((url) => {
    const request = window.fetch
    window.workflowResourceSave = undefined
    window.fetch = (input, init) => {
      if (input === url && init?.method === 'PUT' && typeof init.body === 'string') {
        window.workflowResourceSave = JSON.parse(init.body)
      }
      return request.call(window, input, init)
    }
  }, '/open/v1' + path)
}

function assertCompactTaskResource(item) {
  assert.ok(item.resourceId && item.typeId)
  for (const key of ['workflowId', 'values', 'inputFieldIds', 'estimateMinutes']) {
    assert.equal(Object.hasOwn(item, key), false, 'Linked save repeated ' + key)
  }
}

async function run({ suffix, api, actors, page }) {
  const space = await api('POST', '/spaces', { name: '流程资源库验收 ' + suffix })
  const templateName = '交付审核模板 ' + suffix
  const root = await api('POST', '/templates', {
    spaceId: space.id, name: templateName, draftOnly: true,
  })
  const draftPath = '/templates/' + root.id + '/draft'
  const blank = await api('GET', draftPath)
  assert.deepEqual(blank.definition.nodeResources ?? [], [])
  assert.deepEqual(blank.definition.taskResources ?? [], [])
  await api('PUT', draftPath, {
    draftRevision: blank.draftRevision, name: templateName,
    definition: {
      ...blank.definition,
      fields: [{ id: 'has-notes', key: 'has-notes', name: '已准备备注', kind: 'boolean' }],
      roles: [{ id: 'reviewer', key: 'reviewer', name: '审核人', multiple: true }],
      types: [
        { id: 'delivery', key: 'delivery', name: '交付', workflowIds: ['routine', 'special'], defaultWorkflowId: 'routine',
          fieldBindings: [], roleIds: ['reviewer'] },
        { id: 'prep', key: 'prep', name: '审核工序', isTask: true, workflowIds: [], defaultWorkflowId: '',
          fieldBindings: [{ fieldId: 'has-notes' }], roleIds: [] },
      ],
      workflows: [nodeWorkflow('routine', '常规交付'), nodeWorkflow('special', '专项交付')],
    },
    taskTemplates: [
      { id: 'routine-pack', name: '常规工序', parentTypeId: 'delivery',
        items: [{ id: 'prep-item', title: taskName, typeId: 'prep', estimateMinutes: 15 }] },
      { id: 'special-pack', name: '专项工序', parentTypeId: 'delivery',
        items: [{ id: 'prep-item', title: taskName, typeId: 'prep', estimateMinutes: 30 }] },
    ],
  })

  const admin = await page('admin')
  async function openDraft() {
    await admin.navigate()
    await admin.click('aside button', '项目模板')
    await admin.pick('当前空间', space.name)
    await admin.buttonByName('编辑草稿 ' + templateName)
  }
  async function publish(revision) {
    await admin.click('button', '发布预检')
    await admin.hasText('发布预检通过')
    await admin.click('button', '发布模板')
    await admin.click('button', '确认发布')
    await admin.hasText('已发布「' + templateName + '」版本 ' + revision)
  }
  async function nodeSettings(workflow) {
    await admin.click(templateTabs, '业务定义')
    await admin.click(businessTabs, '工作流管理')
    await admin.click('button.config-type', workflow)
    await admin.buttonByName('编辑节点 ' + nodeName)
    return '[role="group"][aria-label="节点设置 · ' + nodeName + '"]'
  }
  async function taskSettings(pack) {
    await admin.click(templateTabs, '项目配置')
    await admin.click(projectTabs, '任务模板', true)
    return '[role="group"][aria-label="任务模板 ' + pack + '"] section[aria-label="子任务 ' + taskName + '"]'
  }
  async function save() {
    await admin.click('button', '保存草稿')
    await admin.hasText('已保存草稿修订')
    return api('GET', draftPath)
  }

  await openDraft()
  await admin.click(businessTabs, '节点资源')
  await admin.click('button', '添加节点资源')
  await admin.field('节点资源名称', '统一审核')
  await admin.pick('负责人角色', '审核人')
  await admin.field('基准工期（工作日）', '2')
  await admin.click(businessTabs, '工序资源')
  await admin.click('button', '添加工序资源')
  await admin.field('工序资源名称', '统一资料准备')
  await admin.pick('工序类型', '审核工序')
  await admin.field('预估工时（分钟）', '45')
  for (const workflow of ['常规交付', '专项交付']) {
    await admin.pick('节点资源', '统一审核', false, await nodeSettings(workflow))
  }
  for (const pack of ['常规工序', '专项工序']) {
    await admin.pick('工序资源', '统一资料准备', false, await taskSettings(pack))
  }
  await captureSave(admin, draftPath)
  const firstDraft = await save()
  const draftCommand = await admin.evaluate(() => window.workflowResourceSave)
  for (const { items } of draftCommand.taskTemplates) assertCompactTaskResource(items[0])
  const nodeResource = firstDraft.definition.nodeResources[0]
  const taskResource = firstDraft.definition.taskResources[0]
  assert.ok(nodeResource?.id && taskResource?.id)
  assert.equal(nodeResource.baseDurationWorkdays, 2)
  assert.ok(firstDraft.definition.workflows.every(({ nodeFlow }) => nodeFlow.nodes[0].resourceId === nodeResource.id &&
    nodeFlow.nodes[0].completion === 'any' && nodeFlow.nodes[0].baseDurationWorkdays === 2))
  assert.ok(firstDraft.configuration.taskTemplates.every(({ items }) => items[0].resourceId === taskResource.id &&
    items[0].estimateMinutes === 45))
  await publish(1)

  async function createProject(name, revision) {
    const input = { name, spaceId: space.id, templateId: root.id, templateRevision: revision }
    const preview = await api('POST', '/projects:preview', input)
    assert.equal(preview.summary.nodeResources, 1)
    assert.equal(preview.summary.taskResources, 1)
    const project = await api('POST', '/projects', { ...input, previewHash: preview.previewHash })
    const path = '/projects/' + project.id
    for (const member of [actors.memberA, actors.memberB]) {
      await api('PUT', path + '/members/' + member, { role: 'editor' })
    }
    return path
  }
  async function createDelivery(project, workflowId, title) {
    return api('POST', project + '/records', {
      typeId: 'delivery', title, workflowId, roleAssignments: { reviewer: [actors.memberA, actors.memberB] },
    })
  }
  async function taskEstimate(project, parent, template) {
    const result = await api('POST', project + '/records/' + parent.id + '/task-templates/' + template + ':apply', {})
    assert.equal(result.items.length, 1)
    assert.equal(result.items[0].ownerId, parent.id)
    return result.items[0].schedule.estimateMinutes
  }
  async function nodeCompletion(project, item) {
    const result = await api('GET', project + '/records/' + item.id + '/node-flow')
    assert.equal(result.nodeFlow.nodes[0].name, nodeName)
    return result.nodeFlow.nodes[0].completion
  }
  async function nodeBaseline(project, item) {
    const plan = await api('GET', project + '/records/' + item.id + '/plan')
    return plan.rows.find(({ nodeId }) => nodeId === 'approve').baseDurationWorkdays
  }
  async function confirmNode(project, item, actor) {
    const path = project + '/records/' + item.id + '/node-flow'
    const flow = await api('GET', path, undefined, { role: actor })
    const node = flow.nodes.find(({ nodeId }) => nodeId === 'approve')
    return api('POST', path + '/nodes/approve:act', {
      action: 'confirm', revision: flow.revision, attempt: node.attempt,
    }, { role: actor })
  }

  const oldProject = await createProject('资源 v1 ' + suffix, 1)
  const oldWork = await createDelivery(oldProject, 'special', '在途专项交付')
  assert.equal(await nodeCompletion(oldProject, oldWork), 'any')
  assert.equal(await nodeBaseline(oldProject, oldWork), 2)
  assert.equal(await taskEstimate(oldProject, oldWork, 'special-pack'), 45)

  await openDraft()
  await admin.click((await nodeSettings('常规交付')) + ' button', '解除节点资源绑定')
  await admin.click((await taskSettings('常规工序')) + ' button', '解除工序资源绑定')
  await admin.click(templateTabs, '业务定义')
  await admin.click(businessTabs, '节点资源')
  await admin.click('button.config-type', '统一审核')
  await admin.pick('完成方式', '全部负责人会签')
  await admin.field('基准工期（工作日）', '4')
  await admin.click(businessTabs, '工序资源')
  await admin.click('button.config-type', '统一资料准备')
  await admin.field('预估工时（分钟）', '90')
  const nextDraft = await save()
  const [routineFlow, specialFlow] = nextDraft.definition.workflows
  assert.equal(routineFlow.nodeFlow.nodes[0].resourceId, undefined)
  assert.equal(routineFlow.nodeFlow.nodes[0].completion, 'any')
  assert.equal(routineFlow.nodeFlow.nodes[0].baseDurationWorkdays, 2)
  assert.equal(specialFlow.nodeFlow.nodes[0].resourceId, nodeResource.id)
  assert.equal(specialFlow.nodeFlow.nodes[0].completion, 'all')
  assert.equal(specialFlow.nodeFlow.nodes[0].baseDurationWorkdays, 4)
  await publish(2)

  const newProjectName = '资源 v2 ' + suffix
  const newProject = await createProject(newProjectName, 2)
  const [routineWork, specialWork] = await Promise.all([
    createDelivery(newProject, 'routine', '独立常规交付'),
    createDelivery(newProject, 'special', '复用专项交付'),
  ])
  assert.equal(await nodeCompletion(newProject, routineWork), 'any')
  assert.equal(await nodeCompletion(newProject, specialWork), 'all')
  assert.equal(await nodeBaseline(newProject, routineWork), 2)
  assert.equal(await nodeBaseline(newProject, specialWork), 4)
  assert.equal(await taskEstimate(newProject, routineWork, 'routine-pack'), 45)
  assert.equal(await taskEstimate(newProject, specialWork, 'special-pack'), 90)
  assert.equal((await confirmNode(newProject, routineWork, 'memberA')).status, 'done')
  const firstVote = (await confirmNode(newProject, specialWork, 'memberA')).nodes.find(({ nodeId }) => nodeId === 'approve')
  assert.equal(firstVote.state, 'active')
  assert.deepEqual(firstVote.confirmedMemberIds, [actors.memberA])
  assert.equal((await confirmNode(newProject, specialWork, 'memberB')).status, 'done')

  const latestTemplate = await api('GET', '/templates/' + root.id + '/releases/2')
  const published = await publishProjectDefinition(api, oldProject, latestTemplate.definition)
  await api('PUT', oldProject + '/configuration', {
    revision: published.revision, taskTemplates: latestTemplate.configuration.taskTemplates,
  })
  assert.equal(await nodeCompletion(oldProject, oldWork), 'any')
  assert.equal(await nodeBaseline(oldProject, oldWork), 2)
  assert.equal(await taskEstimate(oldProject, oldWork, 'special-pack'), 45)
  const updatedWork = await createDelivery(oldProject, 'special', '升级后专项交付')
  assert.equal(await nodeCompletion(oldProject, updatedWork), 'all')
  assert.equal(await nodeBaseline(oldProject, updatedWork), 4)
  assert.equal(await taskEstimate(oldProject, updatedWork, 'special-pack'), 90)

  await admin.navigate()
  await admin.pick('当前项目', newProjectName)
  await admin.click('aside button', '项目设置')
  await admin.click('button.config-type', '任务模板', true)
  const linked = '[role="group"][aria-label="任务模板 专项工序"] section[aria-label="子任务 ' + taskName + '"]'
  await admin.field('子任务名称', '本项目整理专项资料', linked)
  const configurationPath = newProject + '/configuration'
  await captureSave(admin, configurationPath)
  await admin.click('button', '发布配置')
  await admin.hasText('项目配置已发布。')
  const projectCommand = await admin.evaluate(() => window.workflowResourceSave)
  const linkedItem = projectCommand.taskTemplates.find(({ id }) => id === 'special-pack').items[0]
  assert.equal(linkedItem.title, '本项目整理专项资料')
  assertCompactTaskResource(linkedItem)
  const savedConfig = await api('GET', configurationPath)
  const savedItem = savedConfig.taskTemplates.find(({ id }) => id === 'special-pack').items[0]
  assert.equal(savedItem.title, linkedItem.title)
  assert.equal(savedItem.estimateMinutes, 90)
  admin.assertHealthy()
  console.log('workflow resources: authored, attached and detached reusable nodes and tasks, then verified template creation and project definition publication')
}
