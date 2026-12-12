import assert from 'node:assert/strict'
import { createProject, eventually, startPilot, submitNode } from './harness.mjs'

await run(await startPilot('generated-plan-deliverables'))

async function run({ api, suffix, actors }) {
  const space = await api('POST', '/spaces', { name: `交付物模板验收 ${suffix}` })
  const name = `交付物模板 ${suffix}`
  const template = await api('POST', '/templates', { spaceId: space.id, name, draftOnly: true })
  const draftPath = `/templates/${template.id}/draft`
  const blank = await api('GET', draftPath)
  const kind = (id, name, options = {}) => ({ id, key: id, name, roleIds: [], fieldBindings: [], workflowIds: [], ...options })
  const proofFor = (id, title) => ({
    generate: [{ id, title, targetTypeId: 'evidence', workflowId: 'review', requireCompletion: true }],
  })
  await api('PUT', draftPath, { name, draftRevision: blank.draftRevision, definition: {
    ...blank.definition,
    types: [kind('delivery', '上线流程', { workflowIds: ['launch'], defaultWorkflowId: 'launch', roleIds: ['lead'] }),
      kind('automatic-delivery', '自动验收流程', { workflowIds: ['automatic-launch'], defaultWorkflowId: 'automatic-launch', roleIds: ['lead'] }),
      kind('task', '交付任务', { isTask: true, planDeliverables: proofFor('task-proof', '生成的任务证据') }),
      kind('evidence', '上线交付物', { workflowIds: ['review'], defaultWorkflowId: 'review',
        fieldBindings: [{ fieldId: 'summary', defaultValue: '请填写验收证据' }] })],
    fields: [{ id: 'summary', key: 'summary', name: '验收说明', kind: 'text' }],
    roles: [{ id: 'lead', key: 'lead', name: '负责人' }],
    workflows: [{ id: 'launch', key: 'launch', name: '上线工作流', initialStatusId: 'todo', transitions: [], statuses: [
      { id: 'todo', name: '待开始', category: 'todo' }, { id: 'active', name: '上线中', category: 'in_progress' },
      { id: 'done', name: '已上线', category: 'done' },
    ], nodeFlow: { startNodeId: 'launch-node', inProgressStatusId: 'active', completedStatusId: 'done', nodes: [
      { id: 'launch-node', name: '上线验证', completion: 'any', roleIds: ['lead'],
        planDeliverables: proofFor('launch-proof', '生成的上线证据') },
    ], edges: [] } }, { id: 'automatic-launch', key: 'automatic-launch', name: '自动验收工作流', initialStatusId: 'todo', transitions: [], statuses: [
      { id: 'todo', name: '待验收', category: 'todo' }, { id: 'active', name: '验收中', category: 'in_progress' },
      { id: 'done', name: '自动验收通过', category: 'done' },
    ], nodeFlow: { startNodeId: 'verify-node', inProgressStatusId: 'active', completedStatusId: 'done', nodes: [
      { id: 'verify-node', name: '自动验收节点', completion: 'automatic', roleIds: [], autoCompleteOnDeliverables: true,
        planDeliverables: proofFor('auto-proof', '生成的自动验收证据') },
    ], edges: [] } }, { id: 'review', key: 'review', name: '交付物评审流', initialStatusId: 'reviewing', statuses: [
      { id: 'reviewing', name: '待审阅', category: 'todo' }, { id: 'approved', name: '已验收', category: 'done' },
    ], transitions: [{ from: 'reviewing', to: 'approved' }] }],
  } })
  const authored = await api('GET', draftPath)
  const taskBinding = authored.definition.types.find(({ id }) => id === 'task').planDeliverables.generate[0]
  const nodeBinding = authored.definition.workflows.find(({ id }) => id === 'launch').nodeFlow.nodes[0].planDeliverables.generate[0]
  const autoNode = authored.definition.workflows.find(({ id }) => id === 'automatic-launch').nodeFlow.nodes[0]
  assert.equal(taskBinding.title, '生成的任务证据')
  assert.equal(nodeBinding.title, '生成的上线证据')
  assert.equal(nodeBinding.workflowId, 'review')
  assert.equal(nodeBinding.requireCompletion, true)
  assert.equal(taskBinding.requireCompletion, true)
  assert.equal(autoNode.completion, 'automatic')
  assert.equal(autoNode.autoCompleteOnDeliverables, true)
  assert.equal(autoNode.planDeliverables.generate[0].requireCompletion, true)

  const simulate = (typeId, completedNodeDeliverableIds) => api('POST', draftPath + ':simulate', {
    draftRevision: authored.draftRevision, typeId, completedNodeDeliverableIds,
    roleAssignments: { lead: ['reviewer'] },
    steps: typeId === 'delivery' ? [{ action: 'confirm', nodeId: 'launch-node', actorId: 'reviewer' }] : [],
  })
  const pending = await simulate('delivery')
  assert.equal(pending.steps[0].accepted, false)
  assert.equal(pending.steps[0].issue.code, 'plan_deliverable_incomplete')
  assert.equal((await simulate('delivery', { 'launch-node': ['launch-proof'] })).nodeFlow.state, 'completed')
  assert.equal((await simulate('automatic-delivery')).nodeFlow.state, 'active')
  assert.equal((await simulate('automatic-delivery', { 'verify-node': ['auto-proof'] })).nodeFlow.state, 'completed')

  const release = await api('POST', draftPath + ':publish', { draftRevision: authored.draftRevision })
  const projectInput = { name: `交付实例 ${suffix}`, spaceId: space.id, templateId: template.id, templateRevision: release.revision }
  const project = await createProject(api, projectInput)
  const records = `/projects/${project.id}/records`
  const root = await api('POST', records, { title: '应用上线计划', typeId: 'delivery', roleAssignments: { lead: [actors.admin] } })
  const task = await api('POST', records, { title: '准备验收材料', typeId: 'task', ownerId: root.id })
  const plan = await api('GET', `${records}/${root.id}/plan`)
  const generated = plan.rows.find(({ nodeId }) => nodeId === 'launch-node').generatedDeliverables[0]
  const taskItem = plan.rows.find(({ recordId, kind }) => recordId === task.id && kind === 'task').generatedDeliverables[0]
  assert.equal(generated.bindingId, nodeBinding.id)
  assert.equal(taskItem.bindingId, taskBinding.id)
  assert.notEqual(generated.recordId, taskItem.recordId)
  assert.equal(generated.statusName, '待审阅')
  assert.equal(generated.requireCompletion, true)
  assert.equal(taskItem.requireCompletion, true)
  const workItem = await api('GET', `${records}/${generated.recordId}`)
  assert.equal(workItem.workflowId, 'review')
  assert.equal(workItem.values.summary, '请填写验收证据')

  const taskPath = `${records}/${task.id}`
  const startedTask = await api('PATCH', taskPath, { revision: task.revision, status: 'in_progress' })
  const blocked = await api('PATCH', taskPath, { revision: startedTask.revision, status: 'done' }, { status: 409 })
  assert.equal(blocked.code, 'plan_deliverable_incomplete')
  const taskEvidencePath = `${records}/${taskItem.recordId}`
  const taskEvidence = await api('GET', taskEvidencePath)
  await api('PATCH', taskEvidencePath, { revision: taskEvidence.revision, status: 'approved' })
  assert.equal((await api('PATCH', taskPath, { revision: startedTask.revision, status: 'done' })).status, 'done')

  await api('PATCH', `${records}/${generated.recordId}`, { revision: workItem.revision, status: 'approved' })
  await submitNode(api, records + '/' + root.id, 'launch-node')
  assert.equal((await api('GET', `${records}/${root.id}`)).status, 'done')

  const auto = await api('POST', records, { title: '自动验收实例', typeId: 'automatic-delivery' })
  assert.notEqual(auto.status, 'done')
  const autoPlan = await api('GET', `${records}/${auto.id}/plan`)
  const autoProof = autoPlan.rows.find(({ nodeId }) => nodeId === 'verify-node').generatedDeliverables[0]
  const flow = await api('GET', records + '/' + auto.id + '/node-flow')
  assert.equal(flow.nodes.find(node => node.nodeId === 'verify-node').canSubmit, undefined)
  const proofPath = `${records}/${autoProof.recordId}`
  const proof = await api('GET', proofPath)
  await api('PATCH', proofPath, { revision: proof.revision, status: 'approved' })
  await eventually(() => api('GET', records + '/' + auto.id), current => current.status === 'done', 'automatic approval')
  console.log('generated plan deliverables: template bindings, simulation, plan visibility, manual gates and automatic advancement')
}
