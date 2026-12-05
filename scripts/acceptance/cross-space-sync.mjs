import assert from 'node:assert/strict'
import { createProjectWithDefinition, startPilot } from './harness.mjs'

const spaceTabs = '[aria-label="空间配置栏目"] [role="tab"]'
const dialog = '[role="dialog"]'

const pilot = await startPilot('cross-space-sync')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ suffix, actors, api, page }) {
  const source = await api('POST', '/spaces', { name: '研发输入空间 ' + suffix })
  const target = await api('POST', '/spaces', { name: '版本交付空间 ' + suffix })
  const third = await api('POST', '/spaces', { name: '独立空间 ' + suffix })
  await api('PUT', '/spaces/' + source.id + '/members/' + actors.memberA, { role: 'member' })
  await api('PUT', '/spaces/' + target.id + '/members/' + actors.memberA, { role: 'admin' })
  await api('PUT', '/spaces/' + third.id + '/members/' + actors.viewer, { role: 'admin' })

  const [sourceProject, targetProject] = await Promise.all([
    makeProject(source, 'demand', '需求', '研发流程', [
      select('priority', '需求优先级', [['urgent', '紧急'], ['routine', '常规']]),
      { id: 'notes', key: 'notes', name: '未授权说明', kind: 'text' },
    ]),
    makeProject(target, 'delivery', '交付', '交付流程', [
      select('urgency', '交付紧迫度', [['p0', '立即'], ['p1', '排期']]),
      { id: 'internal', key: 'internal', name: '本地交付备注', kind: 'text' },
    ]),
  ])
  await api('PUT', '/projects/' + targetProject.id + '/members/' + actors.memberA, { role: 'admin' })
  const relations = space => '/spaces/' + space.id + '/cross-space-relations'
  const link = await api('POST', relations(source), {
    name: '需求对接交付', reverseName: '交付关联需求',
    source: { spaceId: source.id, projectId: sourceProject.id, typeId: 'demand', workflowIds: ['delivery'] },
    target: { spaceId: target.id, projectId: targetProject.id, typeId: 'delivery', workflowIds: ['delivery'] },
  })
  const active = await api('POST', relations(target) + '/' + link.id + ':accept',
    { expectedRevision: link.revision }, { role: 'memberA' })
  const sync = space => relations(space) + '/' + link.id + '/sync'
  const forward = '/source_to_target'
  const reverse = '/target_to_source'
  const sourceAdmin = await page('admin')
  const targetAdmin = await page('memberA')

  await api('GET', sync(source), undefined, { role: 'memberA', status: 403 })
  await api('GET', sync(third), undefined, { role: 'viewer', status: 404 })
  await api('PUT', sync(target) + forward + '/grant', {
    expectedRevision: 0, enabled: true, workflowIds: ['delivery'], fieldIds: ['priority'],
  }, { role: 'memberA', status: 403 })
  await api('PUT', sync(source) + forward + '/rule', {
    expectedRevision: 0, expectedGrantRevision: 0, enabled: false,
  }, { status: 403 })
  await api('DELETE', '/spaces/' + source.id + '/members/' + actors.memberA)
  const initial = await readDirection(target, 'source_to_target', 'memberA')
  assert.equal(initial.effective, false)
  assert.equal(initial.grant.revision, 0)
  assert.equal(initial.sourceFields, undefined)

  await openSync(sourceAdmin, source)
  await sourceAdmin.click(dialog + ' [role="tab"]', '发出授权')
  await sourceAdmin.pick('同步流程', '研发流程', false, dialog)
  await sourceAdmin.pick('授权字段', '需求优先级', false, dialog)
  await sourceAdmin.click(dialog + ' button', '保存方向授权')
  const sent = await waitDirection(sourceAdmin, forward, 1)
  assert.deepEqual(sent.grant.fields.map(({ id }) => id), ['priority'])
  const permitted = await readDirection(target, 'source_to_target', 'memberA')
  assert.deepEqual(permitted.grant.fields.map(({ id }) => id), ['priority'])
  assert.equal(permitted.sourceFields, undefined)
  assert.equal(permitted.effective, false)

  await openSync(targetAdmin, target)
  await targetAdmin.click(dialog + ' [role="tab"]', '接收映射')
  await targetAdmin.click(dialog + ' button', '新增字段映射')
  await targetAdmin.pick('来源字段', '需求优先级', false, dialog)
  await targetAdmin.pick('目标字段', '交付紧迫度', false, dialog)
  await targetAdmin.pick('目标选项 · 紧急', '立即', false, dialog)
  await targetAdmin.pick('目标选项 · 常规', '排期', false, dialog)
  await setMappingEnabled(targetAdmin)
  await targetAdmin.click(dialog + ' button', '保存字段映射')
  const received = await waitDirection(targetAdmin, forward, 1, 1)
  assert.equal(received.effective, true)
  await targetAdmin.hasText('配置已就绪')
  assert.deepEqual(received.rule.mappings, [{
    sourceFieldId: 'priority', targetFieldId: 'urgency', options: { urgent: 'p0', routine: 'p1' },
  }])
  const senderView = await readDirection(source, 'source_to_target')
  assert.equal(senderView.rule.mappings, undefined)
  assert.equal(senderView.targetFields, undefined)
  assert.equal((await readDirection(target, 'target_to_source', 'memberA')).grant.revision, 0)

  const opposite = await api('PUT', sync(target) + reverse + '/grant', {
    expectedRevision: 0, enabled: true, workflowIds: ['delivery'], fieldIds: ['urgency'],
  }, { role: 'memberA' })
  const oppositeRule = await api('PUT', sync(source) + reverse + '/rule', {
    expectedRevision: 0, expectedGrantRevision: opposite.grant.revision, enabled: true,
    mappings: [{ sourceFieldId: 'urgency', targetFieldId: 'priority', options: { p0: 'urgent', p1: 'routine' } }],
  })
  assert.equal(oppositeRule.effective, true)

  await api('PUT', '/spaces/' + target.id + '/members/' + actors.memberB, { role: 'admin' })
  const demand = await api('POST', '/projects/' + sourceProject.id + '/records', { typeId: 'demand', title: '需求样例' })
  const delivery = await api('POST', '/projects/' + targetProject.id + '/records', { typeId: 'delivery', title: '交付样例' })
  const demandPath = '/projects/' + sourceProject.id + '/records/' + demand.id
  const deliveryPath = '/projects/' + targetProject.id + '/records/' + delivery.id
  const edgePath = demandPath + '/cross-space-links'
  const edge = await api('POST', edgePath, { relationId: link.id, targetProjectId: targetProject.id, targetRecordId: delivery.id })
  const incomingRuns = sync(target) + forward + '/runs'
  const oppositeRuns = sync(source) + reverse + '/runs'
  const forwardEdit = await api('PATCH', demandPath, { revision: demand.revision, values: { priority: 'urgent' } })
  const syncedTarget = await waitValue(targetAdmin, deliveryPath, 'urgency', 'p0')
  await waitReceipt(targetAdmin, incomingRuns, 'succeeded')
  await targetAdmin.click(dialog + ' button', '刷新回执')
  await targetAdmin.hasText('已同步')
  const receipts = (await api('GET', incomingRuns, undefined, { role: 'memberA' })).items
  assert.equal(receipts.length, 1)
  assert.ok(receipts[0].finishedAt)
  assert.ok(Object.keys(receipts[0]).every(key => ['id', 'status', 'code', 'attempts', 'createdAt', 'finishedAt'].includes(key)))
  assert.deepEqual((await api('GET', incomingRuns, undefined, { role: 'memberB' })).items, [])
  await api('GET', sync(source) + forward + '/runs', undefined, { status: 403 })
  assert.deepEqual((await api('GET', oppositeRuns)).items, [])
  const deliveryHistory = (await api('GET', deliveryPath + '/history', undefined, { role: 'memberA' })).items
  const syncChange = deliveryHistory.find(item => item.actor.id === 'cross-space-sync')
  assert.equal(syncChange?.actor.kind, 'system')
  assert.deepEqual(syncChange?.data.fieldIds, ['urgency'])
  assert.equal(syncChange.changes[0].after, 'p0')
  assert.equal((await api('GET', demandPath)).revision, forwardEdit.revision)

  await api('PATCH', deliveryPath, { revision: syncedTarget.revision, values: { urgency: 'p1' } }, { role: 'memberA' })
  const syncedDemand = await waitValue(sourceAdmin, demandPath, 'priority', 'routine')
  await waitReceipt(sourceAdmin, oppositeRuns, 'succeeded')

  await sourceAdmin.click(dialog + ' button', '撤销方向授权')
  const revoked = await waitDirection(sourceAdmin, forward, 2, 1)
  assert.equal(revoked.grant.enabled, false)
  assert.equal(revoked.effective, false)
  const revokedReceiver = await readDirection(target, 'source_to_target', 'memberA')
  assert.equal(revokedReceiver.grant.fields?.length ?? 0, 0)
  assert.equal(revokedReceiver.rule.mappings?.length ?? 0, 0)
  assert.equal((await readDirection(target, 'target_to_source', 'memberA')).effective, true)
  assert.equal((await api('GET', edgePath)).items[0].id, edge.id)
  await api('PATCH', demandPath, { revision: syncedDemand.revision, values: { priority: 'urgent' } })
  assert.equal((await api('GET', incomingRuns, undefined, { role: 'memberA' })).items.length, 1)
  assert.equal((await api('GET', deliveryPath, undefined, { role: 'memberA' })).values.urgency, 'p1')
  await targetAdmin.buttonByName('关闭跨空间联动配置', dialog)
  await targetAdmin.click('button', '配置方向联动')
  await targetAdmin.click(dialog + ' [role="tab"]', '接收映射')
  await targetAdmin.hasText('等待来源空间提供有效的方向授权。')

  const restored = await api('PUT', sync(source) + forward + '/grant', {
    expectedRevision: 2, enabled: true, workflowIds: ['delivery'], fieldIds: ['priority'],
  })
  assert.equal(restored.grant.revision, 3)
  assert.equal(restored.effective, false)
  await api('PUT', sync(target) + forward + '/rule', {
    expectedRevision: 1, expectedGrantRevision: 1, enabled: true, mappings: received.rule.mappings,
  }, { role: 'memberA', status: 409 })
  const confirmed = await api('PUT', sync(target) + forward + '/rule', {
    expectedRevision: 1, expectedGrantRevision: 3, enabled: true, mappings: received.rule.mappings,
  }, { role: 'memberA' })
  assert.equal(confirmed.effective, true)
  await api('POST', relations(source) + '/' + link.id + ':revoke', { expectedRevision: active.revision })
  await openSync(targetAdmin, target, '查看联动配置')
  await targetAdmin.click(dialog + ' [role="tab"]', '接收映射')
  await targetAdmin.click(dialog + ' button', '停用字段映射')
  const stopped = await waitDirection(targetAdmin, forward, 3, 3)
  assert.equal(stopped.rule.enabled, false)
  assert.equal(stopped.effective, false)
  assert.equal(stopped.rule.mappings?.length ?? 0, 0)
  console.log('cross-space sync: bidirectional field writeback, scoped receipts, system history, revocation and historical stop')

  function select(id, name, options) {
    return { id, key: id, name, kind: 'select', options: options.map(([id, label]) => ({ id, label })) }
  }

  function makeProject(space, type, name, workflowName, fields) {
    return createProjectWithDefinition(api, { name: space.name + '项目', spaceId: space.id }, {
      fields,
      types: [{
        id: type, key: type, name, workflowIds: ['delivery', 'backlog'], defaultWorkflowId: 'delivery',
        fieldBindings: fields.map(({ id }) => ({ fieldId: id })), roleIds: [],
      }],
      workflows: [['delivery', workflowName], ['backlog', '范围外流程']].map(([id, name]) => ({
        id, key: id, name, initialStatusId: 'todo', statuses: [{ id: 'todo', name: '待开始', category: 'todo' }], transitions: [],
      })),
    })
  }

  async function openSync(browser, space, action = '配置方向联动') {
    await browser.navigate()
    await browser.click('aside button', '空间配置')
    await browser.pick('当前空间', space.name)
    await browser.click(spaceTabs, '跨空间关联')
    await browser.click('button', action)
  }

  async function setMappingEnabled(browser) {
    await browser.waitFor(scope => {
      const input = [...(document.querySelector(scope)?.querySelectorAll('input[type="checkbox"]') ?? [])]
        .find(element => [...(element.labels ?? [])].some(label => label.innerText.trim() === '启用字段映射'))
      if (!input || input.disabled) return false
      if (!input.checked) input.click()
      return true
    }, dialog)
  }

  async function readDirection(space, direction, role) {
    return (await api('GET', sync(space), undefined, { role })).items.find(item => item.direction === direction)
  }

  async function waitValue(browser, record, field, expected) {
    return browser.waitFor(async (record, field, expected) => {
      const response = await fetch('/open/v1' + record)
      if (!response.ok) return false
      const item = await response.json()
      return item.values?.[field] === expected ? item : false
    }, record, field, expected)
  }

  async function waitReceipt(browser, endpoint, status) {
    return browser.waitFor(async (endpoint, status) => {
      const response = await fetch('/open/v1' + endpoint)
      if (!response.ok) return false
      const { items } = await response.json()
      return items.find(item => item.status === status) ?? false
    }, endpoint, status)
  }

  async function waitDirection(browser, direction, grantRevision, ruleRevision) {
    const path = '/open/v1' + sync(browser === sourceAdmin ? source : target)
    return browser.waitFor(async (path, direction, grantRevision, ruleRevision) => {
      const response = await fetch(path)
      if (!response.ok) return false
      const { items } = await response.json()
      const item = items.find(item => '/' + item.direction === direction)
      return item?.grant.revision === grantRevision && (ruleRevision === null || item.rule.revision === ruleRevision)
        ? item : false
    }, path, direction, grantRevision, ruleRevision ?? null)
  }
}
