import assert from 'node:assert/strict'
import { startPilot } from './harness.mjs'

const pilot = await startPilot('template-date-rules')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ suffix, api, page, actors }) {
  const space = await api('POST', '/spaces', { name: '模板排期空间 ' + suffix })
  const name = '交付排期模板 ' + suffix
  const template = await api('POST', '/templates', { spaceId: space.id, name, draftOnly: true })
  const draftPath = `/templates/${template.id}/draft`
  const blank = await api('GET', draftPath)
  const type = (id, name, extra) => ({ id, key: id, name, workflowIds: [], fieldBindings: [], roleIds: [], ...extra })
  await api('PUT', draftPath, { draftRevision: blank.draftRevision, name, definition: {
    ...blank.definition,
    types: [type('delivery', '交付', { workflowIds: ['flow'], defaultWorkflowId: 'flow', roleIds: ['lead'] }),
      type('task', '交付任务', { isTask: true })],
    roles: [{ id: 'lead', key: 'lead', name: '交付负责人' }],
    workflows: [{ id: 'flow', key: 'flow', name: '交付流程', initialStatusId: 'todo', transitions: [], statuses: [
      { id: 'todo', name: '待处理', category: 'todo' }, { id: 'active', name: '进行中', category: 'in_progress' },
      { id: 'done', name: '已完成', category: 'done' },
    ], nodeFlow: { startNodeId: 'prepare', inProgressStatusId: 'active', completedStatusId: 'done',
      nodes: [{ id: 'prepare', name: '准备节点', completion: 'any', roleIds: ['lead'] }], edges: [] } }],
  }, taskTemplates: [{ id: 'delivery-tasks', name: '交付任务模板', parentTypeId: 'delivery', parentWorkflowId: 'flow', defaultOnCreate: true,
    items: [{ id: 'proof', title: '准备材料', typeId: 'task', durationWorkdays: 2, estimateMinutes: 0 }] }] })

  const admin = await page('admin')
  await admin.navigate()
  await admin.click('main button', '配置项目模板')
  await admin.pick('当前空间', space.name)
  await admin.buttonByName(`编辑草稿 ${name}`)
  await admin.click('[aria-label="模板配置"] [role="tab"]', '项目配置')
  await admin.click('[aria-label="模板项目配置"] [role="tab"]', '任务模板', true)
  const card = '[role="group"][aria-label="任务模板 交付任务模板"]'
  await admin.click(card + ' button', '模板日期规则')
  await admin.pick('参考活动', '节点 · 准备节点', false, card)
  await admin.pick('目标活动', '子任务 · 准备材料', false, card)
  await admin.click(card + ' button', '添加日期规则')
  await admin.click('button', '保存草稿')
  await admin.hasText('已保存草稿修订')
  const authored = await api('GET', draftPath)
  assert.deepEqual(authored.configuration.taskTemplates[0].scheduleRules, [{
    source: { nodeId: 'prepare' }, sourceDate: 'finish', target: { taskItemId: 'proof' }, targetDate: 'start', offsetWorkdays: 0,
  }])
  const release = await api('POST', draftPath + ':publish', { draftRevision: authored.draftRevision })
  const input = { name: '模板排期项目 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: release.revision }
  const projectPreview = await api('POST', '/projects:preview', input)
  const project = await api('POST', '/projects', { ...input, previewHash: projectPreview.previewHash })
  const projectPath = `/projects/${project.id}`
  await api('PUT', `${projectPath}/members/${actors.memberA}`, { role: 'editor' })
  const root = await api('POST', `${projectPath}/records`, { typeId: 'delivery', title: '交付计划', roleAssignments: { lead: [actors.memberA] } })
  const taskID = root.taskTemplateApplication.taskIds[0]
  const planPath = `${projectPath}/records/${root.id}/plan`
  const getPlan = () => api('GET', planPath)
  const node = `node:${root.id}:prepare`
  const row = `record:${taskID}`
  const taskRow = (plan) => plan.rows.find(({ id }) => id === row)

  const initial = await getPlan()
  assert.deepEqual(initial.dateRules, [{ sourceRowId: node, sourceDate: 'finish', targetRowId: row, targetDate: 'start', offsetWorkdays: 0 }])
  assert.equal(taskRow(initial).baseDurationWorkdays, 2)
  assert.deepEqual(taskRow(initial).schedule, { estimateMinutes: 0 })

  const editor = await page('memberA')
  await editor.navigate()
  await editor.pick('当前项目', project.name)
  await editor.click('button.record-name', root.title)
  await editor.click('label', '计划表')
  await editor.buttonByName('联动调整排期 准备材料')
  const form = 'form[aria-label="调整活动排期"]'
  await editor.field('工期（工作日）', '3', form)
  await editor.click(form + ' label', '保存为计划工期')
  await editor.click(form + ' button', '预览排期')
  await editor.hasText('将更新 1 项活动的计划工期或日期。')
  await editor.click(form + ' button', '应用排期')
  await editor.hasText('已应用排期。')
  const saved = await getPlan()
  assert.equal(taskRow(saved).plannedDurationWorkdays, 3)
  assert.equal(taskRow(saved).baseDurationWorkdays, 2)
  assert.deepEqual(taskRow(saved).schedule, { estimateMinutes: 0 })
  await editor.click('button', '撤回排期')
  await editor.hasText('已撤回排期。')
  assert.equal(taskRow(await getPlan()).plannedDurationWorkdays, undefined)
  editor.assertHealthy()
  admin.assertHealthy()
  console.log('template date rules: author, publish, generate defaults, save independent planned duration and undo')
}
