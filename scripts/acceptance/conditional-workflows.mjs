import assert from 'node:assert/strict'
import { startPilot } from './harness.mjs'

const businessTabs = '[aria-label="模板业务定义"] [role="tab"]'
const dialog = '[role="dialog"]'
const pilot = await startPilot('conditional-workflows')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

function statusWorkflow(id, name, statusTitle) {
  const initialStatusId = id + '-new'
  return { id, key: id, name, initialStatusId, statuses: [{ id: initialStatusId, name: statusTitle, category: 'todo' }], transitions: [] }
}

async function run({ suffix, api, actors, page }) {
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

  const admin = await page('admin')
  async function openTypeDraft() {
    await admin.navigate()
    await admin.click('main button', '配置项目模板')
    await admin.pick('当前空间', space.name)
    await admin.buttonByName(`编辑草稿 ${templateName}`)
    await admin.click(businessTabs, '工作项类型')
    await admin.click('button.config-type', '需求')
  }
  async function publishDraft(revision) {
    await admin.click('button', '发布预检')
    await admin.hasText('发布预检通过')
    await admin.click('button', '发布模板')
    await admin.click('button', '确认发布')
    await admin.hasText(`已发布「${templateName}」版本 ${revision}`)
  }
  await openTypeDraft()
  await configureRule(admin, 1, '应急流程', [['需要应急', '是'], ['需求类别', '产品']])
  await configureRule(admin, 2, '评审流程', [['需求类别', '产品']])
  await admin.click('button', '保存草稿')
  await admin.hasText('已保存草稿修订')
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
  const simulationDialog = '[role="dialog"][aria-labelledby]'
  await admin.click('button', '流程模拟')
  await admin.hasText('将使用工作流：评审流程')
  await admin.pick('需要应急', '是', false, '.mantine-Modal-content[role="dialog"]')
  await admin.hasText('将使用工作流：应急流程')
  await admin.click(`${simulationDialog} button`, '开始模拟')
  await admin.hasText('应急确认')
  await admin.buttonByName('关闭流程模拟')

  await publishDraft(1)
  const projectName = `需求受理 ${suffix}`
  await admin.click('button', '按此版本新建项目')
  await admin.field('项目名称', projectName)
  await admin.click('button', '建项预检')
  await admin.hasText('预检通过，可以创建项目。')
  await admin.click('button', '创建项目')
  await admin.waitFor(name => [...document.querySelectorAll('input')].some(input => input.value === name &&
    [...(input.labels ?? [])].some(label => label.innerText.trim() === '当前项目')), projectName)
  const project = (await api('GET', '/projects')).items.find(item => item.name === projectName)
  assert.equal(project?.templateRevision, 1)
  const projectPath = `/projects/${project.id}`
  const schema = await api('GET', `${projectPath}/record-schema`)
  assert.deepEqual(schema.types.find(item => item.id === 'request').workflowSelectionRules, rules)
  const form = await api('GET', `${projectPath}/record-types/request/create-form`)
  assert.deepEqual(form.workflowSelectionRules, rules)
  await api('PUT', `${projectPath}/members/${actors.memberA}`, { role: 'editor' })

  const editor = await page('memberA')
  await editor.navigate()
  await editor.pick('当前项目', projectName)
  async function beginItem(title) {
    await editor.click('button', '新建工作项')
    await editor.pick('工作项类型', '需求', false, dialog)
    await editor.field('名称', title, dialog)
  }
  async function createItem(title) {
    await editor.click(`${dialog} button`, '创建')
    await editor.buttonByName('关闭工作项详情')
    const candidate = (await api('GET', `${projectPath}/records`)).items.find(item => item.title === title)
    assert.ok(candidate)
    return api('GET', `${projectPath}/records/${candidate.id}`)
  }
  const autoTitle = '新产品应急请求'
  await beginItem(autoTitle)
  await editor.hasText('将使用工作流：评审流程')
  await editor.pick('需要应急', '是', false, dialog)
  await editor.hasText('将使用工作流：应急流程')
  await editor.pick('需求类别', '服务', false, dialog)
  await editor.hasText('将使用工作流：通用流程')
  await editor.pick('需求类别', '产品', false, dialog)
  await editor.hasText('将使用工作流：应急流程')
  const automatic = await createItem(autoTitle)
  assert.equal(automatic.workflowId, 'incident')
  const nodeState = await api('GET', `${projectPath}/records/${automatic.id}/node-flow`)
  assert.ok(nodeState.nodes.some(node => node.nodeId === 'confirm' && node.state === 'active'))

  const manualTitle = '指定通用流程的需求'
  await beginItem(manualTitle)
  await editor.hasText('将使用工作流：评审流程')
  await editor.pick('工作流', '通用流程', false, dialog)
  await editor.pick('任务模板', '流程预览工序', false, dialog)
  await editor.hasText('自动选择 · 评审流程')
  await editor.pick('需要应急', '否', false, dialog)
  await editor.hasText('自动选择 · 通用流程')
  const manual = await createItem(manualTitle)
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

  await openTypeDraft()
  await admin.buttonByName('上移 流程规则 2')
  await admin.click('button', '保存草稿')
  await admin.hasText('已保存草稿修订')
  const revised = await api('GET', draftPath)
  assert.deepEqual(revised.definition.types[0].workflowSelectionRules, rules.toReversed())
  await publishDraft(2)
  const next = { name: `新版需求受理 ${suffix}`, spaceId: space.id, templateId: template.id, templateRevision: 2 }
  const preview = await api('POST', '/projects:preview', next)
  const later = await api('POST', '/projects', { ...next, previewHash: preview.previewHash })
  const creation = { typeId: 'request', title: '双规则均命中的样例', values: { category: 'product', critical: true } }
  const [oldProjectRecord, newProjectRecord] = await Promise.all([
    api('POST', `${projectPath}/records`, creation), api('POST', `/projects/${later.id}/records`, creation),
  ])
  assert.equal(oldProjectRecord.workflowId, 'incident')
  assert.equal(newProjectRecord.workflowId, 'review')
  assert.equal((await api('GET', `${projectPath}/records/${automatic.id}`)).workflowId, 'incident')
  console.log('conditional workflows: authored ordered rules, exercised simulation, toggled automatic/manual creation, and verified atomic stale rejection and pinned versions')
}

async function configureRule(admin, index, workflow, conditions) {
  await admin.click('button', '添加流程规则')
  const group = `[aria-label="流程规则 ${index}"]`
  await admin.pick('目标工作流', workflow, false, group)
  for (const [position, [field, value]] of conditions.entries()) {
    if (position) await admin.click(`${group} button`, '添加流程条件')
    await admin.pick(`条件字段 ${position + 1}`, field, false, group)
    await admin.pick(`匹配值 ${position + 1}`, value, false, group)
  }
}
