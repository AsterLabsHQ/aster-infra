import assert from 'node:assert/strict'
import { startPilot } from './harness.mjs'

const pilot = await startPilot('automation-status-transition')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ suffix, api, page }) {
  const space = await api('POST', '/spaces', { name: '状态流转空间 ' + suffix })
  const templateName = '流转规则模板 ' + suffix
  const template = await api('POST', '/templates', {
    spaceId: space.id, name: templateName, draftOnly: true,
  })
  const draftPath = `/templates/${template.id}/draft`
  const blank = await api('GET', draftPath)
  await api('PUT', draftPath, {
    name: templateName, draftRevision: blank.draftRevision,
    definition: {
      ...blank.definition,
      types: [{ id: 'issue', key: 'issue', name: '待派发事项', workflowIds: ['dispatch-flow', 'alternate-flow'], defaultWorkflowId: 'dispatch-flow',
        roleIds: ['owner'], fieldBindings: [] }],
      roles: [{ id: 'owner', key: 'owner', name: '负责人' }],
      workflows: [{ id: 'dispatch-flow', key: 'dispatch-flow', name: '事项派发流程', initialStatusId: 'queued', statuses: [
        { id: 'queued', name: '待派发', category: 'todo' }, { id: 'active', name: '已派发', category: 'in_progress' },
        { id: 'done', name: '已结束', category: 'done' },
      ], transitions: [{ from: 'queued', to: 'active' }, { from: 'queued', to: 'done', roleIds: ['owner'] },
        { from: 'active', to: 'done' }] }, { id: 'alternate-flow', key: 'alternate-flow', name: '其他事项流程', initialStatusId: 'queued', statuses: [
        { id: 'queued', name: '待另一组确认', category: 'todo' }, { id: 'done', name: '另一组已确认', category: 'done' },
      ], transitions: [{ from: 'queued', to: 'done' }] }],
    },
  })

  const admin = await page('admin')
  await admin.navigate()
  await admin.click('main button', '配置项目模板')
  await admin.pick('当前空间', space.name)
  await admin.buttonByName('编辑草稿 ' + templateName)
  await admin.click('[aria-label="模板配置"] [role="tab"]', '项目配置')
  await admin.click('[aria-label="模板项目配置"] [role="tab"]', '自动化规则', true)
  await admin.click('button', '添加自动化规则')
  const ruleName = '创建事项后自动派发'
  await admin.field('规则名称', ruleName)
  await admin.pick('动作', '流转当前工作项状态')
  await admin.pick('动作工作流', '事项派发流程')
  await admin.pick('来源状态', '待派发')
  await admin.pick('流转目标状态', '已派发')
  await admin.click('button', '保存草稿')
  await admin.hasText('已保存草稿修订')
  const saved = await api('GET', draftPath)
  const preset = saved.configuration.automationTemplates.find(({ name }) => name === ruleName)
  assert.deepEqual(preset.action, { kind: 'transition_status', workflowId: 'dispatch-flow', fromStatusId: 'queued', toStatusId: 'active' })
  const release = await api('POST', draftPath + ':publish', { draftRevision: saved.draftRevision })

  const input = { name: '自动派发项目 ' + suffix, spaceId: space.id, templateId: template.id,
    templateRevision: release.revision, templateParts: ['automationTemplates'] }
  const proposed = await api('POST', '/projects:preview', input)
  const project = await api('POST', '/projects', { ...input, previewHash: proposed.previewHash })
  const root = `/projects/${project.id}`
  const rules = root + '/automation-rules'
  const records = root + '/records'
  const fixture = await api('POST', records, { typeId: 'issue', title: '启用前创建的试算事项' })
  const history = await api('GET', `${records}/${fixture.id}/history`)
  const creation = history.items.find(({ type }) => type === 'work_item.created')
  assert.ok(creation)

  const appName = '事项派发应用 ' + suffix
  const scopes = ['events:read', 'work_items:read', 'work_items:write']
  const app = await api('POST', '/applications', { name: appName, visibility: 'private', scopes })
  const { installation } = await api('POST', '/application-installations', { applicationId: app.id, scopes })
  await api('PUT', `/application-installations/${installation.id}/projects/${project.id}`, { role: 'editor' })

  const workbench = await page('admin')
  await workbench.navigate()
  await workbench.pick('当前项目', project.name)
  await workbench.click('aside button', '项目设置')
  await workbench.click('button.config-type', '自动化')
  const presetCard = `[role="group"][aria-label="模板规则 ${ruleName}"]`
  await workbench.pick('执行应用', appName, false, presetCard)
  await workbench.click(presetCard + ' button', '启用规则')
  await workbench.hasText('已启用规则 ' + ruleName)
  const rule = (await api('GET', rules)).items.find(({ name }) => name === ruleName)
  assert.deepEqual(rule.action, preset.action)
  const card = `[role="group"][aria-label="项目规则 ${ruleName}"]`
  await workbench.click(card + ' button', '运行记录')
  await workbench.field('项目事件 ID', creation.id)
  await workbench.click('button', '试算')
  await workbench.hasText('符合执行条件')
  const unmodified = await api('GET', `${records}/${fixture.id}`)
  assert.deepEqual([unmodified.status, unmodified.revision], ['queued', fixture.revision])
  await workbench.buttonByName('关闭运行记录')

  const live = await api('POST', records, { typeId: 'issue', title: '启用后创建的派发事项' })
  const deadline = Date.now() + 15_000
  let receipt
  while (Date.now() < deadline) {
    receipt = (await api('GET', `${rules}/${rule.id}/runs`)).items.find(({ sourceRecordId }) => sourceRecordId === live.id)
    if (receipt) break
    await new Promise(resolve => setTimeout(resolve, 350))
  }
  assert.equal(receipt?.status, 'succeeded', JSON.stringify(receipt))
  const completed = await api('GET', `${records}/${live.id}`)
  assert.deepEqual([completed.status, completed.revision], ['active', live.revision + 1])
  const transitions = (await api('GET', `${records}/${live.id}/history`)).items.filter(({ type }) => type === 'work_item.status_changed')
  assert.equal(transitions.length, 1)
  await workbench.click(card + ' button', '运行记录')
  await workbench.hasText('已完成')
  await workbench.buttonByName('关闭运行记录')

  await workbench.click('button', '新建规则')
  const manual = '项目内配置的办结规则'
  await workbench.field('规则名称', manual)
  await workbench.pick('触发事件', '工作项状态变化')
  await workbench.pick('动作', '流转当前工作项状态')
  await workbench.pick('动作工作流', '事项派发流程')
  await workbench.pick('来源状态', '已派发')
  await workbench.pick('流转目标状态', '已结束')
  await workbench.pick('触发目标状态', '待派发')
  await workbench.hasText('触发条件与动作的流程或来源状态不一致。')
  await workbench.waitFor(() => [...document.querySelectorAll('button')].some((button) => button.textContent.trim() === '保存规则' && button.disabled))
  await workbench.pick('触发目标状态', '已派发')
  await workbench.click('section[aria-label="新建自动化规则"] label', '启用规则')
  await workbench.click('button', '保存规则')
  await workbench.hasText('已保存规则 ' + manual)
  const projectRule = (await api('GET', rules)).items.find(({ name }) => name === manual)
  assert.equal(projectRule.enabled, false)
  assert.equal(projectRule.trigger.statusId, 'active')
  assert.deepEqual(projectRule.action, { kind: 'transition_status', workflowId: 'dispatch-flow', fromStatusId: 'active', toStatusId: 'done' })
  admin.assertHealthy()
  workbench.assertHealthy()
  console.log('automation status transition: template authoring, application activation, read-only preview, and live guarded transition')
}
