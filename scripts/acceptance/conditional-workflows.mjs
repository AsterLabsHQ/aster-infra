import assert from 'node:assert/strict'
import { publishTemplate, startPilot } from './harness.mjs'
import { createAndRead, createFromTemplate } from './business-helpers.mjs'

await run(await startPilot('conditional-workflows'))

function statusWorkflow(id, name, statusTitle) {
  const initialStatusId = id + '-new'
  return { id, key: id, name, initialStatusId, statuses: [{ id: initialStatusId, name: statusTitle, category: 'todo' }], transitions: [] }
}

async function run({ suffix, api, actors }) {
  const space = await api('POST', '/spaces', { name: `规则选流程空间 ${suffix}` })
  const templateName = `按需求类别选流程 ${suffix}`
  const template = await api('POST', '/templates', { spaceId: space.id, name: templateName, draftOnly: true })
  const draftPath = `/templates/${template.id}/draft`
  const blank = await api('GET', draftPath)
  const emergency = {
    id: 'incident', key: 'incident', name: '应急流程', initialStatusId: 'intake', transitions: [],
    statuses: [
      { id: 'intake', name: '待响应', category: 'todo' },
      { id: 'responding', name: '应急处理中', category: 'in_progress' },
      { id: 'closed', name: '应急结束', category: 'done' },
    ],
    nodeFlow: {
      startNodeId: 'confirm', inProgressStatusId: 'responding', completedStatusId: 'closed',
      nodes: [{ id: 'confirm', name: '应急确认', completion: 'any', roleIds: ['lead'] }], edges: [],
    },
  }
  await api('PUT', draftPath, {
    draftRevision: blank.draftRevision, name: templateName,
    definition: {
      ...blank.definition,
      types: [
        { id: 'request', key: 'request', name: '需求', workflowIds: ['standard', 'review', 'incident'], defaultWorkflowId: 'standard',
          workflowSelectionRules: [
            { id: 'emergency', workflowId: 'incident', conditions: [{ fieldId: 'critical', equals: true }, { fieldId: 'category', equals: 'product' }] },
            { id: 'product', workflowId: 'review', conditions: [{ fieldId: 'category', equals: 'product' }] },
          ],
          fieldBindings: [{ fieldId: 'category', defaultValue: 'product' }, { fieldId: 'critical', defaultValue: false }], roleIds: ['lead'] },
        { id: 'work-step', key: 'work-step', name: '执行子任务', isTask: true, workflowIds: ['standard', 'review'], defaultWorkflowId: 'standard',
          fieldBindings: [{ fieldId: 'critical', defaultValue: false }], roleIds: [],
          workflowSelectionRules: [{ id: 'review-critical', workflowId: 'review', conditions: [{ fieldId: 'critical', equals: true }] }] },
      ],
      fields: [
        { id: 'category', key: 'category', name: '需求类别', kind: 'select', options: [{ id: 'product', label: '产品' }, { id: 'service', label: '服务' }] },
        { id: 'critical', key: 'critical', name: '需要应急', kind: 'boolean' },
      ],
      roles: [{ id: 'lead', key: 'lead', name: '应急负责人' }],
      workflows: [statusWorkflow('standard', '通用流程', '待受理'), statusWorkflow('review', '评审流程', '待评审'), emergency],
    },
    taskTemplates: [{ id: 'workflow-preview-pack', name: '流程预览工序', parentTypeId: 'request', items: [
      { id: 'preview-step', title: '检查子任务流程', typeId: 'work-step', values: { critical: true }, inputFieldIds: ['critical'] },
    ] }],
  })

  const authored = await api('GET', draftPath)
  const rules = authored.definition.types[0].workflowSelectionRules
  assert.deepEqual(rules.map(({ workflowId, conditions }) => ({ workflowId, conditions })), [
    { workflowId: 'incident', conditions: [{ fieldId: 'critical', equals: true }, { fieldId: 'category', equals: 'product' }] },
    { workflowId: 'review', conditions: [{ fieldId: 'category', equals: 'product' }] },
  ])
  const simulation = values => api('POST', `${draftPath}:simulate`, { draftRevision: authored.draftRevision, typeId: 'request', values, steps: [] })
  assert.equal((await simulation({})).workflowId, 'review')
  assert.equal((await simulation({ critical: true })).workflowId, 'incident')
  assert.equal((await simulation({ critical: true, category: 'service' })).workflowId, 'standard')
  const first = await publishTemplate(api, draftPath, authored.draftRevision)
  assert.equal(first.revision, 1)
  const project = await createFromTemplate(api, {
    name: '需求受理 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: first.revision,
  })
  const projectPath = `/projects/${project.id}`
  const schema = await api('GET', `${projectPath}/record-schema`)
  assert.deepEqual(schema.types.find(item => item.id === 'request').workflowSelectionRules, rules)
  const form = await api('GET', `${projectPath}/record-types/request/create-form`)
  assert.deepEqual(form.workflowSelectionRules, rules)
  await api('PUT', `${projectPath}/members/${actors.memberA}`, { role: 'editor' })

  const create = options => createAndRead(api, projectPath + '/records', { typeId: 'request', ...options }, { role: 'memberA' })
  const automatic = await create({ title: '新产品应急请求', values: { critical: true }, expectedWorkflowId: 'incident' })
  assert.equal(automatic.workflowId, 'incident')
  const nodeState = await api('GET', `${projectPath}/records/${automatic.id}/node-flow`)
  assert.ok(nodeState.nodes.some(node => node.nodeId === 'confirm' && node.state === 'active'))

  const manual = await create({
    title: '指定通用流程的需求', workflowId: 'standard',
    taskTemplate: { id: 'workflow-preview-pack', itemValues: { 'preview-step': { critical: false } } },
  })
  assert.equal(manual.workflowId, 'standard')

  const queryRecords = async () => (await api('POST', `${projectPath}/records:query`, {})).items
  const before = await queryRecords()
  const child = before.find(item => item.title === '检查子任务流程')
  assert.ok(child)
  const childRecord = await api('GET', `${projectPath}/records/${child.id}`)
  assert.equal(childRecord.ownerId, manual.id)
  assert.equal(childRecord.workflowId, 'standard')
  const stale = await api('POST', `${projectPath}/records`, {
    typeId: 'request', title: '拒绝过期的流程预览', values: { critical: true }, expectedWorkflowId: 'review',
  }, { role: 'memberA', status: 409 })
  assert.equal(stale.code, 'stale_workflow_selection')
  assert.deepEqual(await queryRecords(), before)

  await api('PUT', draftPath, {
    draftRevision: authored.draftRevision, name: templateName,
    definition: {
      ...authored.definition,
      types: authored.definition.types.map(type => type.id === 'request' ? { ...type, workflowSelectionRules: rules.toReversed() } : type),
    },
  })
  const revised = await api('GET', draftPath)
  assert.deepEqual(revised.definition.types[0].workflowSelectionRules, rules.toReversed())
  assert.equal((await publishTemplate(api, draftPath, revised.draftRevision)).revision, 2)
  const next = { name: `新版需求受理 ${suffix}`, spaceId: space.id, templateId: template.id, templateRevision: 2 }
  const later = await createFromTemplate(api, next)
  const creation = { typeId: 'request', title: '双规则均命中的样例', values: { category: 'product', critical: true } }
  const [oldProjectRecord, newProjectRecord] = await Promise.all([
    api('POST', `${projectPath}/records`, creation), api('POST', `/projects/${later.id}/records`, creation),
  ])
  assert.equal(oldProjectRecord.workflowId, 'incident')
  assert.equal(newProjectRecord.workflowId, 'review')
  assert.equal((await api('GET', `${projectPath}/records/${automatic.id}`)).workflowId, 'incident')
  console.log('conditional workflows: authored ordered rules, exercised simulation, toggled automatic/manual creation, and verified atomic stale rejection and pinned versions')
}
