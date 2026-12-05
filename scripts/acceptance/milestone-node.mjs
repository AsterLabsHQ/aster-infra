import assert from 'node:assert/strict'
import { startPilot } from './harness.mjs'

const pilot = await startPilot('milestone-node')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ api, page, actors, suffix }) {
  const space = await api('POST', '/spaces', { name: '里程碑节点空间 ' + suffix })
  const name = '发布里程碑模板 ' + suffix
  const template = await api('POST', '/templates', { spaceId: space.id, name, draftOnly: true })
  const draftPath = `/templates/${template.id}/draft`
  const blank = await api('GET', draftPath)
  const kind = (id, title, extras) => ({ id, key: id, name: title, roleIds: [], workflowIds: [], fieldBindings: [], ...extras })
  await api('PUT', draftPath, { draftRevision: blank.draftRevision, name, definition: {
    ...blank.definition,
    types: [kind('delivery', '版本交付', { roleIds: ['lead'], workflowIds: ['flow'], defaultWorkflowId: 'flow' }),
      kind('task', '交付任务', { isTask: true })],
    roles: [{ id: 'lead', key: 'lead', name: '交付负责人' }],
    workflows: [{ id: 'flow', key: 'flow', name: '发布评审流程', initialStatusId: 'todo', transitions: [], statuses: [
      { id: 'todo', name: '待处理', category: 'todo' }, { id: 'active', name: '进行中', category: 'in_progress' },
      { id: 'done', name: '已完成', category: 'done' },
    ], nodeFlow: { startNodeId: 'review', inProgressStatusId: 'active', completedStatusId: 'done',
      nodes: [{ id: 'review', name: '发布评审', completion: 'any', roleIds: ['lead'],
        defaultScheduleMode: 'per_person', baseDurationWorkdays: 2 }], edges: [] } }],
  } })
  const admin = await page('admin')
  await admin.navigate()
  await admin.click('aside button', '项目模板')
  await admin.pick('当前空间', space.name)
  await admin.buttonByName('编辑草稿 ' + name)
  await admin.click('[aria-label="模板配置"] [role="tab"]', '业务定义')
  await admin.click('[aria-label="模板业务定义"] [role="tab"]', '工作流管理')
  await admin.click('button.config-type', '发布评审流程')
  await admin.buttonByName('编辑节点 发布评审')
  const nodeEditor = '[aria-label="节点设置 · 发布评审"]'
  await admin.click(`${nodeEditor} label`, '设为里程碑节点')
  await admin.waitFor((selector) => {
    const editor = document.querySelector(selector)
    return editor && ![...editor.querySelectorAll('label')].some(({ textContent }) =>
      ['基准工期（工作日）', '默认排期方式'].includes(textContent.trim()))
  }, nodeEditor)
  await admin.click('button', '保存草稿')
  await admin.hasText('已保存草稿修订')
  const authored = await api('GET', draftPath)
  const node = authored.definition.workflows[0].nodeFlow.nodes[0]
  assert.equal(node.milestone, true)
  assert.equal(node.baseDurationWorkdays, undefined)
  assert.equal(node.defaultScheduleMode, undefined)
  await admin.click('button', '发布预检')
  await admin.hasText('发布预检通过')
  await admin.click('button', '发布模板')
  await admin.click('button', '确认发布')
  await admin.hasText('已发布「' + name + '」版本 1')

  const input = { name: '发布里程碑交付 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: 1 }
  const projectPreview = await api('POST', '/projects:preview', input)
  const project = await api('POST', '/projects', { ...input, previewHash: projectPreview.previewHash })
  const projectPath = `/projects/${project.id}`
  await api('PUT', `${projectPath}/members/${actors.memberA}`, { role: 'editor' })
  const root = await api('POST', `${projectPath}/records`, { typeId: 'delivery', title: '版本交付评审',
    roleAssignments: { lead: [actors.memberA] } })
  const path = `${projectPath}/records/${root.id}`
  const plan = () => api('GET', `${path}/plan`)
  const milestones = [{ id: 'notice', title: '旧日期标记', date: '2026-12-14' }]
  await api('PUT', `${path}/plan`, { recordRevision: root.revision, revision: 0, milestones, nodeSchedules: [] })
  const task = await api('POST', `${projectPath}/records`, {
    typeId: 'task', title: '发布材料核对', ownerId: root.id, ownerNodeId: 'review',
    schedule: { startDate: '2026-12-09', dueDate: '2026-12-11' },
  })

  const editor = await page('memberA')
  await editor.navigate()
  await editor.pick('当前项目', project.name)
  await editor.click('button.record-name', root.title)
  await editor.click('label', '节点流程')
  await editor.buttonByName('节点任务 发布评审')
  const dialog = '.mantine-Modal-content[role="dialog"]'
  await editor.hasText(task.title)
  await editor.buttonByName('关闭节点任务', dialog)
  assert.equal(await editor.evaluate(() => Boolean(document.querySelector('button[aria-label="节点排期 发布评审"]'))), false)
  await editor.buttonByName('查看里程碑计划 发布评审')
  await editor.hasText('里程碑节点')
  await editor.hasText(milestones[0].title)
  const batchForm = 'form[aria-label="联动排期"]'
  await editor.click('button', '联动排期')
  await editor.hasText('请先返回计划表，为里程碑节点填写截止日期。')
  await editor.click(`${batchForm} button`, '返回计划表')
  await editor.click('button', '编辑计划')
  const deadlineGroup = '[aria-label="里程碑节点 发布评审"]'
  const editPlan = 'form[aria-label="编辑工作项计划"]'
  await editor.waitFor((selector) => {
    const group = document.querySelector(selector)
    if (!group) return false
    const [field, ...other] = group.querySelectorAll('input')
    return field?.type === 'date' && !field.readOnly && other.length === 0 &&
      [...field.labels].some((label) => label.textContent.trim() === '截止日期')
  }, deadlineGroup)
  await editor.field('截止日期', '2026-12-10', deadlineGroup)
  await editor.click(`${editPlan} button`, '保存计划')
  await editor.waitFor(() => [...document.querySelectorAll('[aria-label="工作项计划表"] [role="alert"]')]
    .some((alert) => alert.textContent.includes('里程碑') && !alert.textContent.includes('放弃修改并刷新')))
  assert.equal((await plan()).settings.nodeSchedules.length, 0)
  await editor.field('截止日期', '2026-12-11', deadlineGroup)
  await editor.click(`${editPlan} button`, '保存计划')
  await editor.hasText('已保存计划。')
  const saved = await plan()
  assert.deepEqual(saved.settings.nodeSchedules, [{ nodeId: 'review', schedule: { dueDate: '2026-12-11' } }])
  assert.deepEqual(saved.settings.milestones, milestones)
  assert.equal(saved.rows.find(({ nodeId }) => nodeId === 'review').isMilestone, true)

  await editor.click('button', '联动排期')
  const nodeRow = `${batchForm} [data-plan-schedule-row="node:${root.id}:review"]`
  await editor.waitFor((selector) => {
    const row = document.querySelector(selector)
    return row?.textContent.includes('固定截止日期') && !row.querySelector('input')
  }, nodeRow)
  await editor.field('排期基准日期', '2026-12-07', batchForm)
  await editor.click(`${batchForm} button`, '预览排期')
  await editor.waitFor((selector) => {
    const row = document.querySelector(selector)
    return row?.textContent.includes('固定截止日期') && row.lastElementChild?.textContent.includes('2026-12-11')
  }, nodeRow)
  admin.assertHealthy()
  editor.assertHealthy()
  console.log('milestone nodes: template publication, due-only plan, owned task guard and separate timeline marker')
}
