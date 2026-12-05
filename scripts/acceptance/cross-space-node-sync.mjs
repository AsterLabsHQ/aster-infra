import assert from 'node:assert/strict'
import { createProjectWithDefinition, startPilot } from './harness.mjs'

const dialog = '[role="dialog"]'
const spaceTabs = '[aria-label="空间配置栏目"] [role="tab"]'
const pilot = await startPilot('cross-space-node-sync')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ suffix, actors, api, page }) {
  const source = await api('POST', '/spaces', { name: '节点同步来源 ' + suffix })
  const target = await api('POST', '/spaces', { name: '节点同步接收 ' + suffix })
  await api('PUT', '/spaces/' + source.id + '/members/' + actors.memberA, { role: 'member' })
  await api('PUT', '/spaces/' + target.id + '/members/' + actors.memberA, { role: 'admin' })
  const sourceWorkflow = makeWorkflow('source-nodes', '源节点流', [
    { id: 'first', name: '来源一', completion: 'any', assigneeMode: 'direct' },
    { id: 'second', name: '来源二', completion: 'any', assigneeMode: 'direct' },
    { id: 'third', name: '来源三', completion: 'any', assigneeMode: 'direct' },
  ])
  const targetWorkflow = makeWorkflow('target-nodes', '目标节点流', [
    { id: 'accept', name: '接收人员', completion: 'any', roleIds: ['lead', 'reviewer'] },
    { id: 'plan', name: '安排实施', completion: 'any', assigneeMode: 'direct' },
  ])
  const roles = [
    { id: 'lead', key: 'lead', name: '负责人' },
    { id: 'reviewer', key: 'reviewer', name: '审核人员', multiple: true },
  ]
  const [sourceProject, targetProject] = await Promise.all([
    makeProject(source, 'demand', '来源事项', sourceWorkflow),
    makeProject(target, 'delivery', '接收事项', targetWorkflow, roles),
  ])
  await api('PUT', '/projects/' + targetProject.id + '/members/' + actors.memberA, { role: 'admin' })
  const definition = async project => (await api('GET', '/projects/' + project.id + '/definition-releases?limit=1')).items[0]
  const [sourceDefinition, targetDefinition] = await Promise.all([definition(sourceProject), definition(targetProject)])

  const relationPath = (space) => '/spaces/' + space.id + '/cross-space-relations'
  const relation = await api('POST', relationPath(source), {
    name: '来源交付同步', reverseName: '接收交付同步',
    source: { spaceId: source.id, projectId: sourceProject.id, typeId: 'demand', workflowIds: [sourceWorkflow.id] },
    target: { spaceId: target.id, projectId: targetProject.id, typeId: 'delivery', workflowIds: [targetWorkflow.id] },
  })
  await api('POST', relationPath(target) + '/' + relation.id + ':accept', { expectedRevision: relation.revision }, { role: 'memberA' })
  await api('DELETE', '/spaces/' + source.id + '/members/' + actors.memberA)
  const syncPath = (space) => relationPath(space) + '/' + relation.id + '/sync'
  const forward = 'source_to_target'
  const sender = await page('admin')
  const receiver = await page('memberA')
  const initial = await direction(target, 'memberA')
  assert.equal(initial.definitionRevision, targetDefinition.revision)
  assert.deepEqual(initial.sourceNodes ?? [], [])
  assert.equal(initial.rule.revision, 0)

  await openNodeSync(sender, source)
  await sender.pick('授权来源节点', '源节点流 · 来源一', false, dialog)
  await sender.pick('授权来源节点', '源节点流 · 来源二', false, dialog)
  await setCheckbox(sender, '同步排期 源节点流 · 来源二', true)
  await sender.click(dialog + ' button', '保存节点授权')
  await waitDirection(sender, source, 'grant', 1)
  const authorized = await direction(target, 'memberA')
  assert.equal(authorized.grant.current, true)
  assert.deepEqual(authorized.sourceNodes.map(({ nodeId }) => nodeId).sort(), ['first', 'second'])
  assert.deepEqual(authorized.grant.nodes.map(({ nodeId, includeSchedule }) => [nodeId, includeSchedule]).sort(),
    [['first', false], ['second', true]])
  assert.equal(authorized.effective, false)

  await openNodeSync(receiver, target)
  const first = await insertRule(receiver, 1, '只接收审核人员', '源节点流 · 来源一', '目标节点流 · 接收人员')
  await receiver.pick('目标联动角色', '审核人员', false, first)
  const second = await insertRule(receiver, 2, '同步实施人员和排期', '源节点流 · 来源二', '目标节点流 · 安排实施')
  await receiver.pick('同步内容', '同步负责人与排期', false, second)
  await receiver.click(dialog + ' button', '保存并启用节点规则')
  await waitDirection(receiver, target, 'rule', 1)
  await receiver.hasText('配置有效')
  const configured = await direction(target, 'memberA')
  assert.equal(configured.effective, true)
  assert.equal(configured.rule.grantRevision, authorized.grant.revision)
  assert.deepEqual(configured.rule.rules.map(({ mode, source, target, targetRoleId }) =>
    [mode, source.nodeId, target.nodeId, targetRoleId ?? '']).sort(),
  [['assignees', 'first', 'accept', 'reviewer'], ['assignees_and_schedule', 'second', 'plan', '']])
  assert.ok(configured.rule.rules.every(({ id }) => /^[0-9a-f-]{36}$/.test(id)))
  const sourceView = await direction(source, 'admin')
  assert.equal(sourceView.definitionRevision, sourceDefinition.revision)
  assert.deepEqual(sourceView.rule.rules ?? [], [])
  assert.deepEqual(sourceView.targetNodes ?? [], [])

  await api('PUT', '/projects/' + sourceProject.id + '/members/' + actors.memberA, { role: 'editor' })
  const sourceRecords = '/projects/' + sourceProject.id + '/records'
  const targetRecords = '/projects/' + targetProject.id + '/records'
  const from = await api('POST', sourceRecords, { typeId: 'demand', title: '等待同步的需求' })
  const to = await api('POST', targetRecords, { typeId: 'delivery', title: '同步接收事项', roleAssignments: { lead: [actors.admin] } })
  const sourceRecord = sourceRecords + '/' + from.id
  const targetRecord = targetRecords + '/' + to.id
  const targetRole = { role: 'memberA' }
  await api('POST', sourceRecord + '/cross-space-links', {
    relationId: relation.id, targetProjectId: targetProject.id, targetRecordId: to.id,
  })

  await setOwners('first', [actors.memberA])
  await waitForNodeRuns(1)
  const received = await api('GET', targetRecord, undefined, targetRole)
  assert.deepEqual(received.roleAssignments.reviewer, [actors.memberA])
  assert.deepEqual(received.roleAssignments.lead, [actors.admin])
  assert.deepEqual((await api('GET', targetRecord + '/plan', undefined, targetRole)).settings.nodeSchedules, [])

  await setOwners('second', [actors.memberA])
  await waitForNodeRuns(2)
  const beforePlan = await api('GET', sourceRecord + '/plan')
  const nextSchedule = { startDate: '2026-12-02', dueDate: '2026-12-04', estimateMinutes: 120 }
  await api('PUT', sourceRecord + '/plan', {
    recordRevision: beforePlan.recordRevision, revision: beforePlan.settings.revision, milestones: [],
    nodeSchedules: [
      { nodeId: 'first', schedule: { startDate: '2026-11-30', dueDate: '2026-11-30' } },
      { nodeId: 'second', schedule: nextSchedule },
    ],
  })
  await waitForNodeRuns(3)
  const targetPlan = await api('GET', targetRecord + '/plan', undefined, targetRole)
  assert.deepEqual(targetPlan.settings.nodeSchedules, [{ nodeId: 'plan', schedule: nextSchedule }])
  assert.deepEqual(targetPlan.rows.find(({ nodeId }) => nodeId === 'plan').assigneeIds, [actors.memberA])
  await receiver.click(dialog + ' button', '刷新回执')
  await receiver.hasText('节点已同步')

  await sender.click(dialog + ' button', '撤销节点授权')
  await waitDirection(sender, source, 'grant', 2)
  const revoked = await direction(target, 'memberA')
  assert.equal(revoked.effective, false)
  assert.deepEqual(revoked.sourceNodes ?? [], [])
  assert.deepEqual(revoked.rule.rules ?? [], [])
  assert.equal(revoked.rule.revision, configured.rule.revision)
  await receiver.click(dialog + ' button', '刷新节点配置')
  await receiver.waitFor((scope) => {
    const body = document.querySelector(scope)?.innerText ?? ''
    return !body.includes('配置有效') && !body.includes('只接收审核人员')
  }, dialog)
  await sender.click(dialog + ' button', '保存节点授权')
  await waitDirection(sender, source, 'grant', 3)
  await receiver.click(dialog + ' button', '刷新节点配置')
  await receiver.hasText('规则待确认')
  await receiver.buttonByName('移除节点规则 2', dialog)
  await receiver.buttonByName('移除节点规则 1', dialog)
  await receiver.click(dialog + ' button', '清空节点规则')
  await waitDirection(receiver, target, 'rule', 2)
  const cleared = await direction(target, 'memberA')
  assert.equal(cleared.rule.enabled, false)
  assert.equal(cleared.effective, false)
  assert.deepEqual(cleared.rule.rules ?? [], [])
  assert.equal(cleared.grant.current, true)
  console.log('cross-space node sync: both receiver modes, linked role assignment, targeted schedule, browser receipts, revocation and clearing rules')

  async function setOwners(nodeId, memberIds) {
    const current = await api('GET', sourceRecord + '/node-flow')
    return api('PUT', sourceRecord + '/node-flow/nodes/' + nodeId + '/assignees', { revision: current.revision, memberIds })
  }

  async function waitForNodeRuns(expected) {
    const path = syncPath(target) + '/' + forward + '/runs'
    await receiver.waitFor(async (path, expected) => {
      const response = await fetch('/open/v1' + path)
      if (!response.ok) return false
      const { items } = await response.json()
      return items.length === expected && items.every(({ kind, status }) => kind === 'node_sync' && status === 'succeeded')
    }, path, expected)
  }

  async function direction(space, role) {
    return (await api('GET', syncPath(space) + '/nodes', undefined, { role })).items.find((item) => item.direction === forward)
  }

  async function waitDirection(browser, space, section, revision) {
    return browser.waitFor(async (path, direction, section, revision) => {
      const response = await fetch('/open/v1' + path)
      if (!response.ok) return false
      const { items } = await response.json()
      return items.some((item) => item.direction === direction && item[section].revision === revision)
    }, syncPath(space) + '/nodes', forward, section, revision)
  }

  async function openNodeSync(browser, space) {
    await browser.navigate()
    await browser.click('aside button', '空间配置')
    await browser.pick('当前空间', space.name)
    await browser.click(spaceTabs, '跨空间关联')
    await browser.click('button', '配置方向联动')
    await browser.click(dialog + ' [role="tab"]', '节点同步')
  }

  async function setCheckbox(browser, label, wanted) {
    await browser.waitFor((scope, label, wanted) => {
      const input = [...(document.querySelector(scope)?.querySelectorAll('input[type="checkbox"]') ?? [])]
        .find((item) => !item.disabled && (item.getAttribute('aria-label') === label ||
          [...(item.labels ?? [])].some((candidate) => candidate.textContent.trim() === label)))
      if (!input) return false
      if (input.checked !== wanted) input.click()
      return input.checked === wanted
    }, dialog, label, wanted)
  }

  async function insertRule(browser, index, name, source, target) {
    await browser.click(dialog + ' button', '新增节点规则')
    const scope = '[aria-label="节点规则 ' + index + '"]'
    await browser.field('节点规则名称', name, scope)
    await browser.pick('来源节点', source, false, scope)
    await browser.pick('目标节点', target, false, scope)
    return scope
  }

  function makeProject(space, id, name, workflow, roles = []) {
    return createProjectWithDefinition(api, { name: space.name + '项目', spaceId: space.id }, {
      roles, workflows: [workflow], types: [{
        id, key: id, name, roleIds: roles.map(({ id }) => id), fieldBindings: [],
        workflowIds: [workflow.id], defaultWorkflowId: workflow.id,
      }],
    })
  }
}

function makeWorkflow(id, name, nodes) {
  return {
    id, key: id, name, initialStatusId: 'todo',
    statuses: [
      { id: 'todo', name: '待处理', category: 'todo' },
      { id: 'active', name: '处理中', category: 'in_progress' },
      { id: 'done', name: '已结束', category: 'done' },
    ],
    transitions: [],
    nodeFlow: {
      startNodeId: nodes[0].id, inProgressStatusId: 'active', completedStatusId: 'done',
      nodes, edges: nodes.slice(1).map((node, index) => ({ from: nodes[index].id, to: node.id })),
    },
  }
}
