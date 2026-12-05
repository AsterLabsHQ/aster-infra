import assert from 'node:assert/strict'
import { startPilot } from './harness.mjs'

const pilot = await startPilot('shared-plan-draft')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ suffix, api, page, actors }) {
  const space = await api('POST', '/spaces', { name: '共享草稿空间 ' + suffix })
  const name = '共享草稿模板 ' + suffix
  const template = await api('POST', '/templates', { spaceId: space.id, name, draftOnly: true })
  const draftPath = `/templates/${template.id}/draft`
  const blank = await api('GET', draftPath)
  const type = (id, name, extra) => ({ id, key: id, name, workflowIds: [], fieldBindings: [], roleIds: [], ...extra })
  await api('PUT', draftPath, { draftRevision: blank.draftRevision, name, definition: {
    ...blank.definition,
    types: [type('delivery', '交付', { workflowIds: ['flow'], defaultWorkflowId: 'flow', roleIds: ['lead', 'operator'],
      fieldBindings: [{ fieldId: 'delivery-note' }] }),
      type('task', '交付任务', { isTask: true, fieldBindings: [{ fieldId: 'delivery-note' }] }),
      type('evidence', '证据工作项', {})],
    fields: [{ id: 'delivery-note', key: 'delivery_note', name: '交付说明', kind: 'text' }],
    relations: [{ id: 'evidence-link', name: '交付证据', reverseName: '来源任务', sourceTypeId: 'task', targetTypeId: 'evidence', sourceMax: 2, targetMax: 1 }],
    roles: [{ id: 'lead', key: 'lead', name: '交付负责人' }, { id: 'operator', key: 'operator', name: '交付执行者' }],
    workflows: [{ id: 'flow', key: 'flow', name: '交付草稿流程', initialStatusId: 'todo', transitions: [], statuses: [
      { id: 'todo', name: '待处理', category: 'todo' }, { id: 'active', name: '进行中', category: 'in_progress' },
      { id: 'done', name: '已完成', category: 'done' },
    ], nodeFlow: { startNodeId: 'prepare', inProgressStatusId: 'active', completedStatusId: 'done', nodes: [
      { id: 'prepare', name: '准备节点', completion: 'any', roleIds: ['lead'] },
      { id: 'build', name: '开发节点', completion: 'any', roleIds: ['operator'] },
    ], edges: [{ from: 'prepare', to: 'build' }] } }],
  } })

  const admin = await page('admin')
  await admin.navigate()
  await admin.click('main button', '配置项目模板')
  await admin.pick('当前空间', space.name)
  await admin.buttonByName(`编辑草稿 ${name}`)
  await admin.click('[aria-label="模板配置"] [role="tab"]', '业务定义')
  await admin.click('[aria-label="模板业务定义"] [role="tab"]', '工作项类型')
  await admin.click('button.config-type', '交付任务')
  const deliverables = '[aria-label="计划表交付物配置"]'
  await admin.pick('交付物字段', '交付说明', false, deliverables)
  await admin.pick('交付物工作项关系', '交付证据', false, deliverables)
  await admin.click('[aria-label="模板业务定义"] [role="tab"]', '工作流管理')
  await admin.click('button.config-type', '交付草稿流程')
  await admin.buttonByName('编辑节点 准备节点')
  const nodeEditor = '[aria-label="节点设置 · 准备节点"]'
  await admin.pick('交付物字段', '交付说明', false, `${nodeEditor} ${deliverables}`)
  await admin.click(`${nodeEditor} label`, '设为里程碑节点')
  await admin.waitFor((selector) => document.querySelector(selector) === null, `${nodeEditor} ${deliverables}`)
  await admin.click(`${nodeEditor} label`, '设为里程碑节点')
  const permissions = '[aria-label="计划表草稿权限"]'
  await admin.click(permissions + ' label', '按流程角色授权')
  await admin.pick('可编辑草稿的角色', '交付执行者', false, permissions)
  await admin.pick('可发布计划表的角色', '交付负责人', false, permissions)
  await admin.click('button', '保存草稿')
  await admin.hasText('已保存草稿修订')
  const authored = await api('GET', draftPath)
  assert.deepEqual(authored.definition.types.find(({ id }) => id === 'task').planDeliverables, {
    fieldIds: ['delivery-note'], relations: [{ relationId: 'evidence-link', direction: 'outbound' }],
  })
  assert.equal(authored.definition.workflows[0].nodeFlow.nodes.find(({ id }) => id === 'prepare').planDeliverables, undefined)
  assert.deepEqual(authored.definition.workflows[0].nodeFlow.planDraftPermissions, {
    editRoleIds: ['operator'], publishRoleIds: ['lead'],
  })
  const release = await api('POST', draftPath + ':publish', { draftRevision: authored.draftRevision })
  const input = { name: '共享草稿项目 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: release.revision }
  const projectPreview = await api('POST', '/projects:preview', input)
  const project = await api('POST', '/projects', { ...input, previewHash: projectPreview.previewHash })
  const path = `/projects/${project.id}`
  for (const member of [actors.memberA, actors.memberB]) await api('PUT', `${path}/members/${member}`, { role: 'editor' })
  const root = await api('POST', `${path}/records`, { typeId: 'delivery', title: '交付计划',
    roleAssignments: { lead: [actors.memberB], operator: [actors.memberA] } })
  const child = await api('POST', `${path}/records`, { ownerId: root.id, title: '交付材料', typeId: 'task' })
  const evidence = await api('POST', `${path}/records`, { title: '证据工作项 A', typeId: 'evidence' })
  const member = (await api('GET', `${path}/members`)).items.find(({ id }) => id === actors.memberA)
  assert.ok(member)
  const planPath = `${path}/records/${root.id}/plan`
  const range = (startDate) => ({ startDate, dueDate: startDate })
  await api('PUT', planPath, { recordRevision: root.revision, revision: 0, milestones: [], nodeSchedules: [
    { nodeId: 'prepare', schedule: range('2027-01-11') }, { nodeId: 'build', schedule: range('2027-01-12') },
  ] })
  const online = await api('GET', planPath)
  const panel = 'section[aria-label="计划表共享草稿"]'
  const previewTable = '[aria-label="草稿发布预览"]'

  async function openDraft(actor) {
    const browser = await page(actor)
    await browser.navigate()
    await browser.pick('当前项目', project.name)
    await browser.click('button.record-name', root.title)
    await browser.click('label', '计划表')
    await browser.click('button', '共享草稿')
    return browser
  }

  const editor = await openDraft('memberA')
  await editor.hasText('发布由有发布权限的成员提交。')
  await editor.pick('草稿活动', '准备节点 · 节点', false, panel)
  await editor.field('草稿开始日期', '2027-01-13', panel)
  await editor.field('草稿截止日期', '2027-01-13', panel)
  await editor.click(panel + ' button', '保存活动到草稿')
  await editor.hasText('日期 2027-01-11 → 2027-01-13')
  await editor.pick('草稿活动', '交付材料 · 任务', false, panel)
  await editor.field('草稿预估工时（分钟）', '0', panel)
  await editor.pick('草稿负责人', member.name, false, panel)
  await editor.pick('草稿前置活动', '准备节点', false, panel)
  await editor.click(panel + ' button', '添加草稿依赖')
  await editor.field('交付说明', '待发布的交付说明', panel)
  await editor.pick('交付物关联 · 交付证据', evidence.title, false, panel)
  await editor.click(panel + ' button', '保存活动到草稿')
  await editor.hasText('预估 未设置 → 0 分钟')
  await editor.hasText(`交付证据 无 → ${evidence.title}`)
  assert.deepEqual(await api('GET', planPath), online)
  assert.deepEqual((await api('GET', `${path}/records/${child.id}/links`)).items, [])
  await editor.click(panel + ' button', '预览草稿变更')
  await editor.waitFor((selector) => !!document.querySelector(selector)?.textContent?.includes('交付材料'), previewTable)
  assert.equal(await editor.evaluate((selector) => [...document.querySelectorAll(selector + ' button')]
    .some((button) => button.textContent.trim() === '发布计划表'), panel), false)

  const publisher = await openDraft('memberB')
  await publisher.hasText('日期 2027-01-11 → 2027-01-13')
  await publisher.hasText('预估 未设置 → 0 分钟')
  await publisher.hasText('待发布的交付说明')
  await publisher.hasText(`交付证据 无 → ${evidence.title}`)
  await publisher.pick('发布方式', '联动正排', false, panel)
  await publisher.click(panel + ' button', '预览草稿变更')
  await publisher.waitFor((selector) => [...document.querySelectorAll(selector + ' tbody tr')].some((row) =>
    row.textContent.includes('开发节点') && row.textContent.includes('2027-01-14')), previewTable)
  await publisher.waitFor((selector) => [...document.querySelectorAll(selector + ' tbody tr')].some((row) =>
    row.textContent.includes('交付材料') && row.textContent.includes('2027-01-14')), previewTable)
  await publisher.click(panel + ' button', '发布计划表')
  await publisher.hasText('已发布计划表。')
  const updated = await api('GET', planPath)
  assert.deepEqual(updated.rows.find(({ nodeId }) => nodeId === 'prepare').schedule, range('2027-01-13'))
  assert.deepEqual(updated.rows.find(({ nodeId }) => nodeId === 'build').schedule, range('2027-01-14'))
  const publishedTask = updated.rows.find(({ recordId, kind }) => recordId === child.id && kind === 'task')
  assert.deepEqual(publishedTask.schedule, { ...range('2027-01-14'), estimateMinutes: 0 })
  assert.deepEqual(publishedTask.assigneeIds, [actors.memberA])
  assert.equal(publishedTask.activityDependencies[0].predecessorId, `node:${root.id}:prepare`)
  assert.equal((await api('GET', `${path}/records/${child.id}`)).values['delivery-note'], '待发布的交付说明')
  assert.deepEqual((await api('GET', `${path}/records/${child.id}/links`)).items.map(({ record }) => record.id), [evidence.id])
  const linkedEvidence = await api('GET', `${path}/records/${evidence.id}`)
  assert.equal(linkedEvidence.revision, evidence.revision)
  assert.equal(linkedEvidence.status, evidence.status)
  await editor.click(panel + ' button', '刷新共享草稿')
  await editor.hasText('共享草稿暂无待发布改动。')

  await editor.pick('草稿活动', '交付材料 · 任务', false, panel)
  await editor.field('草稿计划工期（工作日）', '4', panel)
  await editor.click(panel + ' button', '保存活动到草稿')
  await editor.hasText('工期 使用默认值 → 4 个工作日')
  await editor.click(panel + ' button', '重置草稿')
  await editor.click(panel + ' button', '确认重置草稿')
  await editor.hasText('已重置共享草稿。')
  assert.deepEqual(await api('GET', planPath), updated)
  const currentTask = updated.rows.find(({ recordId, kind }) => recordId === child.id && kind === 'task')
  await api('PATCH', `${path}/records/${child.id}`, { revision: currentTask.recordRevision, schedule: { ...currentTask.schedule, estimateMinutes: 12 } })
  await editor.click(panel + ' button', '刷新共享草稿')
  await editor.waitFor((selector) => [...document.querySelectorAll(selector + ' input')].some((input) =>
    input.value === '12' && [...(input.labels ?? [])].some((label) => label.innerText.trim() === '草稿预估工时（分钟）')), panel)
  admin.assertHealthy()
  editor.assertHealthy()
  publisher.assertHealthy()
  console.log('shared plan draft: role gates, assignees, staged dependencies, deliverable fields and linked work items, publish and refresh')
}
