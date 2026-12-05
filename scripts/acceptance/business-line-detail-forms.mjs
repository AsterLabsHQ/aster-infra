import assert from 'node:assert/strict'
import { startPilot } from './harness.mjs'

const pilot = await startPilot('business-line-detail-forms')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ suffix, api, actors, page }) {
  const space = await api('POST', '/spaces', { name: '详情布局空间 ' + suffix })
  const directory = await api('PUT', '/spaces/' + space.id + '/business-lines', {
    revision: 0,
    items: [
      { id: 'delivery', name: '交付', routingKey: 'delivery', position: 0, active: true },
      { id: 'review', name: '复核', parentId: 'delivery', routingKey: 'review', position: 0, active: true },
    ],
  })
  const name = '详情布局模板 ' + suffix
  const template = await api('POST', '/templates', { spaceId: space.id, name, draftOnly: true })
  const draftPath = '/templates/' + template.id + '/draft'
  const blank = await api('GET', draftPath)
  const evidenceTab = { id: 'evidence-tab', name: '复核', groups: [{ id: 'evidence-group', name: '材料', fieldIds: ['evidence'] }] }
  const privateTab = { id: 'private-tab', name: '内部区', groups: [{ id: 'private-group', name: '内部备注', fieldIds: ['private'] }] }
  const layout = { tabs: [evidenceTab, privateTab] }
  await api('PUT', draftPath, {
    name, draftRevision: blank.draftRevision,
    definition: {
      ...blank.definition,
      types: [{ id: 'issue', key: 'issue', name: '事项', roleIds: ['reviewer'], detailFormId: 'base-detail',
        fieldBindings: [{ fieldId: 'summary' }, { fieldId: 'evidence' }, { fieldId: 'private', readRoleIds: ['reviewer'] }] }],
      fields: [
        { id: 'summary', key: 'summary', name: '基础说明', kind: 'text' },
        { id: 'evidence', key: 'evidence', name: '复核材料', kind: 'text' },
        { id: 'private', key: 'private', name: '复核内部备注', kind: 'text' },
      ],
      roles: [{ id: 'reviewer', key: 'reviewer', name: '复核人' }],
      forms: [
        { id: 'base-detail', key: 'base-detail', name: '基础详情', typeId: 'issue', context: 'detail',
          fields: [{ fieldId: 'summary' }] },
        { id: 'line-detail', key: 'line-detail', name: '业务线详情', typeId: 'issue', context: 'detail',
          fields: [{ fieldId: 'evidence', required: true }, { fieldId: 'private' }] },
        { id: 'reviewer-detail', key: 'reviewer-detail', name: '复核人详情', typeId: 'issue', context: 'detail',
          fields: [{ fieldId: 'private' }, { fieldId: 'evidence' }], detailLayout: layout },
      ],
    },
  })

  const admin = await page('admin')
  await admin.navigate()
  await admin.click('main button', '配置项目模板')
  await admin.pick('当前空间', space.name)
  await admin.buttonByName('编辑草稿 ' + name)
  const definitionTabs = '[aria-label="模板业务定义"] [role="tab"]'
  await admin.click(definitionTabs, '工作项类型')
  await admin.click('button.config-type', '事项')
  await admin.click('button', '添加详情表单变体')
  await admin.pick('变体表单', '复核人详情')
  await admin.field('匹配业务线路由键', 'review')
  await admin.pick('匹配任一角色', '复核人')
  await admin.click('button', '添加变体')
  await admin.click('button', '添加详情表单变体')
  await admin.pick('变体表单', '业务线详情')
  await admin.field('匹配业务线路由键', 'review')
  await admin.click('button', '添加变体')
  await admin.click(definitionTabs, '表单管理')
  await admin.click('button.config-type', '业务线详情')
  await admin.click('button', '配置详情布局')
  const layoutDialog = '.mantine-Modal-content[role="dialog"]'
  await admin.field('标签页名称', '复核', layoutDialog)
  await admin.field('分组名称', '材料', layoutDialog)
  await admin.click(`${layoutDialog} button`, '添加标签页')
  await admin.field('标签页名称', '内部区', layoutDialog)
  await admin.field('分组名称', '内部备注', layoutDialog)
  await admin.pick('添加或移入字段', '复核内部备注', false, layoutDialog)
  await admin.click(`${layoutDialog} button`, '应用布局')
  await admin.click('button', '编辑详情布局')
  await admin.waitFor(selector => Boolean(document.querySelector(selector)?.contains(document.activeElement)), layoutDialog)
  await admin.evaluate(() => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  await admin.waitFor(selector => !document.querySelector(selector) && document.activeElement?.textContent === '编辑详情布局', layoutDialog)
  await admin.click('button', '保存草稿')
  await admin.hasText('已保存草稿修订')
  const savedDraft = (await api('GET', draftPath)).definition
  const authored = savedDraft.types[0].detailFormVariants
  assert.deepEqual(authored.map(({ formId, businessLineKey, roleIds = [] }) => [formId, businessLineKey, roleIds]), [
    ['reviewer-detail', 'review', ['reviewer']], ['line-detail', 'review', []],
  ])
  const authoredLayout = savedDraft.forms.find(item => item.id === 'line-detail').detailLayout
  const layoutNames = ({ tabs }) => tabs.map(({ name, groups }) => [name, groups.map(({ name, fieldIds }) => [name, fieldIds])])
  assert.deepEqual(layoutNames(authoredLayout), layoutNames(layout))
  await admin.click('button', '发布预检')
  await admin.hasText('发布预检通过')
  await admin.click('button', '发布模板')
  await admin.click('button', '确认发布')
  await admin.hasText('已发布「' + name + '」版本 1')
  const config = { name: '详情布局项目 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: 1 }
  const preview = await api('POST', '/projects:preview', config)
  assert.deepEqual(preview.dependencies.businessLineRouting, {
    directoryRevision: directory.revision, bindings: [{ key: 'review', businessLineIds: ['review'] }],
  })
  const project = await api('POST', '/projects', { ...config, previewHash: preview.previewHash })
  const projectPath = '/projects/' + project.id
  await api('PUT', projectPath + '/members/' + actors.memberA, { role: 'editor' })
  await api('PUT', projectPath + '/members/' + actors.memberB, { role: 'editor' })
  await api('PUT', projectPath + '/members/' + actors.viewer, { role: 'viewer' })
  const values = { summary: '跨线路公共内容', evidence: '工单复核资料', private: '仅复核人可见内容' }
  const subject = await api('POST', projectPath + '/records', {
    typeId: 'issue', title: '详情布局试单', businessLineId: 'review', values, roleAssignments: { reviewer: [actors.memberB] },
  })
  const itemPath = projectPath + '/records/' + subject.id
  const form = role => api('GET', itemPath + '/detail-form', undefined, { role })
  const ids = detail => detail.fields.map(({ id }) => id)
  async function openRecord(browser) {
    await browser.navigate()
    await browser.pick('当前项目', config.name)
    await browser.buttonByName('打开 ' + subject.title)
  }
  const editor = await page('memberA')
  const reviewer = await page('memberB')
  const viewer = await page('viewer')
  const hasDrawerText = (browser, text) => browser.evaluate(text =>
    document.querySelector('.mantine-Drawer-content')?.innerText.includes(text), text)
  const layoutTabs = '[role="tablist"][aria-label="详情字段"] [role="tab"]'
  const panel = '.mantine-Drawer-content [role="tabpanel"]:not([hidden]):not([style*="display: none"])'
  await openRecord(editor)
  await editor.hasText('复核材料')
  assert.equal(await hasDrawerText(editor, '复核内部备注'), false)
  await editor.waitFor(selector => [...document.querySelectorAll(selector)].map(tab => tab.textContent).join() === '复核', layoutTabs)
  await editor.waitFor(selector => [...document.querySelectorAll(`${selector} [role="group"]`)].some(group =>
    group.getAttribute('aria-label') === '材料' || document.getElementById(group.getAttribute('aria-labelledby'))?.textContent === '材料'), panel)
  const editorForm = await form('memberA')
  assert.equal(editorForm.id, 'line-detail')
  assert.deepEqual(ids(editorForm), ['evidence'])
  assert.deepEqual(editorForm.detailLayout, { tabs: [authoredLayout.tabs[0]] })
  assert.equal(editorForm.fields[0].required, true)
  await openRecord(viewer)
  await viewer.hasText(values.evidence)
  assert.equal(await hasDrawerText(viewer, values.private), false)
  assert.equal(await hasDrawerText(viewer, '保存变更'), false)
  await viewer.waitFor(selector => [...document.querySelectorAll(selector)].map(tab => tab.textContent).join() === '复核', layoutTabs)
  await openRecord(reviewer)
  await reviewer.field('复核材料', '复核资料在标签间保留', panel)
  await reviewer.click(layoutTabs, '内部区')
  await reviewer.hasText('复核内部备注')
  await reviewer.field('复核内部备注', '复核人更新的内部备注', panel)
  await reviewer.click(layoutTabs, '复核')
  await reviewer.waitFor((panel, value) => document.querySelector(`${panel} input`)?.value === value,
    panel, '复核资料在标签间保留')
  await reviewer.click('button', '保存变更')
  await reviewer.waitFor(() => [...document.querySelectorAll('button')].some(button =>
    button.textContent === '保存变更' && button.disabled && !button.hasAttribute('data-loading')))
  const reviewerForm = await form('memberB')
  assert.equal(reviewerForm.id, 'reviewer-detail')
  assert.deepEqual(ids(reviewerForm), ['private', 'evidence'])
  assert.deepEqual(reviewerForm.detailLayout, layout)
  const updated = await api('GET', itemPath, undefined, { role: 'memberB' })
  assert.equal(updated.values.evidence, '复核资料在标签间保留')
  assert.equal(updated.values.private, '复核人更新的内部备注')

  const rejected = await api('PATCH', itemPath, {
    revision: updated.revision, values: { evidence: '' },
  }, { role: 'memberA', status: 400 })
  assert.equal(rejected.code, 'detail_form_required_field')
  const moved = await api('PATCH', itemPath, { revision: updated.revision, businessLineId: 'delivery' }, { role: 'memberA' })
  assert.equal(moved.businessLineId, 'delivery')
  await openRecord(editor)
  await editor.hasText('基础说明')
  assert.equal(await hasDrawerText(editor, '复核材料'), false)
  assert.equal(await editor.evaluate(selector => document.querySelector(selector) !== null, layoutTabs), false)
  const movedForm = await form('memberB')
  assert.equal(movedForm.id, 'base-detail')
  assert.equal(movedForm.detailLayout, undefined)
  assert.deepEqual(ids(await form('memberA')), ['summary'])

  await admin.navigate()
  await admin.click('aside button', '项目模板')
  await admin.pick('当前空间', space.name)
  await admin.buttonByName('编辑草稿 ' + name)
  await admin.click(definitionTabs, '表单管理')
  await admin.click('button.config-type', '业务线详情')
  await admin.click('button', '编辑详情布局')
  await admin.waitFor(selector => {
    const control = document.querySelector(`${selector} input[role="switch"]`)
    if (!control?.checked) return false
    control.click()
    return true
  }, layoutDialog)
  await admin.click(`${layoutDialog} button`, '应用布局')
  await admin.click('button', '保存草稿')
  await admin.hasText('已保存草稿修订')
  const flatDraft = (await api('GET', draftPath)).definition.forms.find(item => item.id === 'line-detail')
  assert.equal(flatDraft.detailLayout, undefined)
  assert.deepEqual(flatDraft.fields, [{ fieldId: 'evidence', required: true }, { fieldId: 'private' }])
  for (const browser of [admin, editor, reviewer, viewer]) browser.assertHealthy()
  console.log('business line detail forms: template layout editing, permission-filtered tabs, cross-tab saving and flat forms verified')
}
