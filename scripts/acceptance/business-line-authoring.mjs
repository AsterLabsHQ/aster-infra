import assert from 'node:assert/strict'
import { startPilot } from './harness.mjs'

const definitionTabs = '[aria-label="模板业务定义"] [role="tab"]'
const projectTabs = '[aria-label="模板项目配置"] [role="tab"]'
const formSection = '[aria-label="创建表单的业务线"]'
const pilot = await startPilot('business-line-authoring')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ suffix, api, page }) {
  const space = await api('POST', '/spaces', { name: '业务线配置空间 ' + suffix })
  await api('PUT', '/spaces/' + space.id + '/business-lines', {
    revision: 0, items: [
      { id: 'delivery', name: '交付', position: 0, active: true, routingKey: 'delivery' },
      { id: 'support', name: '维护', parentId: 'delivery', position: 0, active: true, routingKey: 'support' },
    ],
  })
  const request = {
    id: 'request', key: 'request', name: '需求', workflowIds: ['normal', 'review'], defaultWorkflowId: 'normal',
    roleIds: ['owner'], fieldBindings: [{ fieldId: 'priority' }, { fieldId: 'private', readRoleIds: ['owner'] }],
  }
  const workflow = (id, name) => ({
    id, key: id, name, initialStatusId: 'open',
    statuses: [{ id: 'open', name: '待处理', category: 'todo' }], transitions: [],
  })
  const definition = {
    types: [request],
    fields: [
      { id: 'priority', key: 'priority', name: '优先级', kind: 'select',
        options: [{ id: 'normal', label: '常规' }, { id: 'high', label: '高优' }] },
      { id: 'private', key: 'private', name: '内部审核开关', kind: 'boolean' },
    ],
    roles: [{ id: 'owner', key: 'owner', name: '负责人' }],
    workflows: [workflow('normal', '常规受理'), workflow('review', '交付复核')],
  }
  const admin = await page('admin')

  const templateName = '业务线配置模板 ' + suffix
  const template = await api('POST', '/templates', {
    name: templateName, spaceId: space.id, draftOnly: true,
  })
  const draftPath = '/templates/' + template.id + '/draft'
  const emptyTemplate = await api('GET', draftPath)
  await api('PUT', draftPath, {
    name: templateName, draftRevision: emptyTemplate.draftRevision, definition: { ...emptyTemplate.definition, ...definition },
  })
  await admin.navigate()
  await admin.click('main button', '配置项目模板')
  await admin.pick('当前空间', space.name)
  await admin.buttonByName('编辑草稿 ' + templateName)
  await admin.click(definitionTabs, '工作项类型')
  await admin.click('button.config-type', '需求')
  await admin.pick('业务线创建方式', '可选填写', false, formSection)
  await admin.field('默认业务线路由键', '中文', formSection)
  await admin.hasText('仅可使用英文字母、数字、点、下划线和连字符。')
  await admin.field('默认业务线路由键', 'delivery', formSection)
  await admin.click(formSection + ' button', '添加业务线必填条件')
  await admin.pick('匹配值 1', '高优', false, formSection)
  await admin.waitFor((scope) => {
    const input = [...document.querySelectorAll(scope + ' input')].find((item) =>
      [...(item.labels ?? [])].some((label) => label.innerText.trim() === '条件字段 1'))
    if (!input || input.value !== '优先级') return false
    input.click()
    const list = document.getElementById(input.getAttribute('aria-controls'))
    if (!list || ![...list.querySelectorAll('[role="option"]')].some((option) => option.getClientRects().length)) return false
    const hidden = [...list.querySelectorAll('[role="option"]')].some((option) => option.textContent.trim() === '内部审核开关')
    input.blur()
    return !hidden
  }, formSection)

  await admin.click('button', '添加流程规则')
  const workflowRule = '[aria-label="流程规则 1"]'
  await admin.pick('目标工作流', '交付复核', false, workflowRule)
  await admin.field('匹配业务线路由键', 'delivery', workflowRule)
  await admin.buttonByName('移除流程条件 1')
  await admin.click('button', '添加人员规则')
  const personRule = '[aria-label="人员规则 1"]'
  await admin.field('项目人员映射键', 'delivery-owner', personRule)
  await admin.field('匹配业务线路由键', 'delivery', personRule)

  await admin.click(definitionTabs, '字段管理')
  await admin.click('button.config-type', '优先级')
  await admin.waitFor(() => document.querySelector('button[aria-label="移除选项 高优"]')?.disabled)

  await admin.click('[aria-label="模板配置"] [role="tab"]', '项目配置')
  await admin.click(projectTabs, '共享视图', true)
  await admin.click('button', '添加共享视图')
  await admin.field('视图名称', '交付覆盖')
  const view = '[aria-label="共享视图 交付覆盖"]'
  await admin.field('业务线筛选路由键', 'delivery', view)
  await admin.evaluate((view) => {
    const input = [...document.querySelectorAll(view + ' input')].find((item) =>
      [...(item.labels ?? [])].some((label) => label.innerText.trim() === '业务线筛选路由键'))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  }, view)
  await admin.click(view + ' label', '包含下级业务线')
  await admin.click(view + ' label', '包含无业务线工作项')
  await admin.click('button', '保存草稿')
  await admin.hasText('已保存草稿修订')
  const authored = await api('GET', draftPath)
  const type = authored.definition.types[0]
  assert.deepEqual(type.businessLineForm, { createMode: 'optional', defaultRoutingKey: 'delivery', requiredWhen: { fieldId: 'priority', equals: 'high' } })
  assert.deepEqual(type.workflowSelectionRules.map(({ workflowId, businessLineKey, conditions }) =>
    [workflowId, businessLineKey, conditions]), [['review', 'delivery', []]])
  assert.deepEqual(type.roleDefaultRules.map(({ roleId, bindingKey, businessLineKey }) =>
    [roleId, bindingKey, businessLineKey]), [['owner', 'delivery-owner', 'delivery']])
  const filter = { routingKeys: ['delivery'], includeDescendants: true, includeUnassigned: true }
  assert.deepEqual(authored.sharedViews[0].businessLineFilter, filter)

  await admin.click('button', '发布预检')
  await admin.hasText('发布预检通过')
  await admin.click('button', '发布模板')
  await admin.click('button', '确认发布')
  await admin.hasText('已发布「' + templateName + '」版本 1')
  const configuration = { name: '从配置模板建项 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: 1 }
  const preview = await api('POST', '/projects:preview', configuration)
  const project = await api('POST', '/projects', { ...configuration, previewHash: preview.previewHash })
  const savedViews = await api('GET', '/projects/' + project.id + '/views')
  assert.deepEqual(savedViews.items.find(({ name }) => name === '交付覆盖')?.businessLineFilter, filter)
  console.log('business line authoring: verified template controls, protected field references and portable shared views')
}
