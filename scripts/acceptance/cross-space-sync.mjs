import assert from 'node:assert/strict'
import { createProjectWithDefinition, startPilot } from './harness.mjs'
import { waitForRead } from './cross-helpers.mjs'

await run(await startPilot('cross-space-sync'))

async function run({ suffix, actors, api }) {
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

  const sent = await api('PUT', sync(source) + forward + '/grant', {
    expectedRevision: 0, enabled: true, workflowIds: ['delivery'], fieldIds: ['priority'],
  })
  assert.equal(sent.grant.revision, 1)
  assert.deepEqual(sent.grant.fields.map(({ id }) => id), ['priority'])
  const permitted = await readDirection(target, 'source_to_target', 'memberA')
  assert.deepEqual(permitted.grant.fields.map(({ id }) => id), ['priority'])
  assert.equal(permitted.sourceFields, undefined)
  assert.equal(permitted.effective, false)

  await api('PUT', sync(target) + forward + '/rule', {
    expectedRevision: 0, expectedGrantRevision: sent.grant.revision, enabled: true,
    mappings: [{ sourceFieldId: 'priority', targetFieldId: 'urgency', options: { urgent: 'p0', routine: 'p1' } }],
  }, { role: 'memberA' })
  const received = await readDirection(target, 'source_to_target', 'memberA')
  assert.equal(received.effective, true)
  assert.equal(received.rule.revision, 1)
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
  const syncedTarget = await waitForRead(api, deliveryPath, record => record.values?.urgency === 'p0')
  const { items: receipts } = await waitForRead(api, incomingRuns, page => page.items.some(item => item.status === 'succeeded'))
  assert.equal(receipts.length, 1)
  assert.ok(receipts[0].finishedAt)
  assert.ok(Object.keys(receipts[0]).every(key => ['id', 'status', 'code', 'attempts', 'createdAt', 'finishedAt'].includes(key)))
  const deniedRuns = await api('GET', incomingRuns, undefined, { role: 'memberB', status: 404 })
  assert.equal(deniedRuns.code, 'project_not_found')
  assert.equal(deniedRuns.items, undefined)
  await api('GET', sync(source) + forward + '/runs', undefined, { status: 403 })
  assert.deepEqual((await api('GET', oppositeRuns)).items, [])
  const deliveryHistory = (await api('GET', deliveryPath + '/history', undefined, { role: 'memberA' })).items
  const syncChange = deliveryHistory.find(item => item.actor.id === 'cross-space-sync')
  assert.equal(syncChange?.actor.kind, 'system')
  assert.deepEqual(syncChange?.data.fieldIds, ['urgency'])
  assert.equal(syncChange.changes[0].after, 'p0')
  assert.equal((await api('GET', demandPath)).revision, forwardEdit.revision)

  await api('PATCH', deliveryPath, { revision: syncedTarget.revision, values: { urgency: 'p1' } }, { role: 'memberA' })
  const syncedDemand = await waitForRead(api, demandPath, record => record.values?.priority === 'routine', 'admin')
  await waitForRead(api, oppositeRuns, page => page.items.some(item => item.status === 'succeeded'), 'admin')

  const revoked = await api('PUT', sync(source) + forward + '/grant', {
    expectedRevision: sent.grant.revision, enabled: false,
  })
  assert.equal(revoked.grant.revision, 2)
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
  const stopped = await api('PUT', sync(target) + forward + '/rule', {
    expectedRevision: confirmed.rule.revision, expectedGrantRevision: confirmed.grant.revision, enabled: false,
  }, { role: 'memberA' })
  assert.equal(stopped.rule.revision, 3)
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

  async function readDirection(space, direction, role) {
    return (await api('GET', sync(space), undefined, { role })).items.find(item => item.direction === direction)
  }
}
