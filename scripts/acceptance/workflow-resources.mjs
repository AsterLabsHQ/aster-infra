import assert from 'node:assert/strict'
import { publishProjectDefinition, publishTemplate, startPilot, submitNode } from './harness.mjs'

const nodeName = '交付审核节点'
const taskName = '准备审核资料'
await run(await startPilot('workflow-resources'))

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
      nodes: [{ id: 'approve', name: nodeName, resourceId: 'review' }], edges: [],
    },
  }
}

function compactTask(item) {
  assert.ok(item.resourceId && item.typeId)
  for (const key of ['workflowId', 'values', 'inputFieldIds', 'estimateMinutes']) {
    assert.equal(Object.hasOwn(item, key), false, 'Linked save repeated ' + key)
  }
  return item
}

async function run({ suffix, api, actors }) {
  const space = await api('POST', '/spaces', { name: '流程资源库验收 ' + suffix })
  const templateName = '交付审核模板 ' + suffix
  const root = await api('POST', '/templates', {
    spaceId: space.id, name: templateName, draftOnly: true,
  })
  const draftPath = '/templates/' + root.id + '/draft'
  const blank = await api('GET', draftPath)
  assert.deepEqual(blank.definition.nodeResources ?? [], [])
  assert.deepEqual(blank.definition.taskResources ?? [], [])
  const firstDraft = await api('PUT', draftPath, {
    draftRevision: blank.draftRevision, name: templateName,
    definition: {
      ...blank.definition,
      nodeResources: [{
        id: 'review', key: 'review', name: '统一审核', roleIds: ['reviewer'], completion: 'any', baseDurationWorkdays: 2,
      }],
      taskResources: [{ id: 'prep-resource', key: 'prep-resource', name: '统一资料准备', typeId: 'prep', estimateMinutes: 45 }],
      fields: [{ id: 'has-notes', key: 'has-notes', name: '已准备备注', kind: 'boolean' }],
      roles: [{ id: 'reviewer', key: 'reviewer', name: '审核人', multiple: true }],
      types: [
        { id: 'delivery', key: 'delivery', name: '交付', workflowIds: ['routine', 'special'], defaultWorkflowId: 'routine',
          fieldBindings: [], roleIds: ['reviewer'] },
        { id: 'prep', key: 'prep', name: '审核工序', isTask: true, workflowIds: [],
          fieldBindings: [{ fieldId: 'has-notes' }], roleIds: [] },
      ],
      workflows: [nodeWorkflow('routine', '常规交付'), nodeWorkflow('special', '专项交付')],
    },
    taskTemplates: [
      { id: 'routine-pack', name: '常规工序', parentTypeId: 'delivery',
        items: [compactTask({ id: 'prep-item', title: taskName, typeId: 'prep', resourceId: 'prep-resource' })] },
      { id: 'special-pack', name: '专项工序', parentTypeId: 'delivery',
        items: [compactTask({ id: 'prep-item', title: taskName, typeId: 'prep', resourceId: 'prep-resource' })] },
    ],
  })

  const nodeResource = firstDraft.definition.nodeResources[0]
  const taskResource = firstDraft.definition.taskResources[0]
  assert.ok(nodeResource?.id && taskResource?.id)
  assert.equal(nodeResource.baseDurationWorkdays, 2)
  assert.ok(firstDraft.definition.workflows.every(({ nodeFlow }) => nodeFlow.nodes[0].resourceId === nodeResource.id &&
    nodeFlow.nodes[0].completion === 'any' && nodeFlow.nodes[0].baseDurationWorkdays === 2))
  assert.ok(firstDraft.configuration.taskTemplates.every(({ items }) => items[0].resourceId === taskResource.id &&
    items[0].estimateMinutes === 45))
  assert.equal((await publishTemplate(api, draftPath, firstDraft.draftRevision)).revision, 1)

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
  function confirmNode(project, item, role, until) {
    return submitNode(api, project + '/records/' + item.id, 'approve', { role, until })
  }

  const oldProject = await createProject('资源 v1 ' + suffix, 1)
  const oldWork = await createDelivery(oldProject, 'special', '在途专项交付')
  assert.equal(await nodeCompletion(oldProject, oldWork), 'any')
  assert.equal(await nodeBaseline(oldProject, oldWork), 2)
  assert.equal(await taskEstimate(oldProject, oldWork, 'special-pack'), 45)

  // Detach the first node and task at their current values, then edit the shared resources.
  const routine = firstDraft.definition.workflows.find(flow => flow.id === 'routine')
  const detached = { ...routine.nodeFlow.nodes[0], resourceId: undefined }
  const [routinePack, specialPack] = firstDraft.configuration.taskTemplates
  const nextDraft = await api('PUT', draftPath, {
    draftRevision: firstDraft.draftRevision, name: templateName,
    definition: {
      ...firstDraft.definition,
      nodeResources: [{ ...nodeResource, completion: 'all', baseDurationWorkdays: 4 }],
      taskResources: [{ ...taskResource, estimateMinutes: 90 }],
      workflows: [
        { ...routine, nodeFlow: { ...routine.nodeFlow, nodes: [detached] } },
        nodeWorkflow('special', '专项交付'),
      ],
    },
    taskTemplates: [
      { ...routinePack, items: [{ ...routinePack.items[0], resourceId: undefined }] },
      { ...specialPack, items: [compactTask({ id: 'prep-item', typeId: 'prep', resourceId: 'prep-resource', title: taskName })] },
    ],
  })
  const [routineFlow, specialFlow] = nextDraft.definition.workflows
  assert.equal(routineFlow.nodeFlow.nodes[0].resourceId, undefined)
  assert.equal(routineFlow.nodeFlow.nodes[0].completion, 'any')
  assert.equal(routineFlow.nodeFlow.nodes[0].baseDurationWorkdays, 2)
  assert.equal(specialFlow.nodeFlow.nodes[0].resourceId, nodeResource.id)
  assert.equal(specialFlow.nodeFlow.nodes[0].completion, 'all')
  assert.equal(specialFlow.nodeFlow.nodes[0].baseDurationWorkdays, 4)
  assert.equal((await publishTemplate(api, draftPath, nextDraft.draftRevision)).revision, 2)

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
  const firstVote = await confirmNode(newProject, specialWork, 'memberA', flow => flow.nodes[0].state === 'active')
  assert.equal(firstVote.nodes[0].state, 'active')
  assert.deepEqual(firstVote.nodes[0].confirmedMemberIds, [])
  assert.deepEqual(firstVote.attempts[0].votes, [])
  const completed = await confirmNode(newProject, specialWork, 'memberB')
  assert.equal(completed.status, 'done')
  assert.deepEqual(new Set(completed.nodes[0].confirmedMemberIds), new Set([actors.memberA, actors.memberB]))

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

  const configurationPath = newProject + '/configuration'
  const configuration = await api('GET', configurationPath)
  const linkedItem = { id: 'prep-item', title: '本项目整理专项资料', typeId: 'prep', resourceId: 'prep-resource' }
  await api('PUT', configurationPath, {
    revision: configuration.revision,
    taskTemplates: configuration.taskTemplates.map(pack => pack.id === 'special-pack' ? { ...pack, items: [compactTask(linkedItem)] } : pack),
  })
  const savedConfig = await api('GET', configurationPath)
  const savedItem = savedConfig.taskTemplates.find(({ id }) => id === 'special-pack').items[0]
  assert.equal(savedItem.title, '本项目整理专项资料')
  assert.equal(savedItem.estimateMinutes, 90)
  assert.equal(savedItem.resourceId, linkedItem.resourceId)
  console.log('workflow resources: authored, attached and detached reusable nodes and tasks, then verified template creation and project definition publication')
}
