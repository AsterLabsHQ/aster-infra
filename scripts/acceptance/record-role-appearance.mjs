import assert from 'node:assert/strict'
import { startPilot } from './harness.mjs'

const dialog = '.mantine-Modal-content[role="dialog"]'
const pilot = await startPilot('record-role-appearance')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ suffix, actors, api, page }) {
  const space = await api('POST', '/spaces', { name: '工单角色空间 ' + suffix })
  const template = await api('POST', '/templates', {
    spaceId: space.id, name: '工单角色模板 ' + suffix, draftOnly: true,
  })
  const draftPath = '/templates/' + template.id + '/draft'
  const blank = await api('GET', draftPath)
  const draft = await api('PUT', draftPath, {
    name: template.name, draftRevision: blank.draftRevision,
    definition: {
      ...blank.definition,
      roles: [
        { id: 'reviewer', key: 'reviewer', name: '评审人' },
        { id: 'owner', key: 'owner', name: '固定负责人' },
        { id: 'advisor', key: 'advisor', name: '协作顾问' },
      ],
      types: [{
        id: 'issue', key: 'issue', name: '评审工单', roleIds: ['reviewer', 'owner', 'advisor'],
        fieldBindings: [], workflowIds: ['review'], defaultWorkflowId: 'review',
        roleAppearancePolicies: { reviewer: { mode: 'always', allowOverride: true }, advisor: { mode: 'manual' } },
        roleDefaultRules: [
          { id: 'reviewer', roleId: 'reviewer', bindingKey: 'reviewer' },
          { id: 'owner', roleId: 'owner', bindingKey: 'owner' },
          { id: 'advisor', roleId: 'advisor', bindingKey: 'advisor' },
        ],
      }],
      workflows: [{
        id: 'review', key: 'review', name: '双人会签', initialStatusId: 'open', transitions: [],
        statuses: [{ id: 'open', name: '待处理', category: 'todo' }, { id: 'active', name: '进行中', category: 'in_progress' },
          { id: 'done', name: '已完成', category: 'done' }],
        nodeFlow: { startNodeId: 'check', inProgressStatusId: 'active', completedStatusId: 'done',
          nodes: [{ id: 'check', name: '评审确认', completion: 'all', roleIds: ['reviewer', 'owner'] }], edges: [] },
      }],
    },
  })
  await api('POST', draftPath + ':publish', { draftRevision: draft.draftRevision })
  const config = { name: '工单角色项目 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: 1 }
  const preview = await api('POST', '/projects:preview', config)
  const project = await api('POST', '/projects', { ...config, previewHash: preview.previewHash })
  const base = '/projects/' + project.id
  for (const id of [actors.memberA, actors.memberB, actors.viewer]) {
    await api('PUT', base + '/members/' + id, { role: id === actors.viewer ? 'viewer' : 'editor' })
  }
  await api('PUT', base + '/role-default-bindings', {
    expectedRevision: 0, bindings: [
      { key: 'reviewer', memberIds: [actors.memberB] },
      { key: 'owner', memberIds: [actors.memberA] },
      { key: 'advisor', memberIds: [actors.memberB] },
    ],
  })
  const item = await api('POST', base + '/records', { typeId: 'issue', title: '角色变更验收工单' })
  const itemPath = base + '/records/' + item.id
  const flowPath = itemPath + '/node-flow'
  const flow = role => api('GET', flowPath, undefined, { role })
  const node = ledger => ledger.nodes.find(({ nodeId }) => nodeId === 'check')
  const votes = ledger => ledger.attempts.find(({ nodeId }) => nodeId === 'check').votes
  const roles = record => (record.roleDefinitions ?? []).map(({ id }) => id).sort()
  assert.deepEqual(roles(item), ['owner', 'reviewer'])
  const form = await api('GET', itemPath + '/detail-form', undefined, { role: 'memberA' })
  assert.deepEqual(form.roleAppearanceOptions.map(({ roleId, active }) => [roleId, active]).sort(), [
    ['advisor', false], ['reviewer', true],
  ])
  const view = await api('GET', itemPath + '/detail-form', undefined, { role: 'viewer' })
  assert.equal(view.roleAppearanceOptions, undefined)

  async function open(browser, title = item.title) {
    await browser.navigate()
    await browser.pick('当前项目', config.name)
    await browser.buttonByName('打开 ' + title)
  }
  const reviewer = await page('memberB')
  await open(reviewer)
  await reviewer.click('label', '节点流程')
  await reviewer.buttonByName('确认节点 评审确认')
  await reviewer.click(dialog + ' button', '提交确认')
  await reviewer.waitFor(() => ![...document.querySelectorAll('.mantine-Modal-content button')]
    .some(button => button.getClientRects().length && button.innerText.trim() === '提交确认'))
  const pending = await flow('memberB')
  assert.equal(node(pending).state, 'active')
  assert.deepEqual(node(pending).confirmedMemberIds, [actors.memberB])

  const viewer = await page('viewer')
  await open(viewer)
  await viewer.hasText('只读')
  assert.equal(await viewer.evaluate(() => [...document.querySelectorAll('button')].some(button =>
    button.getClientRects().length && button.innerText.trim() === '调整流程角色')), false)
  await api('PATCH', itemPath, { revision: pending.revision, roleAppearanceOverrides: { reviewer: false } },
    { role: 'viewer', status: 403 })

  const editor = await page('memberA')
  await open(editor)
  await openRoles(editor)
  await toggle(editor, '评审人')
  await toggle(editor, '协作顾问')
  await saveRoles(editor)
  const removed = await api('GET', itemPath)
  assert.ok(removed.revision > pending.revision)
  assert.deepEqual(roles(removed), ['advisor', 'owner'])
  assert.deepEqual(removed.roleAssignments, { owner: [actors.memberA] })
  const noVote = await flow('memberB')
  assert.equal(node(noVote).canConfirm, undefined)
  assert.deepEqual(node(noVote).confirmedMemberIds, [])
  assert.ok(votes(noVote).find(({ memberId }) => memberId === actors.memberB).revokedAt)
  await api('POST', flowPath + '/nodes/check:act', {
    revision: noVote.revision, attempt: node(noVote).attempt, action: 'confirm',
  }, { role: 'memberB', status: 403 })
  const history = await api('GET', itemPath + '/history')
  const appearance = history.items.find(row => row.type === 'work_item.role_appearance_changed')
  assert.deepEqual(appearance.data, { activatedRoleIds: ['advisor'], deactivatedRoleIds: ['reviewer'] })
  await editor.click('label', '变更历史')
  await editor.hasText('调整角色启用状态')
  await editor.hasText('停用 · 评审人')
  await editor.click('label', '详情')

  await openRoles(editor)
  await toggle(editor, '评审人')
  await api('PATCH', itemPath, { revision: removed.revision, title: '并发修改后的评审工单' })
  await editor.click(dialog + ' button', '保存角色调整')
  await editor.hasText('工作项已更新')
  const newer = await api('GET', itemPath)
  assert.deepEqual(roles(newer), ['advisor', 'owner'])
  await editor.click(dialog + ' button', '重新读取角色状态')
  await editor.hasText(newer.title)
  await openRoles(editor)
  await toggle(editor, '评审人')
  await saveRoles(editor)
  const enabled = await api('GET', itemPath)
  assert.deepEqual(roles(enabled), ['advisor', 'owner', 'reviewer'])
  assert.deepEqual(enabled.roleAssignments, { owner: [actors.memberA] })
  assert.equal(node(await flow('memberB')).canConfirm, undefined)
  const noOp = await api('PATCH', itemPath, {
    revision: enabled.revision, roleAppearanceOverrides: { reviewer: true },
  }, { role: 'memberA' })
  assert.equal(noOp.revision, enabled.revision)
  await api('PATCH', itemPath, { revision: enabled.revision, roleAppearanceOverrides: { owner: false } }, { status: 400 })
  await api('PATCH', itemPath, {
    revision: enabled.revision, roleAssignments: { owner: [actors.memberA], reviewer: [actors.memberB] },
  })
  assert.equal(node(await flow('memberB')).canConfirm, true)
  for (const browser of [editor, reviewer, viewer]) browser.assertHealthy()
  console.log('record role appearance: browser edit, revoked active vote, entitlement loss and recovery, immutable policy, revision conflict and audit verified')
}

async function openRoles(browser) {
  await browser.click('button', '调整流程角色')
}

async function toggle(browser, name) {
  await browser.waitFor((scope, name) => {
    const input = [...document.querySelectorAll(scope + ' input[type="checkbox"]')].find(option =>
      option.getAttribute('aria-label') === name || [...(option.labels ?? [])].some(label => label.innerText.trim() === name))
    if (!input || input.disabled) return false
    input.click()
    return true
  }, dialog, '启用角色 · ' + name)
}

async function saveRoles(browser) {
  await browser.click(dialog + ' button', '保存角色调整')
  await browser.waitFor(() => ![...document.querySelectorAll('.mantine-Modal-content button')]
    .some(button => button.getClientRects().length && button.innerText.trim() === '保存角色调整'))
}
