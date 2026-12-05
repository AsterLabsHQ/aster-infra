import assert from 'node:assert/strict'
import { startPilot } from './harness.mjs'

const dialog = '[role="dialog"]'
const pilot = await startPilot('business-line-forms')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ suffix, api, actors, page }) {
  const space = await api('POST', '/spaces', { name: '表单业务线空间 ' + suffix })
  const directoryPath = '/spaces/' + space.id + '/business-lines'
  const lines = [
    { id: 'delivery', name: '交付', position: 0, active: true },
    { id: 'research', name: '需求调研', parentId: 'delivery', position: 0, active: true, routingKey: 'review' },
    { id: 'internal', name: '内务', position: 1, active: true },
  ]
  const directory = await api('PUT', directoryPath, { revision: 0, items: lines })
  const name = '业务线创建模板 ' + suffix
  const template = await api('POST', '/templates', {
    name, spaceId: space.id, draftOnly: true,
  })
  const draftPath = '/templates/' + template.id + '/draft'
  const blank = await api('GET', draftPath)
  const workflow = (id, label) => ({
    id, key: id, name: label, initialStatusId: 'open', transitions: [],
    statuses: [{ id: 'open', name: '待处理', category: 'todo' }],
  })
  const type = (id, label, businessLineForm) => ({
    id, key: id, name: label, businessLineForm, roleIds: [],
    workflowIds: ['normal', 'review'], defaultWorkflowId: 'normal', fieldBindings: [],
    workflowSelectionRules: [{ id: 'review-route', workflowId: 'review', businessLineKey: 'review', conditions: [] }],
  })
  const conditional = type('conditional', '条件业务线', { createMode: 'optional', requiredWhen: { fieldId: 'urgent', equals: true } })
  conditional.fieldBindings = [{ fieldId: 'urgent', defaultValue: false }]
  const draft = await api('PUT', draftPath, {
    draftRevision: blank.draftRevision, name,
    definition: {
      ...blank.definition,
      fields: [{ id: 'urgent', key: 'urgent', name: '需要评审', kind: 'boolean' }],
      workflows: [workflow('normal', '常规受理'), workflow('review', '专项评审')],
      types: [
        type('optional', '可选业务线', { createMode: 'optional', defaultRoutingKey: 'review' }),
        type('hidden', '隐藏业务线', { createMode: 'hidden', defaultRoutingKey: 'review' }),
        conditional,
      ],
    },
  })
  const release = await api('POST', draftPath + ':publish', { draftRevision: draft.draftRevision })
  const projectConfig = {
    name: '业务线表单项目 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: release.revision,
  }
  const preview = await api('POST', '/projects:preview', projectConfig)
  const project = await api('POST', '/projects', { ...projectConfig, previewHash: preview.previewHash })
  const projectPath = '/projects/' + project.id
  await api('PUT', projectPath + '/members/' + actors.memberA, { role: 'editor' })
  const editor = await page('memberA')
  await editor.navigate()
  await editor.pick('当前项目', project.name)

  async function begin(typeName, title) {
    await editor.click('button', '新建工作项')
    await editor.pick('工作项类型', typeName, false, dialog)
    await editor.field('名称', title, dialog)
  }
  async function create(title, lineId, workflowId) {
    await editor.click(`${dialog} button`, '创建')
    await editor.buttonByName('关闭工作项详情')
    const item = (await api('GET', projectPath + '/records')).items.find((record) => record.title === title)
    assert.ok(item, title)
    const detail = await api('GET', projectPath + '/records/' + item.id)
    assert.equal(detail.businessLineId, lineId)
    assert.equal(detail.workflowId, workflowId)
  }

  await begin('可选业务线', '跳过业务线默认值')
  await editor.hasText('将使用工作流：专项评审')
  await editor.pick('业务线', '无业务线', false, dialog)
  await editor.hasText('将使用工作流：常规受理')
  await create('跳过业务线默认值', undefined, 'normal')

  await begin('隐藏业务线', '应用隐藏的默认业务线')
  await editor.hasText('将使用工作流：专项评审')
  await editor.waitFor((scope) => ![...document.querySelectorAll(scope + ' input')].some((input) =>
    [...(input.labels ?? [])].some((label) => label.innerText.trim() === '业务线')), dialog)
  await create('应用隐藏的默认业务线', 'research', 'review')

  await begin('条件业务线', '按条件填写业务线')
  await editor.pick('需要评审', '是', false, dialog)
  await editor.waitFor((scope) => [...document.querySelectorAll(scope + ' button')].some((button) =>
    button.textContent.trim() === '创建' && button.disabled), dialog)
  await editor.pick('业务线', '交付 / 需求调研', false, dialog)
  await editor.hasText('将使用工作流：专项评审')
  await create('按条件填写业务线', 'research', 'review')

  await begin('可选业务线', '刷新后采用新默认值')
  await editor.hasText('将使用工作流：专项评审')
  await api('PUT', directoryPath, {
    revision: directory.revision,
    items: lines.map((line) => line.id === 'research' ? { ...line, routingKey: undefined } :
      line.id === 'internal' ? { ...line, routingKey: 'review' } : line),
  })
  await editor.click(`${dialog} button`, '创建')
  await editor.hasText('业务线目录已更新')
  await editor.click(`${dialog} button`, '重新读取创建配置')
  await editor.hasText('将使用工作流：专项评审')
  await create('刷新后采用新默认值', 'internal', 'review')
  console.log('business line forms: verified visible defaults, opt-out, hidden assignment, conditional requirement and stale directory recovery')
}
