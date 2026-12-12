import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createProjectWithDefinition, startPilot } from './harness.mjs'

await run(await startPilot('detail-relation-actions'))

async function run({ suffix, actors, api }) {
  const space = await api('POST', '/spaces', { name: '关联操作空间 ' + suffix })
  const rootType = { id: 'issue', key: 'issue', name: '需求', fieldBindings: [], roleIds: [], workflowIds: [], detailFormId: 'issue-detail' }
  const peerType = { id: 'defect', key: 'defect', name: '缺陷', fieldBindings: [{ fieldId: 'bucket' }],
    roleIds: [], workflowIds: [], visibility: 'participants' }
  const columns = [{ kind: 'title' }, { kind: 'status' }]
  const sourceId = 'primary'
  const views = [
    { id: 'outbound-view', name: '需求关联的缺陷', columns, sources: [{ id: sourceId, name: '产生缺陷',
      relationId: 'origin', direction: 'outbound', filter: { fieldId: 'bucket', operator: 'eq', value: '纳入' } }] },
    { id: 'inbound-view', name: '引用需求的缺陷', columns, sources: [{ id: sourceId, name: '引用缺陷', relationId: 'reference', direction: 'inbound' }] },
  ]
  const project = await createProjectWithDefinition(api, { name: '关联操作项目 ' + suffix, spaceId: space.id }, {
    types: [rootType, peerType],
    fields: [{ id: 'bucket', key: 'bucket', name: '纳入标记', kind: 'text' }],
    relations: [
      { id: 'origin', name: '产生缺陷', reverseName: '需求来源', sourceTypeId: rootType.id, targetTypeId: peerType.id, sourceMax: 2 },
      { id: 'reference', name: '引用需求', reverseName: '引用缺陷', sourceTypeId: peerType.id, targetTypeId: rootType.id },
    ],
    forms: [{ id: 'issue-detail', key: 'issue-detail', name: '需求详情', typeId: rootType.id, context: 'detail', fields: [],
      detailLayout: { tabs: [{ id: 'related', name: '需求关联', groups: [], relatedViews: views }] } }],
  })
  const path = '/projects/' + project.id
  const records = path + '/records'
  await api('PUT', path + '/members/' + actors.memberA, { role: 'editor' })
  await api('PUT', path + '/members/' + actors.viewer, { role: 'viewer' })
  const anchor = await api('POST', records, { typeId: rootType.id, title: '关联动作需求' })
  const existing = await api('POST', records, { typeId: peerType.id, title: '查找这个已有缺陷', assigneeIds: [actors.memberA],
    values: { bucket: '纳入' } })
  const excluded = await api('POST', records, { typeId: peerType.id, title: '查找这个不符合筛选的缺陷', assigneeIds: [actors.memberA],
    values: { bucket: '排除' } })
  await api('POST', records, { typeId: peerType.id, title: '查找这个受限缺陷', values: { bucket: '纳入' } })
  const member = { role: 'memberA' }
  const anchorLinks = records + '/' + anchor.id + '/links'
  const candidates = await api('GET', records + '/' + anchor.id + '/link-candidates?' + new URLSearchParams({ viewId: views[0].id, sourceId, search: '查找这个' }),
    undefined, { role: 'memberA' })
  assert.deepEqual(candidates.items.map(({ id }) => id), [existing.id], 'Only the visible candidate satisfying the saved filter is selectable')
  const scope = { viewId: views[0].id, sourceId, expectedConfigRevision: candidates.configRevision,
    expectedFormId: candidates.formId, expectedAnchorRevision: candidates.anchorRevision }
  const rejectedLink = await api('POST', anchorLinks, {
    ...scope, recordId: excluded.id,
  }, { role: 'memberA', status: 409 })
  assert.equal(rejectedLink.code, 'record_link_view_filter_mismatch')
  const staleLink = await api('POST', anchorLinks, {
    ...scope, recordId: existing.id, expectedConfigRevision: candidates.configRevision + 1,
  }, { role: 'memberA', status: 409 })
  assert.equal(staleLink.code, 'stale_config_revision')
  const changedForm = await api('POST', anchorLinks, {
    ...scope, recordId: existing.id, expectedFormId: 'other-form',
  }, { role: 'memberA', status: 409 })
  assert.equal(changedForm.code, 'stale_record_link_view')
  await api('POST', anchorLinks, { ...scope, recordId: existing.id }, { role: 'viewer', status: 403 })
  // A bounded relation requires project administration on the existing anchor.
  const denied = await api('POST', anchorLinks, { ...scope, recordId: existing.id }, { ...member, status: 403 })
  assert.equal(denied.code, 'record_link_capacity_forbidden')
  const boundedSource = records + '/' + anchor.id + '/related-views/' + views[0].id + '/sources/' + sourceId
  await api('GET', boundedSource + '/create-options', undefined, { role: 'viewer', status: 403 })
  const deniedBatch = await api('POST', boundedSource + ':attach', {
    items: [{ projectId: project.id, recordId: existing.id }],
    localGuard: { expectedConfigRevision: scope.expectedConfigRevision, expectedFormId: scope.expectedFormId,
      expectedAnchorRevision: scope.expectedAnchorRevision },
  }, { ...member, status: 403 })
  assert.equal(deniedBatch.code, 'record_link_capacity_forbidden')
  assert.deepEqual((await api('GET', anchorLinks)).items, [])
  await api('PUT', path + '/members/' + actors.memberA, { role: 'admin' })
  const refreshed = await api('GET', records + '/' + anchor.id + '/link-candidates?' +
    new URLSearchParams({ viewId: views[0].id, sourceId }), undefined, member)
  await api('POST', anchorLinks, { ...scope, expectedAnchorRevision: refreshed.anchorRevision, recordId: existing.id }, member)

  const createInView = async (view, title, bucket, status = 201) => {
    const source = records + '/' + anchor.id + '/related-views/' + view.id + '/sources/' + sourceId
    const { typeId, expectedConfigRevision, initialLink } = await api('GET', source + '/create-options', undefined, member)
    assert.equal(typeId, peerType.id)
    return api('POST', records, {
      typeId, title, initialLinks: [initialLink], expectedConfigRevision, values: { bucket },
    }, { ...member, status, headers: { 'Idempotency-Key': randomUUID() } })
  }
  const mismatchedTitle = '不符合筛选应整体回滚'
  const mismatch = await createInView(views[0], mismatchedTitle, '排除', 409)
  assert.equal(mismatch.code, 'record_link_view_filter_mismatch')
  const mismatched = await api('POST', records + ':query', { typeIds: [peerType.id], search: mismatchedTitle, fieldIds: [] })
  assert.deepEqual(mismatched.items, [])

  const createdTitle = '从正向关联视图创建的缺陷'
  await createInView(views[0], createdTitle, '纳入')
  const inboundTitle = '从反向关联视图创建的缺陷'
  await createInView(views[1], inboundTitle)
  const readView = (view) => api('GET', anchorLinks + '?' + new URLSearchParams({ viewId: view.id, sourceId }), undefined, { role: 'memberA' })
  const outbound = (await readView(views[0])).items
  assert.deepEqual(new Set(outbound.map(({ record }) => record.title)), new Set([existing.title, createdTitle]))
  assert.ok(outbound.every(({ sourceId }) => sourceId === anchor.id))
  const inbound = (await readView(views[1])).items
  assert.deepEqual(inbound.map(({ record, targetId }) => [record.title, targetId]), [[inboundTitle, anchor.id]])

  const rejectedTitle = '超过关联上限应整体回滚'
  const limited = await createInView(views[0], rejectedTitle, '纳入', 409)
  assert.equal(limited.code, 'relation_limit')
  const rejected = await api('POST', records + ':query', { typeIds: [peerType.id], search: rejectedTitle, fieldIds: [] })
  assert.deepEqual(rejected.items, [], 'An admin cannot find an orphan after the association failed')
  assert.equal((await readView(views[0])).items.length, 2)

  const batchAnchor = await api('POST', records, { typeId: rootType.id, title: '批量关联动作需求' })
  const secondTarget = await api('POST', records, { typeId: peerType.id, title: '另一批量缺陷', assigneeIds: [actors.memberA], values: { bucket: '纳入' } })
  const batchRecord = records + '/' + batchAnchor.id
  const batchCandidates = await api('GET', batchRecord + '/link-candidates?' + new URLSearchParams({ viewId: views[0].id, sourceId }), undefined, { role: 'memberA' })
  const localGuard = { expectedConfigRevision: batchCandidates.configRevision,
    expectedFormId: batchCandidates.formId, expectedAnchorRevision: batchCandidates.anchorRevision }
  const batchPath = batchRecord + '/related-views/' + views[0].id + '/sources/' + sourceId + ':attach'
  const target = ({ id }) => ({ projectId: project.id, recordId: id })
  const invalidBatch = await api('POST', batchPath, { items: [target(existing), target(excluded)], localGuard }, { role: 'memberA', status: 409 })
  assert.equal(invalidBatch.code, 'record_link_view_filter_mismatch')
  assert.deepEqual((await api('GET', batchRecord + '/links', undefined, { role: 'memberA' })).items, [])

  const attached = await api('POST', batchPath, { items: [target(existing), target(secondTarget)], localGuard }, member)
  assert.deepEqual(attached.items.map(({ recordId }) => recordId), [existing.id, secondTarget.id])
  const replay = await api('POST', batchPath, { items: [target(existing), target(secondTarget)], localGuard }, { role: 'memberA' })
  assert.deepEqual(replay.items.map(({ recordId }) => recordId), [existing.id, secondTarget.id])
  assert.equal((await api('GET', batchRecord + '/links', undefined, { role: 'memberA' })).items.length, 2)

  const adjustAnchor = await api('POST', records, { typeId: rootType.id, title: '需要调整字段的关联需求' })
  const adjustRecord = records + '/' + adjustAnchor.id
  const options = await api('GET', adjustRecord + '/link-candidates?' + new URLSearchParams({ viewId: views[0].id, sourceId }), undefined, member)
  const adjustment = { items: [target(excluded)], localGuard: {
    expectedConfigRevision: options.configRevision, expectedFormId: options.formId, expectedAnchorRevision: options.anchorRevision,
  } }
  const source = adjustRecord + '/related-views/' + views[0].id + '/sources/' + sourceId
  const preview = await api('POST', source + ':preview-attach', adjustment, member)
  assert.ok(preview.previewHash)
  assert.equal(preview.items[0].title, excluded.title)
  assert.deepEqual(preview.items[0].changes.map(({ fieldId, before, after }) => [fieldId, before, after]), [['bucket', '排除', '纳入']])
  assert.equal((await api('GET', records + '/' + excluded.id, undefined, { role: 'memberA' })).values.bucket, '排除')
  assert.deepEqual((await api('GET', adjustRecord + '/links', undefined, { role: 'memberA' })).items, [])
  await api('POST', source + ':attach', { ...adjustment, previewHash: preview.previewHash }, member)
  assert.deepEqual((await api('GET', adjustRecord + '/links', undefined, member)).items.map(item => item.record.id), [excluded.id])
  assert.equal((await api('GET', records + '/' + excluded.id, undefined, member)).values.bucket, '纳入')
  console.log('detail-relation-actions: guarded creation, atomic batch attach, and explicit field adjustment preview/confirmation')
}
