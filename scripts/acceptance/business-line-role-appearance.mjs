import assert from 'node:assert/strict'
import { startPilot } from './harness.mjs'

const dialog = '.mantine-Modal-content[role="dialog"]'
const pilot = await startPilot('business-line-role-appearance')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ suffix, actors, api, page }) {
  const space = await api('POST', '/spaces', { name: '角色参与空间 ' + suffix })
  await api('PUT', '/spaces/' + space.id + '/business-lines', {
    revision: 0,
    items: [
      { id: 'general', name: '常规交付', routingKey: 'general', position: 0, active: true },
      { id: 'review', name: '重点交付', routingKey: 'review', position: 1, active: true },
    ],
  })
  const name = '角色参与模板 ' + suffix
  const template = await api('POST', '/templates', { spaceId: space.id, name, draftOnly: true })
  const draftPath = '/templates/' + template.id + '/draft'
  const blank = await api('GET', draftPath)
  await api('PUT', draftPath, {
    name, draftRevision: blank.draftRevision,
    definition: {
      ...blank.definition,
      roles: [
        { id: 'owner', key: 'owner', name: '交付负责人' },
        { id: 'reviewer', key: 'reviewer', name: '合规复核人' },
        { id: 'advisor', key: 'advisor', name: '协作顾问' },
      ],
      fields: [
        { id: 'check', key: 'check', name: '启用复核', kind: 'boolean' },
        { id: 'expedited', key: 'expedited', name: '加急审查', kind: 'boolean' },
      ],
      types: [{
        id: 'issue', key: 'issue', name: '交付工单', roleIds: ['owner', 'reviewer', 'advisor'],
        fieldBindings: [{ fieldId: 'check', defaultValue: false }, { fieldId: 'expedited', defaultValue: false }],
        workflowIds: ['general', 'review-flow'], defaultWorkflowId: 'general', createFormId: 'create',
        businessLineForm: { createMode: 'optional', defaultRoutingKey: 'general' },
        workflowSelectionRules: [
          { id: 'review-route', workflowId: 'review-flow', businessLineKey: 'review', conditions: [{ fieldId: 'check', equals: true }] },
          { id: 'expedited-route', workflowId: 'review-flow', conditions: [{ fieldId: 'expedited', equals: true }] },
        ],
        roleDefaultRules: [
          { id: 'owner-default', roleId: 'owner', bindingKey: 'owner' },
          { id: 'reviewer-default', roleId: 'reviewer', bindingKey: 'reviewer' },
          { id: 'advisor-default', roleId: 'advisor', bindingKey: 'advisor' },
        ],
      }],
      forms: [{ id: 'create', key: 'create', name: '新建交付工单', typeId: 'issue', context: 'create',
        fields: [{ fieldId: 'check' }, { fieldId: 'expedited' }], requiredRoleIds: ['owner', 'reviewer'] }],
      workflows: [
        { id: 'general', key: 'general', name: '日常流程', initialStatusId: 'open',
          statuses: [{ id: 'open', name: '待办', category: 'todo' }], transitions: [] },
        { id: 'review-flow', key: 'review-flow', name: '复核流程', initialStatusId: 'open', transitions: [],
          statuses: [{ id: 'open', name: '待处理', category: 'todo' }, { id: 'active', name: '处理中', category: 'in_progress' },
            { id: 'done', name: '已完成', category: 'done' }],
          nodeFlow: { startNodeId: 'check-now', inProgressStatusId: 'active', completedStatusId: 'done',
            nodes: [{ id: 'check-now', name: '确认合规', completion: 'any', roleIds: ['reviewer'] }], edges: [] } },
      ],
    },
  })

  const admin = await page('admin')
  await admin.navigate()
  await admin.click('main button', '配置项目模板')
  await admin.pick('当前空间', space.name)
  await admin.buttonByName('编辑草稿 ' + name)
  await admin.click('[aria-label="模板业务定义"] [role="tab"]', '工作项类型')
  await admin.click('button.config-type', '交付工单')
  await authorRoleAppearance(admin)
  await admin.click('button', '保存草稿')
  await admin.hasText('已保存草稿修订')
  const authored = (await api('GET', draftPath)).definition.types[0]
  assert.equal(authored.roleAppearancePolicies.reviewer.mode, 'conditional')
  assert.deepEqual(authored.roleAppearancePolicies.reviewer.groups, [
    { businessLineKey: 'review', conditions: [{ fieldId: 'check', equals: true }] },
    { conditions: [{ fieldId: 'expedited', equals: true }] },
  ])
  assert.equal(authored.roleAppearancePolicies.advisor.mode, 'manual')
  await admin.click('button', '流程模拟')
  await admin.pick('模拟业务线', '重点交付', false, dialog)
  await admin.pick('启用复核', '是', false, dialog)
  await toggleRole(admin, '交付负责人')
  await admin.pick('模拟角色 · 合规复核人', '样例成员 1', false, dialog)
  await admin.click(dialog + ' button', '开始模拟')
  await admin.waitFor(scope => document.querySelector(scope)?.innerText.includes('确认合规'), dialog)
  await admin.buttonByName('关闭流程模拟', dialog)
  await admin.click('button', '发布预检')
  await admin.hasText('发布预检通过')
  await admin.click('button', '发布模板')
  await admin.click('button', '确认发布')
  await admin.hasText('已发布「' + name + '」版本 1')

  const config = { name: '角色参与项目 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: 1 }
  const preview = await api('POST', '/projects:preview', config)
  const project = await api('POST', '/projects', { ...config, previewHash: preview.previewHash })
  const base = '/projects/' + project.id
  for (const member of [actors.memberA, actors.memberB, actors.viewer]) {
    await api('PUT', base + '/members/' + member, { role: member === actors.viewer ? 'viewer' : 'editor' })
  }
  await api('PUT', base + '/role-default-bindings', {
    expectedRevision: 0,
    bindings: [
      { key: 'owner', memberIds: [actors.memberA] }, { key: 'reviewer', memberIds: [actors.memberB] },
      { key: 'advisor', memberIds: [actors.viewer] },
    ],
  })
  const createForm = await api('GET', base + '/record-types/issue/create-form', undefined, { role: 'memberA' })
  assert.equal(createForm.canAssignRoles, false)
  assert.equal(createForm.roleAppearancePolicies.advisor.mode, 'manual')
  assert.equal(createForm.conditionValues.expedited, false)

  const editor = await page('memberA')
  await editor.navigate()
  await editor.pick('当前项目', config.name)
  async function begin(title) {
    await editor.click('button', '新建工作项')
    await editor.pick('工作项类型', '交付工单', false, dialog)
    await editor.field('名称', title, dialog)
    await editor.hasText('默认分配 · 交付负责人 · 评审成员甲')
  }
  async function create(title) {
    await editor.click(dialog + ' button', '创建')
    await editor.buttonByName('关闭工作项详情')
    const found = (await api('GET', base + '/records')).items.find(record => record.title === title)
    assert.ok(found, title)
    return api('GET', base + '/records/' + found.id)
  }
  const assertRoles = (record, ids) => assert.deepEqual((record.roleDefinitions ?? []).map(({ id }) => id).sort(), ids)
  const reviewerPreview = '默认分配 · 合规复核人 · 评审成员乙'

  await begin('常规交付无复核角色')
  await editor.pick('启用复核', '是', false, dialog)
  assert.equal(await editor.evaluate((scope, text) => document.querySelector(scope)?.innerText.includes(text),
    dialog, reviewerPreview), false)
  const ordinary = await create('常规交付无复核角色')
  assertRoles(ordinary, ['owner'])
  assert.deepEqual(ordinary.roleAssignments, { owner: [actors.memberA] })
  const ordinaryPath = base + '/records/' + ordinary.id
  await api('PATCH', ordinaryPath, { revision: ordinary.revision, roleAssignments: { reviewer: [actors.memberB] } }, { status: 400 })
  await api('PATCH', ordinaryPath, { revision: ordinary.revision, values: { expedited: true } }, { role: 'memberA' })
  assertRoles(await api('GET', ordinaryPath), ['owner'])

  await begin('重点工单同时加入顾问')
  await editor.pick('业务线', '重点交付', false, dialog)
  await editor.pick('启用复核', '是', false, dialog)
  await editor.hasText(reviewerPreview)
  await toggleRole(editor, '协作顾问')
  await editor.hasText('默认分配 · 协作顾问 · 观察成员')
  const special = await create('重点工单同时加入顾问')
  assert.equal(special.workflowId, 'review-flow')
  assertRoles(special, ['advisor', 'owner', 'reviewer'])
  assert.deepEqual(special.roleAssignments, { owner: [actors.memberA], reviewer: [actors.memberB], advisor: [actors.viewer] })
  const specialPath = base + '/records/' + special.id
  const nodePath = specialPath + '/node-flow'
  const visibleNode = (flow) => flow.nodes.find(({ nodeId }) => nodeId === 'check-now')
  assert.equal(visibleNode(await api('GET', nodePath, undefined, { role: 'memberA' })).canConfirm, undefined)
  const reviewer = await page('memberB')
  await reviewer.navigate()
  await reviewer.pick('当前项目', config.name)
  await reviewer.buttonByName('打开 ' + special.title)
  await reviewer.click('label', '节点流程')
  await reviewer.buttonByName('确认节点 确认合规')
  await reviewer.click(dialog + ' button', '提交确认')
  await reviewer.waitFor(() => ![...document.querySelectorAll('.mantine-Modal-content button')]
    .some(button => button.getClientRects().length && button.innerText.trim() === '提交确认'))
  assert.equal((await api('GET', nodePath)).status, 'done')

  await begin('加急条件独立启用复核')
  await editor.pick('加急审查', '是', false, dialog)
  await editor.hasText(reviewerPreview)
  await toggleRole(editor, '交付负责人')
  const expedited = await create('加急条件独立启用复核')
  assertRoles(expedited, ['reviewer'])
  assert.equal(expedited.businessLineId, 'general')
  const rejected = await api('POST', base + '/records', {
    typeId: 'issue', title: '不可强制添加复核角色', roleAppearanceOverrides: { reviewer: true },
  }, { role: 'memberA', status: 400 })
  assert.equal(rejected.code, 'invalid_role_appearance_override')
  for (const browser of [admin, editor, reviewer]) browser.assertHealthy()
  console.log('business line role appearance: browser authoring, OR groups, optional roles, pinned records and role-gated node confirmation verified')
}

async function authorRoleAppearance(admin) {
  const editor = name => '[aria-label="角色出现设置 · ' + name + '"]'
  const scope = editor('合规复核人')
  await admin.pick('出现方式', '满足条件时出现', false, scope)
  const group = index => scope + ' [aria-label="出现条件组 ' + index + '"]'
  await admin.click(scope + ' button', '添加出现条件组')
  await admin.field('匹配业务线路由键', 'review', group(1))
  await admin.click(group(1) + ' button', '添加字段条件')
  await admin.pick('条件字段 1', '启用复核', false, group(1))
  await admin.pick('匹配值 1', '是', false, group(1))
  await admin.click(scope + ' button', '添加出现条件组')
  await admin.click(group(2) + ' button', '添加字段条件')
  await admin.pick('条件字段 1', '加急审查', false, group(2))
  await admin.pick('匹配值 1', '是', false, group(2))
  await admin.pick('出现方式', '手动添加', false, editor('协作顾问'))
  await admin.click(editor('交付负责人') + ' label', '允许创建时手动增删')
}

async function toggleRole(browser, name) {
  await browser.waitFor((scope, name) => {
    const input = [...document.querySelectorAll(scope + ' input[type="checkbox"]')].find(checkbox =>
      checkbox.getAttribute('aria-label') === name ||
      [...(checkbox.labels ?? [])].some(label => label.innerText.trim() === name))
    if (!input || input.disabled) return false
    input.click()
    return true
  }, dialog, '启用角色 · ' + name)
}
