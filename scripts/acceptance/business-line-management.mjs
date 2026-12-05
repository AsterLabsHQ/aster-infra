import assert from 'node:assert/strict'
import { startPilot } from './harness.mjs'

const spaceTabs = '[aria-label="空间配置栏目"] [role="tab"]'
const dialog = '.mantine-Modal-content[role="dialog"]'
const pilot = await startPilot('business-line-management')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ suffix, api, actors, page }) {
  const space = await api('POST', '/spaces', { name: '节点委派空间 ' + suffix })
  const spacePath = '/spaces/' + space.id
  const directoryPath = spacePath + '/business-lines'
  assert.deepEqual((await api('GET', directoryPath)).items, [])
  await api('PUT', spacePath + '/members/' + actors.viewer, { role: 'member' })

  const admin = await page()
  async function openDirectory(browser) {
    await browser.navigate()
    await browser.click('aside button', '空间配置')
    await browser.pick('当前空间', space.name)
    await browser.click(spaceTabs, '业务线')
    await browser.hasText('业务线目录')
  }
  await openDirectory(admin)
  await admin.click('button', '新增业务线')
  await admin.field('业务线名称', '服务交付', dialog)
  await admin.click(dialog + ' button', '保存业务线')
  await admin.hasText('已保存业务线「服务交付」')
  await admin.buttonByName('新增下级业务线 服务交付')
  await admin.field('业务线名称', '复审业务', dialog)
  await admin.field('路由键', 'review-lane', dialog)
  await admin.click(dialog + ' button', '保存业务线')
  await admin.hasText('已保存业务线「复审业务」')
  const { items: lines, revision: directoryRevision } = await api('GET', directoryPath)
  const parent = lines.find(({ name }) => name === '服务交付')
  const child = lines.find(({ name }) => name === '复审业务')
  assert.ok(parent?.id && child?.id)
  assert.equal(child.parentId, parent.id)
  assert.equal(child.routingKey, 'review-lane')
  assert.equal(child.effectiveActive, true)

  const rosterPath = line => directoryPath + '/' + encodeURIComponent(line.id) + '/node-grants'
  const { candidates } = await api('GET', rosterPath(parent))
  const memberA = candidates.find(({ id }) => id === actors.memberA)
  const memberB = candidates.find(({ id }) => id === actors.memberB)
  const spaceMembers = await api('GET', spacePath + '/members')
  assert.ok(memberA && memberB)
  assert.ok(!spaceMembers.items.some(({ id }) => id === memberA.id || id === memberB.id))
  const openRoster = line => admin.buttonByName('管理 ' + line.name + ' 的节点授权')
  const addGrant = async member => {
    await admin.pick('授权成员', member.name, true, dialog)
    await admin.click(dialog + ' button', '添加授权')
  }
  async function saveRoster() {
    await admin.click(dialog + ' button', '保存节点授权')
    await admin.hasText('节点授权已保存。')
  }
  const closeRoster = () => admin.buttonByName('关闭业务线节点授权', dialog)

  await openRoster(parent)
  await addGrant(memberA)
  await admin.click(dialog + ' label', '包含下级业务线')
  const parentGrant = { memberId: memberA.id, role: 'admin', includeDescendants: true }
  const outsideGrant = { memberId: actors.viewer, role: 'admin', includeDescendants: false }
  await api('PUT', rosterPath(parent), { revision: 0, grants: [outsideGrant] })
  await admin.click(dialog + ' button', '保存节点授权')
  await admin.hasText('无法保存节点授权')
  assert.deepEqual((await api('GET', rosterPath(parent))).grants, [outsideGrant])
  await admin.click(dialog + ' button', '重新读取节点授权')
  await addGrant(memberA)
  const viewerName = candidates.find(({ id }) => id === actors.viewer).name
  await admin.buttonByName('撤销授权 ' + viewerName, dialog)
  await admin.click(dialog + ' label', '包含下级业务线')
  await saveRoster()
  assert.deepEqual((await api('GET', rosterPath(parent))).grants, [parentGrant])
  await closeRoster()

  await openRoster(child)
  await addGrant(memberB)
  await admin.pick('节点权限 ' + memberB.name, '业务线超级管理员', false, dialog)
  await saveRoster()
  assert.deepEqual((await api('GET', rosterPath(child))).grants,
    [{ memberId: memberB.id, role: 'super_admin', includeDescendants: false }])
  await closeRoster()
  assert.equal((await api('GET', directoryPath)).revision, directoryRevision)

  const viewer = await page('viewer')
  await openDirectory(viewer)
  await viewer.hasText(child.name)
  assert.equal(await viewer.evaluate(() => !!document.querySelector(
    '[aria-label="新增下级业务线 服务交付"], [aria-label="管理 复审业务 的节点授权"]')), false)

  const name = '节点委派模板 ' + suffix
  const template = await api('POST', '/templates', { spaceId: space.id, name, draftOnly: true })
  const draftPath = '/templates/' + template.id + '/draft'
  const blank = await api('GET', draftPath)
  await api('PUT', draftPath, {
    draftRevision: blank.draftRevision, name,
    definition: {
      ...blank.definition,
      fields: [{ id: 'evidence', key: 'evidence', name: '复审凭据', kind: 'text' }],
      forms: [{ id: 'review-form', key: 'review-form', name: '复审登记', typeId: 'issue', context: 'transition',
        fields: [{ fieldId: 'evidence', required: true }] }],
      types: [{ id: 'issue', key: 'issue', name: '事项', fieldBindings: [{ fieldId: 'evidence' }],
        roleIds: ['lead'], workflowIds: ['review-flow'], defaultWorkflowId: 'review-flow' }],
      roles: [{ id: 'lead', key: 'lead', name: '负责人', multiple: true }],
      workflows: [{
        id: 'review-flow', key: 'review-flow', name: '评审流程', initialStatusId: 'draft', transitions: [],
        statuses: [{ id: 'draft', name: '待开始', category: 'todo' }, { id: 'active', name: '处理中', category: 'in_progress' },
          { id: 'done', name: '完成', category: 'done' }],
        nodeFlow: {
          startNodeId: 'prepare', inProgressStatusId: 'active', completedStatusId: 'done',
          nodes: [
            { id: 'prepare', name: '事项准备', completion: 'any', roleIds: ['lead'] },
            { id: 'review', name: '业务复审', completion: 'all', roleIds: ['lead'], formId: 'review-form', returnToNodeIds: ['prepare'] },
          ],
          edges: [{ from: 'prepare', to: 'review' }],
        },
      }],
    },
  })
  await admin.navigate()
  await admin.click('main button', '配置项目模板')
  await admin.pick('当前空间', space.name)
  await admin.buttonByName('编辑草稿 ' + name)
  await admin.click('[aria-label="模板业务定义"] [role="tab"]', '工作流管理')
  await admin.buttonByName('编辑节点 业务复审')
  await admin.click('label', '限制业务线代办')
  await admin.click('button', '保存草稿')
  await admin.hasText('已保存草稿修订')
  const draft = await api('GET', draftPath)
  assert.equal(draft.definition.workflows[0].nodeFlow.nodes.find(({ id }) => id === 'review').restricted, true)
  await admin.click('button', '发布预检')
  await admin.hasText('发布预检通过')
  await admin.click('button', '发布模板')
  await admin.click('button', '确认发布')
  await admin.hasText('已发布「' + name + '」版本 1')

  const configuration = { name: '节点委派项目 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: 1 }
  const preview = await api('POST', '/projects:preview', configuration)
  const project = await api('POST', '/projects', { ...configuration, previewHash: preview.previewHash })
  const projectPath = '/projects/' + project.id
  for (const memberId of [memberA.id, memberB.id, actors.viewer]) {
    await api('PUT', projectPath + '/members/' + memberId, { role: 'editor' })
  }
  const create = title => api('POST', projectPath + '/records', {
    typeId: 'issue', title, businessLineId: child.id, roleAssignments: { lead: [actors.admin, actors.viewer] },
  })
  const item = await create('交付复审项')
  const itemPath = projectPath + '/records/' + item.id
  const flowPath = itemPath + '/node-flow'
  const node = (flow, id) => flow.nodes.find(({ nodeId }) => nodeId === id)
  async function openNodes(browser, record) {
    await browser.navigate()
    await browser.pick('当前项目', configuration.name)
    await browser.buttonByName('打开 ' + record.title)
    await browser.click('label', '节点流程')
  }
  async function disabledSubmit(browser) {
    await browser.waitFor(() => [...document.querySelectorAll('[role="dialog"] button')].some(
      button => button.innerText.trim() === '提交代确认' && button.disabled))
  }
  async function finishOverride(browser) {
    await browser.click(dialog + ' button', '提交代确认')
    await browser.waitFor(() => ![...document.querySelectorAll('[role="dialog"] button')].some(
      button => button.innerText.trim() === '提交代确认' && button.getClientRects().length))
  }
  const hasOverride = (browser, label) => browser.evaluate(label => [...document.querySelectorAll('button')].some(
    button => button.getAttribute('aria-label') === '代确认节点 ' + label && button.getClientRects().length), label)

  const delegate = await page('memberA')
  await openNodes(delegate, item)
  await delegate.buttonByName('代确认节点 事项准备')
  await disabledSubmit(delegate)
  await delegate.field('代确认原因', '替交付负责人完成准备', dialog)
  await finishOverride(delegate)
  const advanced = await api('GET', flowPath)
  assert.equal(node(advanced, 'review').state, 'active')
  await delegate.hasText('受限节点')
  assert.equal(await hasOverride(delegate, '业务复审'), false)
  const blocked = await api('POST', flowPath + '/nodes/review:act', {
    revision: advanced.revision, attempt: node(advanced, 'review').attempt, action: 'override_confirm', reason: '普通管理员',
  }, { role: 'memberA', status: 403 })
  assert.equal(blocked.code, 'business_line_node_override_forbidden')

  const firstVote = await api('POST', flowPath + '/nodes/review:act', {
    revision: advanced.revision, attempt: node(advanced, 'review').attempt, action: 'confirm',
  })
  const firstVoteAttempt = firstVote.attempts.find(({ nodeId }) => nodeId === 'review')
  assert.equal(node(firstVote, 'review').state, 'active')
  assert.deepEqual(firstVoteAttempt.votes.map(({ memberId }) => memberId), [actors.admin])

  const superDelegate = await page('memberB')
  await openNodes(superDelegate, item)
  await superDelegate.buttonByName('代确认节点 业务复审')
  await superDelegate.field('代确认原因', '替负责人完成受限复审', dialog)
  await disabledSubmit(superDelegate)
  await superDelegate.field('复审凭据', '复审通过，登记凭据', dialog)
  await finishOverride(superDelegate)
  const completed = await api('GET', flowPath)
  assert.equal(completed.status, 'done')
  assert.deepEqual(completed.attempts.find(({ nodeId }) => nodeId === 'review').votes, firstVoteAttempt.votes)
  assert.equal((await api('GET', itemPath)).values.evidence, '复审通过，登记凭据')
  const privateReason = '替负责人完成受限复审'
  const delegateHistory = await api('GET', itemPath + '/history', undefined, { role: 'memberB' })
  assert.ok(delegateHistory.items.some(entry => entry.type === 'work_item.node_confirmation_overridden' &&
    entry.actor.id === memberB.id && entry.changes.some(change => change.after === privateReason)))
  const otherHistory = await api('GET', itemPath + '/history', undefined, { role: 'memberA' })
  assert.ok(!JSON.stringify(otherHistory).includes(privateReason))

  await openDirectory(admin)
  await openRoster(parent)
  await admin.buttonByName('撤销授权 ' + memberA.name, dialog)
  await saveRoster()
  assert.deepEqual((await api('GET', rosterPath(parent))).grants, [])
  const next = await create('撤权后交付项目')
  await openNodes(delegate, next)
  await delegate.hasText('事项准备')
  assert.equal(await hasOverride(delegate, '事项准备'), false)
  const rejected = await api('POST', projectPath + '/records/' + next.id + '/node-flow/nodes/prepare:act', {
    revision: next.revision, attempt: 1, action: 'override_confirm', reason: '委派已撤销',
  }, { role: 'memberA', status: 403 })
  assert.equal(rejected.code, 'business_line_node_override_forbidden')

  for (const browser of [admin, viewer, delegate, superDelegate]) browser.assertHealthy()
  console.log('business line management: browser directory, roster conflict, inherited grants, restricted nodes, required fields, vote retention, audit privacy and revocation verified')
}
