import assert from 'node:assert/strict'
import { createProjectWithDefinition, startPilot } from './harness.mjs'

const dialog = '[role="dialog"]'
const spaceTabs = '[aria-label="空间配置栏目"] [role="tab"]'
const pilot = await startPilot('cross-space-flow')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ suffix, actors, api, page }) {
  const source = await api('POST', '/spaces', { name: '流程来源空间 ' + suffix })
  const target = await api('POST', '/spaces', { name: '流程接收空间 ' + suffix })
  await api('PUT', '/spaces/' + source.id + '/members/' + actors.memberA, { role: 'member' })
  await api('PUT', '/spaces/' + target.id + '/members/' + actors.memberA, { role: 'admin' })
  const screening = statusWorkflow('screening', '需求状态流', '待提交', '已提交', '已批准')
  const handling = statusWorkflow('handling', '交付状态流', '待接收', '已接收', '已交付')
  const review = {
    ...statusWorkflow('review', '送审节点流', '待处理', '审核中', '审核结束'),
    transitions: [],
    nodeFlow: {
      startNodeId: 'intake', inProgressStatusId: 'ready', completedStatusId: 'done',
      nodes: [
        { id: 'intake', name: '初审', completion: 'any', roleIds: ['reviewer'] },
        { id: 'signoff', name: '复核', completion: 'any', roleIds: ['reviewer'] },
      ],
      edges: [{ from: 'intake', to: 'signoff' }],
    },
  }
  const [sourceProject, targetProject] = await Promise.all([
    makeProject(source, 'demand', '需求', [screening, review], [{ id: 'reviewer', key: 'reviewer', name: '审核员' }]),
    makeProject(target, 'delivery', '交付', [handling]),
  ])
  await api('PUT', '/projects/' + targetProject.id + '/members/' + actors.memberA, { role: 'admin' })
  const relationPath = (space) => '/spaces/' + space.id + '/cross-space-relations'
  const relation = await api('POST', relationPath(source), {
    name: '需求联动交付', reverseName: '交付联动需求',
    source: { spaceId: source.id, projectId: sourceProject.id, typeId: 'demand', workflowIds: ['screening', 'review'] },
    target: { spaceId: target.id, projectId: targetProject.id, typeId: 'delivery', workflowIds: ['handling'] },
  })
  await api('POST', relationPath(target) + '/' + relation.id + ':accept', { expectedRevision: relation.revision }, { role: 'memberA' })
  await api('DELETE', '/spaces/' + source.id + '/members/' + actors.memberA)
  const sync = (space) => relationPath(space) + '/' + relation.id + '/sync'
  const forward = 'source_to_target'
  const reverse = 'target_to_source'

  const sender = await page('admin')
  const receiver = await page('memberA')
  await openFlows(sender, source)
  await sender.pick('授权的来源工作流', '需求状态流', false, dialog)
  await sender.pick('授权的来源工作流', '送审节点流', false, dialog)
  await sender.click(dialog + ' button', '保存流程授权')
  await sender.hasText('流程授权已更新。')
  const outbound = await config(target, forward, 'memberA')
  assert.deepEqual(outbound.sourceWorkflows.map(({ id }) => id).sort(), ['review', 'screening'])
  assert.equal(outbound.rule.revision, 0)
  assert.equal((await api('GET', sync(source))).items.find(item => item.direction === forward).grant.revision, 0)

  await openFlows(receiver, target)
  await configureRule(1, '提交需求时登记交付', '需求状态流', '待提交 → 已提交', '待接收 → 已接收')
  await configureRule(2, '初审完成时结束交付', '送审节点流', '初审', '已接收 → 已交付', '节点完成')
  await configureRule(3, '到达复核时登记交付', '送审节点流', '复核', '待接收 → 已接收', '节点到达')
  await receiver.click(dialog + ' button', '保存并启用自动推进')
  await receiver.hasText('流程联动已就绪')
  const ready = await config(target, forward, 'memberA')
  assert.equal(ready.rule.rules.length, 3)
  assert.ok(ready.rule.rules.every(({ id }) => /^[0-9a-f-]{36}$/.test(id)))

  const reverseConsent = await api('PUT', sync(target) + '/' + reverse + '/flow-grant', {
    expectedRevision: 0, enabled: true, workflowIds: ['handling'],
  }, { role: 'memberA' })
  assert.equal((await api('PUT', sync(source) + '/' + reverse + '/flow-rules', {
    expectedRevision: 0, expectedGrantRevision: reverseConsent.grant.revision, enabled: true,
    rules: [{ name: '接收交付后批准需求',
      source: { workflowId: 'handling', kind: 'status_transition', fromStatusId: 'todo', toStatusId: 'ready' },
      target: { workflowId: 'screening', fromStatusId: 'ready', toStatusId: 'done' } }],
  })).effective, true)

  const origin = await createRecord(sourceProject, 'demand', '需求一', 'screening')
  const nodeOrigin = await createRecord(sourceProject, 'demand', '审核需求', 'review', { reviewer: [actors.admin] })
  const [first, second] = await Promise.all([
    createRecord(targetProject, 'delivery', '交付一', 'handling'),
    createRecord(targetProject, 'delivery', '交付二', 'handling'),
  ])
  await link(origin, first)
  await link(nodeOrigin, first)
  await link(nodeOrigin, second)
  const originPath = recordPath(sourceProject, origin)
  const nodePath = recordPath(sourceProject, nodeOrigin) + '/node-flow'
  const firstPath = recordPath(targetProject, first)
  const secondPath = recordPath(targetProject, second)

  const submitted = await api('PATCH', originPath, { revision: origin.revision, status: 'ready' })
  await waitStatus(receiver, firstPath, 'ready')
  assert.equal((await api('GET', originPath)).revision, submitted.revision)
  assert.deepEqual((await api('GET', sync(source) + '/' + reverse + '/runs')).items, [])

  const nodeState = await api('GET', nodePath)
  const intake = nodeState.nodes.find(({ nodeId }) => nodeId === 'intake')
  await api('POST', nodePath + '/nodes/intake:act', { action: 'confirm', revision: nodeState.revision, attempt: intake.attempt })
  await waitStatus(receiver, firstPath, 'done')
  await waitStatus(receiver, secondPath, 'ready')
  const receipts = (await api('GET', sync(target) + '/' + forward + '/runs', undefined, { role: 'memberA' })).items
  assert.equal(receipts.filter(({ kind, status }) => kind === 'status_transition' && status === 'succeeded').length, 3)
  await receiver.click(dialog + ' button', '刷新回执')
  await receiver.hasText('已推进')
  const history = (await api('GET', firstPath + '/history', undefined, { role: 'memberA' })).items
  assert.equal(history.filter(({ type, actor }) => type === 'work_item.status_changed' && actor.name === '跨空间流程联动').length, 2)
  assert.deepEqual((await api('GET', sync(source) + '/' + reverse + '/runs')).items, [])
  await sender.click(dialog + ' button', '撤销流程授权')
  await sender.hasText('流程授权已更新。')
  const revoked = await config(target, forward, 'memberA')
  assert.equal(revoked.effective, false)
  assert.equal(revoked.sourceWorkflows?.length ?? 0, 0)
  assert.equal(revoked.rule.rules?.length ?? 0, 0)
  assert.equal((await config(target, reverse, 'memberA')).effective, true)
  assert.equal((await api('GET', firstPath)).status, 'done')
  console.log('cross-space flow: status, node completion and arrival drive target status, with audit, receipts and independent revocation')

  function statusWorkflow(id, name, initial, intermediate, final) {
    return { id, key: id, name, initialStatusId: 'todo', statuses: [
      { id: 'todo', name: initial, category: 'todo' },
      { id: 'ready', name: intermediate, category: 'in_progress' },
      { id: 'done', name: final, category: 'done' },
    ], transitions: [{ from: 'todo', to: 'ready' }, { from: 'ready', to: 'done' }] }
  }

  function makeProject(space, typeId, name, workflows, roles = []) {
    return createProjectWithDefinition(api, { name: space.name + '项目', spaceId: space.id }, { roles, workflows, types: [{
      id: typeId, key: typeId, name, roleIds: roles.map(({ id }) => id), fieldBindings: [],
      workflowIds: workflows.map(({ id }) => id), defaultWorkflowId: workflows[0].id,
    }] })
  }

  function recordPath(project, record) {
    return '/projects/' + project.id + '/records/' + record.id
  }
  async function createRecord(project, typeId, title, workflowId, roleAssignments) {
    return api('POST', '/projects/' + project.id + '/records', { typeId, title, workflowId, roleAssignments })
  }

  async function link(from, to) {
    return api('POST', recordPath(sourceProject, from) + '/cross-space-links', {
      relationId: relation.id, targetProjectId: targetProject.id, targetRecordId: to.id,
    })
  }

  async function config(space, direction, role) {
    return (await api('GET', sync(space) + '/flows', undefined, { role })).items.find((item) => item.direction === direction)
  }

  async function openFlows(browser, space) {
    await browser.navigate()
    await browser.click('aside button', '空间配置')
    await browser.pick('当前空间', space.name)
    await browser.click(spaceTabs, '跨空间关联')
    await browser.click('button', '配置方向联动')
    await browser.click(dialog + ' [role="tab"]', '流程联动')
  }

  async function configureRule(index, name, workflow, trigger, targetTransition, nodeEvent) {
    const scope = '[aria-label="流程规则 ' + index + '"]'
    await receiver.click(dialog + ' button', '新增流程规则')
    await receiver.field('流程规则名称', name, scope)
    await receiver.pick('来源工作流', workflow, false, scope)
    if (nodeEvent) await receiver.pick('触发事件', nodeEvent, false, scope)
    await receiver.pick(nodeEvent ? '来源节点' : '来源状态流转', trigger, false, scope)
    await receiver.pick('目标工作流', '交付状态流', false, scope)
    await receiver.pick('目标状态流转', targetTransition, false, scope)
  }

  async function waitStatus(browser, path, status) {
    return browser.waitFor(async (path, status) => {
      const response = await fetch('/open/v1' + path)
      return response.ok && (await response.json()).status === status
    }, path, status)
  }
}
