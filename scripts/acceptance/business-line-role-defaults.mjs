import assert from 'node:assert/strict'
import { startPilot } from './harness.mjs'

const dialog = '.mantine-Modal-content[role="dialog"]'
const pilot = await startPilot('business-line-role-defaults')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ suffix, actors, api, page }) {
  const space = await api('POST', '/spaces', { name: '业务线人员空间 ' + suffix })
  const directoryPath = '/spaces/' + space.id + '/business-lines'
  const lines = [
    { id: 'delivery', name: '交付', routingKey: 'delivery', position: 0, active: true },
    { id: 'review', name: '复核', parentId: 'delivery', routingKey: 'review', position: 0, active: true },
    { id: 'priority', name: '优先复核', parentId: 'review', routingKey: 'priority', position: 0, active: true },
    { id: 'office', name: '内务', routingKey: 'office', position: 1, active: true },
  ]
  const directory = await api('PUT', directoryPath, { revision: 0, items: lines })
  const name = '业务线人员模板 ' + suffix
  const template = await api('POST', '/templates', { spaceId: space.id, name, draftOnly: true })
  const draftPath = '/templates/' + template.id + '/draft'
  const blank = await api('GET', draftPath)
  const workflow = (id, label) => ({
    id, key: id, name: label, initialStatusId: 'open',
    statuses: [{ id: 'open', name: '待处理', category: 'todo' }], transitions: [],
  })
  await api('PUT', draftPath, {
    name, draftRevision: blank.draftRevision,
    definition: {
      ...blank.definition,
      roles: [
        { id: 'lead', key: 'lead', name: '业务负责人' },
        { id: 'team', key: 'team', name: '协作成员', multiple: true },
        { id: 'legacy', key: 'legacy', name: '传统审核' },
      ],
      fields: [{ id: 'joint', key: 'joint', name: '跨团队协作', kind: 'boolean' }],
      workflows: [workflow('normal', '常规处理'), workflow('special', '专项流程')],
      forms: [{ id: 'create', key: 'create', name: '创建交付事项', typeId: 'request', context: 'create',
        fields: [{ fieldId: 'joint' }], requiredRoleIds: ['lead', 'team'] }],
      types: [{
        id: 'request', key: 'request', name: '交付事项', roleIds: ['lead', 'team', 'legacy'],
        workflowIds: ['normal', 'special'], defaultWorkflowId: 'normal', fieldBindings: [{ fieldId: 'joint', defaultValue: true }],
        createFormId: 'create', businessLineForm: { createMode: 'optional', defaultRoutingKey: 'priority' },
        workflowSelectionRules: [{ id: 'review-workflow', workflowId: 'special', businessLineKey: 'review', conditions: [] }],
        roleDefaultRules: [
          { id: 'lead-general', roleId: 'lead', bindingKey: 'general' },
          { id: 'lead-root', roleId: 'lead', bindingKey: 'lead-root', businessLineKey: 'delivery' },
          { id: 'lead-child', roleId: 'lead', bindingKey: 'lead-child', businessLineKey: 'review' },
          { id: 'team-general', roleId: 'team', bindingKey: 'general' },
          { id: 'team-root', roleId: 'team', bindingKey: 'team-root', businessLineKey: 'delivery' },
          { id: 'team-child', roleId: 'team', bindingKey: 'team-child', businessLineKey: 'review',
            conditions: [{ fieldId: 'joint', equals: true }] },
          { id: 'legacy-general', roleId: 'legacy', bindingKey: 'general' },
          { id: 'legacy-child', roleId: 'legacy', bindingKey: 'lead-child', businessLineKey: 'review' },
        ],
      }],
    },
  })

  const admin = await page('admin')
  await admin.navigate()
  await admin.click('main button', '配置项目模板')
  await admin.pick('当前空间', space.name)
  await admin.buttonByName('编辑草稿 ' + name)
  await admin.click('[aria-label="模板业务定义"] [role="tab"]', '工作项类型')
  await admin.click('button.config-type', '交付事项')
  await admin.pick('业务线取人方式 业务负责人', '优先最近业务线')
  await admin.pick('业务线取人方式 协作成员', '合并父子业务线')
  await admin.click('button', '保存草稿')
  await admin.hasText('已保存草稿修订')
  const modes = { lead: 'nearest', team: 'union' }
  assert.deepEqual((await api('GET', draftPath)).definition.types[0].roleDefaultBusinessLineModes, modes)
  await admin.click('button', '发布预检')
  await admin.hasText('发布预检通过')
  await admin.click('button', '发布模板')
  await admin.click('button', '确认发布')
  await admin.hasText('已发布「' + name + '」版本 1')

  const config = { name: '业务线人员项目 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: 1 }
  const preview = await api('POST', '/projects:preview', config)
  const project = await api('POST', '/projects', { ...config, previewHash: preview.previewHash })
  const projectPath = '/projects/' + project.id
  const { memberA, memberB, viewer } = actors
  for (const id of [memberA, memberB, viewer]) {
    await api('PUT', projectPath + '/members/' + id, { role: id === viewer ? 'viewer' : 'editor' })
  }
  await api('PUT', projectPath + '/role-default-bindings', {
    expectedRevision: 0,
    bindings: [
      { key: 'general', memberIds: [viewer] },
      { key: 'lead-root', memberIds: [memberA] },
      { key: 'lead-child', memberIds: [memberB] },
      { key: 'team-root', memberIds: [memberA, memberB] },
      { key: 'team-child', memberIds: [memberB, viewer] },
    ],
  })
  const form = await api('GET', projectPath + '/record-types/request/create-form', undefined, { role: 'memberA' })
  assert.deepEqual(form.roleDefaultBusinessLineModes, modes)
  assert.equal(form.businessLine.defaultBusinessLineId, 'priority')
  assert.deepEqual(form.businessLine.effectiveDefaultAncestorRoutingKeys, ['review', 'delivery'])

  const editor = await page('memberA')
  await editor.navigate()
  await editor.pick('当前项目', config.name)
  async function begin(title) {
    await editor.click('button', '新建工作项')
    await editor.pick('工作项类型', '交付事项', false, dialog)
    await editor.field('名称', title, dialog)
  }
  async function assignmentPreview(role, names) {
    await editor.waitFor((scope, role, names) => {
      const prefix = '默认分配 · ' + role + ' · '
      const text = document.querySelector(scope)?.innerText.split('\n').find(line => line.startsWith(prefix))
      return text?.slice(prefix.length) === names.join('、')
    }, dialog, role, names)
  }
  async function create(title, lineId, workflowId, roleAssignments) {
    await editor.click(dialog + ' button', '创建')
    await editor.buttonByName('关闭工作项详情')
    const item = (await api('GET', projectPath + '/records')).items.find(record => record.title === title)
    assert.ok(item, title)
    const detail = await api('GET', projectPath + '/records/' + item.id)
    assert.equal(detail.businessLineId, lineId)
    assert.equal(detail.workflowId, workflowId)
    assert.deepEqual(detail.roleAssignments, roleAssignments)
  }

  await begin('继承默认人员的优先复核')
  await editor.hasText('将使用工作流：常规处理')
  await assignmentPreview('业务负责人', ['评审成员乙'])
  await assignmentPreview('协作成员', ['评审成员甲', '评审成员乙', '观察成员'])
  await assignmentPreview('传统审核', ['观察成员'])
  await editor.pick('跨团队协作', '否', false, dialog)
  await assignmentPreview('协作成员', ['评审成员甲', '评审成员乙'])
  await editor.pick('跨团队协作', '是', false, dialog)
  await assignmentPreview('协作成员', ['评审成员甲', '评审成员乙', '观察成员'])
  await editor.pick('业务线', '交付', false, dialog)
  await assignmentPreview('业务负责人', ['评审成员甲'])
  await assignmentPreview('协作成员', ['评审成员甲', '评审成员乙'])
  await editor.pick('业务线', '交付 / 复核', false, dialog)
  await editor.hasText('将使用工作流：专项流程')
  await assignmentPreview('传统审核', ['观察成员'])
  await editor.pick('业务线', '交付 / 复核 / 优先复核', false, dialog)
  await editor.hasText('将使用工作流：常规处理')
  await create('继承默认人员的优先复核', 'priority', 'normal', {
    lead: [memberB], team: [memberA, memberB, viewer], legacy: [viewer],
  })

  await begin('改挂业务线后采用通用人员')
  await assignmentPreview('协作成员', ['评审成员甲', '评审成员乙', '观察成员'])
  await api('PUT', directoryPath, {
    revision: directory.revision,
    items: lines.map(line => line.id === 'priority' ? { ...line, parentId: 'office' } : line),
  })
  await editor.click(dialog + ' button', '创建')
  await editor.hasText('业务线目录已更新')
  await editor.click(dialog + ' button', '重新读取创建配置')
  await assignmentPreview('业务负责人', ['观察成员'])
  await assignmentPreview('协作成员', ['观察成员'])
  await create('改挂业务线后采用通用人员', 'priority', 'normal', {
    lead: [viewer], team: [viewer], legacy: [viewer],
  })
  admin.assertHealthy()
  editor.assertHealthy()
  console.log('business line role defaults: browser authoring, nearest and union previews, direct workflow matching, deduplication and directory revision recovery verified')
}
