import assert from 'node:assert/strict'
import { startPilot } from './harness.mjs'

const pilot = await startPilot('generated-plan-deliverables')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ api, page, suffix, actors }) {
  const space = await api('POST', '/spaces', { name: `交付物模板验收 ${suffix}` })
  const name = `交付物模板 ${suffix}`
  const template = await api('POST', '/templates', { spaceId: space.id, name, draftOnly: true })
  const draftPath = `/templates/${template.id}/draft`
  const blank = await api('GET', draftPath)
  const kind = (id, name, options = {}) => ({ id, key: id, name, roleIds: [], fieldBindings: [], workflowIds: [], ...options })
  await api('PUT', draftPath, { name, draftRevision: blank.draftRevision, definition: {
    ...blank.definition,
    types: [kind('delivery', '上线流程', { workflowIds: ['launch'], defaultWorkflowId: 'launch', roleIds: ['lead'] }),
      kind('automatic-delivery', '自动验收流程', { workflowIds: ['automatic-launch'], defaultWorkflowId: 'automatic-launch', roleIds: ['lead'] }),
      kind('task', '交付任务', { isTask: true }),
      kind('evidence', '上线交付物', { workflowIds: ['review'], defaultWorkflowId: 'review',
        fieldBindings: [{ fieldId: 'summary', defaultValue: '请填写验收证据' }] })],
    fields: [{ id: 'summary', key: 'summary', name: '验收说明', kind: 'text' }],
    roles: [{ id: 'lead', key: 'lead', name: '负责人' }],
    workflows: [{ id: 'launch', key: 'launch', name: '上线工作流', initialStatusId: 'todo', transitions: [], statuses: [
      { id: 'todo', name: '待开始', category: 'todo' }, { id: 'active', name: '上线中', category: 'in_progress' },
      { id: 'done', name: '已上线', category: 'done' },
    ], nodeFlow: { startNodeId: 'launch-node', inProgressStatusId: 'active', completedStatusId: 'done', nodes: [
      { id: 'launch-node', name: '上线验证', completion: 'any', roleIds: ['lead'] },
    ], edges: [] } }, { id: 'automatic-launch', key: 'automatic-launch', name: '自动验收工作流', initialStatusId: 'todo', transitions: [], statuses: [
      { id: 'todo', name: '待验收', category: 'todo' }, { id: 'active', name: '验收中', category: 'in_progress' },
      { id: 'done', name: '自动验收通过', category: 'done' },
    ], nodeFlow: { startNodeId: 'verify-node', inProgressStatusId: 'active', completedStatusId: 'done', nodes: [
      { id: 'verify-node', name: '自动验收节点', completion: 'any', roleIds: ['lead'] },
    ], edges: [] } }, { id: 'review', key: 'review', name: '交付物评审流', initialStatusId: 'reviewing', statuses: [
      { id: 'reviewing', name: '待审阅', category: 'todo' }, { id: 'approved', name: '已验收', category: 'done' },
    ], transitions: [{ from: 'reviewing', to: 'approved' }] }],
  } })

  const admin = await page('admin')
  await admin.navigate()
  await admin.click('main button', '配置项目模板')
  await admin.pick('当前空间', space.name)
  await admin.buttonByName(`编辑草稿 ${name}`)
  await admin.click('[aria-label="模板配置"] [role="tab"]', '业务定义')

  async function addDeliverable(title, container = 'body') {
    await admin.click(`${container} button`, '添加自动生成交付物')
    const group = `${container} [aria-label="自动生成交付物"]`
    await admin.field('生成的交付物标题', title, group)
    await admin.pick('生成的工作项类型', '上线交付物', false, group)
    await admin.pick('生成的工作项流程', '交付物评审流', false, group)
    await admin.click(`${group} label`, '此交付物完成后才允许完成当前活动')
  }

  await admin.click('[aria-label="模板业务定义"] [role="tab"]', '工作项类型')
  await admin.click('button.config-type', '交付任务')
  await addDeliverable('生成的任务证据')
  await admin.click('[aria-label="模板业务定义"] [role="tab"]', '工作流管理')
  await admin.click('button.config-type', '上线工作流')
  await admin.buttonByName('编辑节点 上线验证')
  await addDeliverable('生成的上线证据', '[aria-label="节点设置 · 上线验证"]')
  await admin.click('button.config-type', '自动验收工作流')
  await admin.buttonByName('编辑节点 自动验收节点')
  const autoNodeSettings = '[aria-label="节点设置 · 自动验收节点"]'
  await admin.pick('完成方式', '交付物完成后自动流转', false, autoNodeSettings)
  await addDeliverable('生成的自动验收证据', autoNodeSettings)
  await admin.click('button', '保存草稿')
  await admin.hasText('已保存草稿修订')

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

  const simulation = '.mantine-Modal-content[role="dialog"]'
  await admin.click('button', '流程模拟')
  await admin.pick('模拟工作项类型', '上线流程', false, simulation)
  await admin.pick('模拟角色 · 负责人', '样例成员 1', false, simulation)
  await admin.click(`${simulation} button`, '开始模拟')
  await admin.click(`${simulation} button`, '确认节点')
  await admin.hasText('请先完成要求的交付物')
  await admin.click(`${simulation} button`, '编辑样例')
  await admin.pick('节点交付物 · 上线验证', '生成的上线证据', false, simulation)
  await admin.click(`${simulation} button`, '开始模拟')
  await admin.click(`${simulation} button`, '确认节点')
  await admin.hasText('流程已完成。')
  await admin.buttonByName('关闭流程模拟', simulation)
  await admin.click('button', '流程模拟')
  await admin.pick('模拟工作项类型', '自动验收流程', false, simulation)
  await admin.click(`${simulation} button`, '开始模拟')
  await admin.hasText('必需交付物')
  await admin.click(`${simulation} button`, '编辑样例')
  await admin.pick('节点交付物 · 自动验收节点', '生成的自动验收证据', false, simulation)
  await admin.click(`${simulation} button`, '开始模拟')
  await admin.hasText('流程已完成。')
  await admin.buttonByName('关闭流程模拟', simulation)

  const release = await api('POST', draftPath + ':publish', { draftRevision: authored.draftRevision })
  const projectInput = { name: `交付实例 ${suffix}`, spaceId: space.id, templateId: template.id, templateRevision: release.revision }
  const { previewHash } = await api('POST', '/projects:preview', projectInput)
  const project = await api('POST', '/projects', { ...projectInput, previewHash })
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

  await admin.navigate()
  await admin.pick('当前项目', project.name)
  await admin.click('button.record-name', root.title)
  await admin.click('label', '计划表')
  const planTable = '[aria-label="计划任务表"]'
  await admin.waitFor((selector, title) => [...(document.querySelector(selector)?.rows ?? [])].some((row) =>
    row.innerText.includes('上线验证') && row.innerText.includes(title) && row.innerText.includes('待审阅') &&
    row.innerText.includes('完成前必需')), planTable, generated.title)
  await admin.waitFor((selector, title) => [...(document.querySelector(selector)?.rows ?? [])].some((row) =>
    row.innerText.includes('准备验收材料') && row.innerText.includes(title)), planTable, taskItem.title)
  await admin.click(`${planTable} button.record-name`, generated.title)
  await admin.waitFor(() => !document.querySelector('[aria-label="计划任务表"]'))
  await admin.waitFor(() => [...document.querySelectorAll('input,textarea')].some(({ value }) => value === '请填写验收证据'))

  const taskPath = `${records}/${task.id}`
  const startedTask = await api('PATCH', taskPath, { revision: task.revision, status: 'in_progress' })
  const blocked = await api('PATCH', taskPath, { revision: startedTask.revision, status: 'done' }, { status: 409 })
  assert.equal(blocked.code, 'plan_deliverable_incomplete')
  const taskEvidencePath = `${records}/${taskItem.recordId}`
  const taskEvidence = await api('GET', taskEvidencePath)
  await api('PATCH', taskEvidencePath, { revision: taskEvidence.revision, status: 'approved' })
  assert.equal((await api('PATCH', taskPath, { revision: startedTask.revision, status: 'done' })).status, 'done')

  await admin.navigate()
  await admin.pick('当前项目', project.name)
  await admin.click('button.record-name', root.title)
  await admin.click('label', '节点流程')
  await admin.buttonByName('确认节点 上线验证')
  await admin.click('button', '提交确认')
  await admin.hasText('请先完成要求的交付物')
  await api('PATCH', `${records}/${generated.recordId}`, { revision: workItem.revision, status: 'approved' })
  await admin.click('button', '提交确认')
  await admin.waitFor(() => !document.querySelector('button[aria-label="关闭流程操作"]'))
  assert.equal((await api('GET', `${records}/${root.id}`)).status, 'done')

  const auto = await api('POST', records, { title: '自动验收实例', typeId: 'automatic-delivery' })
  assert.notEqual(auto.status, 'done')
  const autoPlan = await api('GET', `${records}/${auto.id}/plan`)
  const autoProof = autoPlan.rows.find(({ nodeId }) => nodeId === 'verify-node').generatedDeliverables[0]
  await admin.navigate()
  await admin.pick('当前项目', project.name)
  await admin.click('button.record-name', auto.title)
  await admin.click('label', '节点流程')
  await admin.hasText('交付物完成后自动流转')
  await admin.waitFor(() => !document.querySelector('button[aria-label="确认节点 自动验收节点"]'))
  const proofPath = `${records}/${autoProof.recordId}`
  const proof = await api('GET', proofPath)
  await api('PATCH', proofPath, { revision: proof.revision, status: 'approved' })
  assert.equal((await api('GET', `${records}/${auto.id}`)).status, 'done')
  await admin.navigate()
  await admin.pick('当前项目', project.name)
  await admin.click('button.record-name', auto.title)
  await admin.hasText('自动验收通过')
  admin.assertHealthy()
  console.log('generated plan deliverables: template bindings, simulation, plan visibility, manual gates and automatic advancement')
}
