import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createProjectWithDefinition, CrossSpaceFieldsTimeout, startPilot } from './harness.mjs'
import { setEndpointDisabled } from './cross-helpers.mjs'

await run(await startPilot('cross-space-fields'))

function workflow(id, name) {
  return { id, key: id, name, initialStatusId: 'todo', statuses: [{ id: 'todo', name: '待处理', category: 'todo' }], transitions: [] }
}

function kind(id, name, workflowIds) {
  return { id, key: id, name, fieldBindings: [], roleIds: [], workflowIds, defaultWorkflowId: workflowIds[0] }
}

async function run({ suffix, actors, api }) {
  const member = { role: 'memberA' }
  const source = await api('POST', '/spaces', { name: '需求交付空间 ' + suffix })
  const target = await api('POST', '/spaces', { name: '发布管理空间 ' + suffix })
  const releaseLine = { id: 'release-track', name: '稳定交付', position: 0, active: true }
  await api('PUT', '/spaces/' + source.id + '/business-lines', { revision: 0, items: [releaseLine] })
  const templateName = '需求发版模板 ' + suffix
  const template = await api('POST', '/templates', { spaceId: source.id, name: templateName, draftOnly: true })
  const draftPath = '/templates/' + template.id + '/draft'
  const blank = await api('GET', draftPath)
  const platform = { id: 'platform', key: 'platform', name: '候选发布平台', kind: 'select',
    options: [{ id: 'web', label: '网页端' }, { id: 'other', label: '其他端' }, { id: 'z-local-approved', label: '允许关联' }] }
  const track = { id: 'delivery-track', key: 'delivery-track', name: '候选发布轨道', kind: 'select',
    options: [{ id: 'regular', label: '常规发版' }, { id: 'numbered', label: '编号发版' }] }
  const form = { id: 'request-detail', key: 'request-detail', typeId: 'request', context: 'detail', name: '需求详情',
    fields: [{ fieldId: platform.id }, { fieldId: track.id }] }
  const prepare = workflow('prepare', '发布准备')
  prepare.statuses.push({ id: 'sealed', name: '已封版', category: 'done' })
  prepare.transitions.push({ from: 'todo', to: 'sealed' })
  const approved = 'approved-' + 'x'.repeat(119)
  const availability = { id: 'availability', key: 'availability', name: '批次可用性', kind: 'select',
    options: [{ id: approved, label: '允许关联' }, { id: 'pending', label: '待确认' }] }
  const channels = { id: 'channels', key: 'channels', name: '发布渠道', kind: 'multi_select',
    options: [{ id: 'stable', label: '稳定轨道' }, { id: 'express', label: '加急轨道' }] }
  const targetDefinition = {
    fields: [availability, channels],
    types: [{ ...kind('batch', '发布批次', ['prepare']), fieldBindings: [availability, channels].map(({ id }) => ({ fieldId: id })),
      crossSpaceFields: [{ id: 'linked-request', name: '交付需求', contexts: ['detail'] }] }],
    workflows: [prepare],
  }
  const targetProject = await createProjectWithDefinition(api, { name: '发布管理 ' + suffix, spaceId: target.id }, targetDefinition)
  await api('PUT', '/spaces/' + source.id + '/members/' + actors.memberA, { role: 'member' })
  await api('PUT', '/spaces/' + target.id + '/members/' + actors.memberA, { role: 'admin' })
  await api('PUT', '/projects/' + targetProject.id + '/members/' + actors.memberA, { role: 'admin' })

  const field = { id: 'batch', name: '发版批次', contexts: ['create', 'detail'], requiredOnCreate: true, workflowIds: ['release'] }
  const aggregateName = '交付分类'
  const aggregate = { id: 'delivery-category', key: 'delivery-category', name: aggregateName, fieldKind: 'select', mappings: [
    { typeId: 'request', fieldId: platform.id },
    { anchorTypeId: 'request', crossSpaceFieldId: field.id, fieldKey: availability.key },
  ] }
  const localSource = { id: 'local', name: '同项目需求', relationId: 'requests', direction: 'outbound',
    filter: { all: [{ fieldId: platform.id, operator: 'is_set' }] } }
  const channel = value => ({ fieldKey: channels.key, fieldKind: 'multi_select', operator: 'contains', value })
  const crossSource = { id: 'stable', name: '跨空间发布', crossSpaceFieldId: field.id, crossSpaceFilter: { all: [
    { fieldKey: availability.key, fieldKind: 'select', operator: 'eq', value: '允许关联' }, channel('稳定轨道'),
  ] } }
  const expedite = { id: 'express', name: '加急批次确认', crossSpaceFieldId: field.id,
    crossSpaceFilter: { all: [channel('加急轨道')] } }
  const columns = [{ kind: 'title' }, { kind: 'status' }, { kind: 'project' }, { kind: 'aggregate', aggregateFieldId: aggregate.id }]
  const crossOnly = { kind: 'field', id: 'channels', name: '跨空间渠道', fieldKind: 'multi_select',
    mappings: [{ sourceId: crossSource.id, fieldKey: channels.key }] }
  const relatedViews = [
    { id: 'detail', name: '发布批次详情视图', columns: [...columns, crossOnly], sources: [localSource, crossSource] },
    { id: 'expedited', name: '需求交付分类复用', columns, sources: [localSource, expedite] },
  ]
  form.detailLayout = { tabs: [{ id: 'related', name: '关联',
    groups: [{ id: 'request', name: '需求', fieldIds: [platform.id, track.id] }], relatedViews }] }
  await api('PUT', draftPath, {
    name: templateName, draftRevision: blank.draftRevision,
    definition: {
      ...blank.definition,
      fields: [platform, track],
      types: [{ ...kind('request', '需求', ['release', 'investigation']), businessLineForm: { createMode: 'optional' }, detailFormId: form.id,
        crossSpaceFields: [field],
        fieldBindings: [{ fieldId: platform.id, defaultValue: 'web' }, { fieldId: track.id }] }],
      workflows: [workflow('release', '发版交付'), workflow('investigation', '研究验证')],
      forms: [form], aggregateFields: [aggregate],
      relations: [{ id: 'requests', name: '相关需求', reverseName: '来源需求', sourceTypeId: 'request', targetTypeId: 'request' }],
    },
  })
  const saved = await api('GET', draftPath)
  const [view, reusedView] = saved.definition.forms[0].detailLayout.tabs[0].relatedViews
  const [mapped] = saved.definition.aggregateFields
  assert.deepEqual(saved.definition.types[0].crossSpaceFields, [field])
  assert.deepEqual(mapped, aggregate)
  assert.equal(view.id, relatedViews[0].id)
  assert.equal(view.name, relatedViews[0].name)
  assert.deepEqual(view.sources, [localSource, crossSource])
  assert.deepEqual(view.columns, [...columns, crossOnly])
  assert.equal(reusedView.name, relatedViews[1].name)
  assert.deepEqual(reusedView.sources, [localSource, expedite])
  assert.deepEqual(reusedView.columns, columns)
  assert.deepEqual(reusedView.columns.at(-1), view.columns[3])
  const release = await api('POST', draftPath + ':publish', { draftRevision: saved.draftRevision })
  async function makeProject(name, definition) {
    const body = { name: name + ' ' + suffix, ...definition }
    const preview = await api('POST', '/projects:preview', body)
    assert.ok(preview.canCreate && preview.previewHash)
    if (definition.templateId === template.id) {
      assert.deepEqual(preview.dependencies.crossSpaceFields, [{ typeId: 'request', fieldId: field.id, typeName: '需求', name: field.name }])
    }
    return api('POST', '/projects', { ...body, previewHash: preview.previewHash })
  }
  const sourceConfig = { spaceId: source.id, templateId: template.id, templateRevision: release.revision }
  const requestProject = await makeProject('需求推进', sourceConfig)
  const catalog = '/spaces/' + source.id + '/cross-space-relations'
  const pending = await api('POST', catalog, {
    name: '交付所属发布批次', reverseName: '此批次的交付需求', sourceMax: 2,
    source: { spaceId: source.id, projectId: requestProject.id, typeId: 'request', workflowIds: ['release'] },
    target: { spaceId: target.id, projectId: targetProject.id, typeId: 'batch' },
  })
  const grantPath = '/spaces/' + target.id + '/cross-space-relations/' + pending.id
  const relation = await api('POST', grantPath + ':accept', { expectedRevision: pending.revision }, member)
  assert.equal(relation.state, 'active')
  assert.ok(!JSON.stringify(await api('GET', draftPath)).includes(relation.id), 'Portable draft must not embed a live relation ID')

  const requestPath = '/projects/' + requestProject.id
  const targetPath = '/projects/' + targetProject.id
  const bindingsPath = requestPath + '/cross-space-field-bindings'
  await api('PUT', targetPath + '/cross-space-field-bindings', { expectedRevision: 0, bindings: [{
    typeId: 'batch', fieldId: 'linked-request', relationId: relation.id, candidateScope: {
      fieldConditions: [{ fieldId: platform.id, kind: 'select', operator: 'eq', value: 'web' }],
    },
  }] })
  await api('PUT', requestPath + '/members/' + actors.memberA, { role: 'editor' })
  await api('PUT', requestPath + '/members/' + actors.memberB, { role: 'editor' })
  await api('PUT', targetPath + '/members/' + actors.memberA, { role: 'editor' })
  await api('GET', bindingsPath, undefined, { ...member, status: 403 })
  const unbound = await api('GET', bindingsPath)
  assert.equal(unbound.revision, 0)
  assert.deepEqual(unbound.bindings, [])
  const bindingOption = unbound.options.find(({ fieldId }) => fieldId === field.id)
  assert.equal(bindingOption.relationId, relation.id)
  assert.deepEqual(bindingOption.candidateFields.map(({ id }) => id).sort(), [availability.id, channels.id].sort())
  assert.deepEqual(bindingOption.sourceCandidateFields.map(({ id }) => id).sort(), [platform.id, track.id].sort())
  const makeBatch = (title, availabilityId = approved, channelIds = ['stable']) => api('POST', targetPath + '/records', {
    typeId: 'batch', title, values: { availability: availabilityId, channels: channelIds },
  })
  const batch = await makeBatch('稳定发布 R1')
  const alternate = await makeBatch('稳定发布 R2', approved, ['express', 'stable'])
  const expedited = await makeBatch('加急发布 R3', approved, ['express'])
  await makeBatch('内部同步')
  const sealed = await makeBatch('稳定发布 R4')
  await api('PATCH', targetPath + '/records/' + sealed.id, { revision: sealed.revision, status: 'sealed' })
  await makeBatch('稳定发布 R5', 'pending')
  const wrongChannel = await makeBatch('稳定发布 R6', approved, ['express'])
  const unnumbered = await makeBatch('稳定发布 Beta')
  const selectedBinding = { typeId: 'request', fieldId: field.id, relationId: relation.id, candidateScope: {
    excludeStatuses: ['sealed'], titleContains: '发布',
    fieldConditions: [{ fieldId: availability.id, kind: 'select', operator: 'eq', value: approved }],
    byBusinessLine: [{ businessLineId: releaseLine.id, titleContains: '稳定',
      fieldConditions: [{ fieldId: channels.id, kind: 'multi_select', operator: 'contains', value: 'stable' }] }],
    bySourceField: [{ id: randomUUID(), titleContains: '发布 R',
      when: [{ fieldId: track.id, kind: 'select', operator: 'eq', value: 'numbered' }] }],
  } }
  await api('PUT', bindingsPath, { expectedRevision: unbound.revision, bindings: [selectedBinding] })
  const bindings = await api('GET', bindingsPath)
  assert.equal(bindings.revision, 1)
  assert.match(bindings.bindings[0].candidateScope.bySourceField[0].id, /^[a-f0-9-]{36}$/)
  assert.deepEqual(bindings.bindings, [selectedBinding])
  const sibling = await makeProject('同模板独立项目', sourceConfig)
  assert.deepEqual((await api('GET', '/projects/' + sibling.id + '/cross-space-field-bindings')).bindings, [])

  const formPath = requestPath + '/record-types/request/create-form'
  const createForm = await api('GET', formPath, undefined, member)
  assert.equal(createForm.crossSpaceFieldBindingsRevision, 1)
  const fieldForm = createForm.crossSpaceFields.find(({ id }) => id === field.id)
  assert.equal(fieldForm.relationId, relation.id)
  assert.equal(fieldForm.required, true)
  assert.equal(fieldForm.max, 2)
  const candidatesPath = requestPath + '/record-types/request/cross-space-fields/' + field.id + '/candidates?workflowId=release'
  const candidatesPreviewPath = candidatesPath.split('?')[0]
  const options = await api('GET', candidatesPath, undefined, member)
  const fixedCandidates = [batch.id, alternate.id, expedited.id, wrongChannel.id, unnumbered.id].sort()
  assert.deepEqual(options.items.map(({ id }) => id).sort(), fixedCandidates)
  const scopedOptions = await api('GET', candidatesPath + '&businessLineId=' + releaseLine.id, undefined, member)
  assert.deepEqual(scopedOptions.items.map(({ id }) => id).sort(), [batch.id, alternate.id, unnumbered.id].sort())
  const noMatch = await api('POST', candidatesPreviewPath, {
    workflowId: 'release', sourceValues: { [track.id]: 'regular' },
  }, member)
  assert.deepEqual(noMatch.items.map(({ id }) => id).sort(), fixedCandidates)
  const byTrack = await api('POST', candidatesPreviewPath, {
    workflowId: 'release', sourceValues: { [track.id]: 'numbered' },
  }, member)
  assert.deepEqual(byTrack.items.map(({ id }) => id).sort(), fixedCandidates.filter((id) => id !== unnumbered.id))
  const deniedCandidates = await api('GET', candidatesPath, undefined, { role: 'memberB', status: 404 })
  assert.equal(deniedCandidates.code, 'cross_space_link_not_found')

  const recordsPath = requestPath + '/records'
  const values = { [field.id]: [{ projectId: targetProject.id, recordId: batch.id }] }
  await api('POST', recordsPath, { typeId: 'request', title: '缺少必填批次' }, { ...member, status: 400 })
  await api('POST', recordsPath, { typeId: 'request', title: '没有对端项目权限', crossSpaceFieldValues: values },
    { role: 'memberB', status: 404 })
  const invalidBranchTarget = await api('POST', recordsPath, {
    typeId: 'request', title: '编号发版需要编号批次', values: { [track.id]: 'numbered' },
    crossSpaceFieldValues: { [field.id]: [{ projectId: targetProject.id, recordId: unnumbered.id }] },
  }, { ...member, status: 404 })
  assert.equal(invalidBranchTarget.code, 'cross_space_link_not_found')
  const research = await api('POST', recordsPath, { typeId: 'request', title: '不走发版流程', workflowId: 'investigation' }, member)
  assert.equal(research.workflowId, 'investigation')
  assert.deepEqual((await api('GET', recordsPath)).items.map(({ id }) => id), [research.id])

  const title = '填写发布批次'
  const draftCandidates = await api('POST', candidatesPreviewPath, {
    workflowId: 'release', sourceTitle: title, sourceValues: { [platform.id]: 'other' },
  }, member)
  assert.deepEqual(draftCandidates.items, [])
  const record = await api('POST', recordsPath, {
    title, typeId: 'request', workflowId: 'release', businessLineId: releaseLine.id, values: { [track.id]: 'numbered' },
    crossSpaceFieldValues: values, expectedCrossSpaceFieldBindingsRevision: bindings.revision,
  }, member)
  assert.equal(record.businessLineId, releaseLine.id)
  const recordPath = recordsPath + '/' + record.id
  const persisted = await api('GET', recordPath, undefined, member)
  assert.equal(persisted.title, title)
  assert.equal(persisted.businessLineId, releaseLine.id)
  const sameProjectPeer = await api('POST', recordsPath, { typeId: 'request', workflowId: 'investigation', title: '同项目研究需求' })
  await api('POST', requestPath + '/links', { relationId: 'requests', sourceId: record.id, targetId: sameProjectPeer.id })
  const aggregatePath = recordPath + '/related-views/' + encodeURIComponent(view.id)
  const reused = await api('GET', recordPath + '/related-views/' + encodeURIComponent(reusedView.id), undefined, member)
  assert.deepEqual(reused.items.map(({ recordId }) => recordId), [sameProjectPeer.id])
  assert.equal(reused.items[0].displayValues?.[mapped.id], '网页端')
  assert.equal(reused.columns.find(({ id }) => id === mapped.id)?.name, aggregateName)
  const firstViewPage = await api('GET', aggregatePath + '?limit=1', undefined, member)
  assert.ok(firstViewPage.nextCursor)
  assert.equal(Object.hasOwn(firstViewPage, 'operationColumns'), false)
  const secondViewPage = await api('GET', aggregatePath + '?limit=1&cursor=' + encodeURIComponent(firstViewPage.nextCursor), undefined, member)
  assert.equal(secondViewPage.nextCursor, undefined)
  const merged = [...firstViewPage.items, ...secondViewPage.items]
  assert.deepEqual(new Set(merged.map(({ recordId }) => recordId)), new Set([sameProjectPeer.id, batch.id]))
  assert.deepEqual(merged.find(({ recordId }) => recordId === sameProjectPeer.id).sourceIds, [localSource.id])
  assert.deepEqual(merged.find(({ recordId }) => recordId === batch.id).sourceIds, [crossSource.id])
  assert.equal(merged.find(({ recordId }) => recordId === sameProjectPeer.id).displayValues?.[mapped.id], '网页端')
  assert.equal(merged.find(({ recordId }) => recordId === batch.id).displayValues?.[mapped.id], '允许关联')
  const sourceOnly = await api('GET', aggregatePath, undefined, { role: 'memberB' })
  assert.deepEqual(sourceOnly.items.map(({ recordId }) => recordId), [sameProjectPeer.id])
  const from = (await api('GET', recordPath + '/cross-space-links', undefined, member)).items[0]
  const to = (await api('GET', targetPath + '/records/' + batch.id + '/cross-space-links', undefined, member)).items[0]
  assert.equal(from.id, to.id)
  assert.equal(from.record.id, batch.id)
  assert.equal(to.record.id, record.id)
  const edges = recordPath + '/cross-space-links'
  const unlink = link => api('DELETE', edges + '/' + link.id, undefined, { ...member, status: 204 })
  await unlink(from)
  const scopeRejection = await api('POST', targetPath + '/records/' + expedited.id + '/cross-space-links', {
    relationId: relation.id, targetProjectId: requestProject.id, targetRecordId: record.id,
  }, { ...member, status: 404 })
  assert.equal(scopeRejection.code, 'cross_space_link_not_found')
  const reverseBranchRejection = await api('POST', targetPath + '/records/' + unnumbered.id + '/cross-space-links', {
    relationId: relation.id, targetProjectId: requestProject.id, targetRecordId: record.id,
  }, { ...member, status: 404 })
  assert.equal(reverseBranchRejection.code, 'cross_space_link_not_found')

  const batchPath = targetPath + '/records/' + batch.id
  const beforeChange = await api('GET', batchPath)
  const afterChange = await api('PATCH', batchPath, { revision: beforeChange.revision, values: { availability: 'pending' } })
  const refreshed = await api('POST', candidatesPreviewPath, {
    workflowId: 'release', businessLineId: releaseLine.id, sourceValues: { [track.id]: 'numbered' },
  }, member)
  assert.deepEqual(refreshed.items.map(({ id }) => id), [alternate.id])
  const staleCandidate = await api('POST', batchPath + '/cross-space-links', {
    relationId: relation.id, targetProjectId: requestProject.id, targetRecordId: record.id,
  }, { ...member, status: 404 })
  assert.equal(staleCandidate.code, 'cross_space_link_not_found')
  await api('PATCH', batchPath, { revision: afterChange.revision, values: { availability: approved } })

  const viewQuery = new URLSearchParams({ viewId: view.id, sourceId: crossSource.id })
  const viewCandidatesPath = recordPath + '/cross-space-link-candidates?' + viewQuery
  const viewCandidates = await api('GET', viewCandidatesPath, undefined, member)
  assert.deepEqual(viewCandidates.items.map(({ id }) => id).sort(), [batch.id, alternate.id].sort())
  assert.ok(viewCandidates.viewGuard?.snapshot)
  assert.deepEqual((await api('GET', viewCandidatesPath, undefined, { role: 'memberB' })).items, [])
  const attachment = { targetProjectId: targetProject.id, targetRecordId: alternate.id, view: viewCandidates.viewGuard }
  const deniedLink = await api('POST', edges, {
    relationId: relation.id, targetProjectId: targetProject.id, targetRecordId: alternate.id,
  }, { role: 'memberB', status: 404 })
  assert.equal(deniedLink.code, 'project_not_found')
  assert.equal((await api('POST', edges, attachment, { status: 409 })).code, 'stale_cross_space_view')
  await api('PUT', targetPath + '/members/' + actors.memberA, { role: 'viewer' })
  assert.equal((await api('POST', edges, attachment, { ...member, status: 403 })).code, 'project_read_only')
  assert.deepEqual((await api('GET', edges)).items, [])
  await api('PUT', targetPath + '/members/' + actors.memberA, { role: 'editor' })
  await api('POST', edges, attachment, member)
  const latestLink = (await api('GET', recordPath + '/cross-space-links')).items[0]
  assert.equal(latestLink.record.id, alternate.id)
  assert.ok(!(await api('GET', viewCandidatesPath, undefined, member)).items.some(({ id }) => id === alternate.id))
  const alternatePath = targetPath + '/records/' + alternate.id
  const alternateRecord = await api('GET', alternatePath)
  const movedOffTrack = await api('PATCH', alternatePath, { revision: alternateRecord.revision, values: { channels: ['express'] } })
  assert.deepEqual((await api('GET', aggregatePath, undefined, member)).items.map(({ recordId }) => recordId), [sameProjectPeer.id])
  assert.deepEqual((await api('GET', recordPath + '/cross-space-links?' + viewQuery, undefined, member)).items, [])
  assert.equal((await api('GET', recordPath + '/cross-space-links', undefined, member)).items[0].id, latestLink.id)
  await api('PATCH', alternatePath, { revision: movedOffTrack.revision, values: { channels: ['express', 'stable'] } })
  assert.equal((await api('GET', recordPath + '/cross-space-links?' + viewQuery, undefined, member)).items[0].id, latestLink.id)
  const detailForm = await api('GET', recordPath + '/detail-form', undefined, member)
  assert.equal(detailForm.detailLayout.tabs[0].relatedViews[0].sources[1].crossSpaceFilter, undefined)
  assert.ok(detailForm.detailLayout.tabs[0].relatedViews.every(({ columns }) => columns.every(({ kind }) => kind !== 'aggregate')))
  const guard = {
    fieldId: field.id, expectedConfigRevision: detailForm.configRevision,
    expectedCrossSpaceFieldBindingsRevision: detailForm.crossSpaceFieldBindingsRevision,
  }
  assert.equal(guard.expectedCrossSpaceFieldBindingsRevision, bindings.revision)

  const cleared = await api('PUT', bindingsPath, { expectedRevision: bindings.revision, bindings: [] })
  assert.ok(cleared.revision > bindings.revision)
  await api('POST', recordsPath, { typeId: 'request', title: '过期字段映射', crossSpaceFieldValues: values,
    expectedCrossSpaceFieldBindingsRevision: bindings.revision }, { ...member, status: 409 })
  const staleAdd = await api('POST', recordPath + '/cross-space-links', {
    relationId: relation.id, targetProjectId: targetProject.id, targetRecordId: batch.id, field: guard,
  }, { ...member, status: 409 })
  assert.equal(staleAdd.code, 'stale_cross_space_field_bindings_revision')
  const staleViewAdd = await api('POST', recordPath + '/cross-space-links', {
    targetProjectId: targetProject.id, targetRecordId: batch.id, view: viewCandidates.viewGuard,
  }, { ...member, status: 409 })
  assert.equal(staleViewAdd.code, 'stale_cross_space_field_bindings_revision')
  const staleRemove = await api('DELETE', recordPath + '/cross-space-links/' + latestLink.id + '?' + new URLSearchParams(guard),
    undefined, { ...member, status: 409 })
  assert.equal(staleRemove.code, 'stale_cross_space_field_bindings_revision')
  assert.equal((await api('GET', recordPath + '/cross-space-links')).items[0].record.id, alternate.id)
  await api('PUT', bindingsPath, { expectedRevision: cleared.revision, bindings: [selectedBinding] })

  await setEndpointDisabled(api, targetPath, 'batch', true, async () => {
    assert.deepEqual((await api('GET', candidatesPath, undefined, member)).items.map(({ id }) => id).sort(), fixedCandidates)
  })
  assert.deepEqual((await api('GET', candidatesPath, undefined, member)).items, [])
  const rejected = await api('POST', recordsPath, {
    typeId: 'request', title: '停用批次不可用于创建', crossSpaceFieldValues: values,
  }, { ...member, status: 404 })
  assert.equal(rejected.code, 'cross_space_link_not_found')
  assert.equal((await api('GET', recordsPath)).items.some(({ title }) => title === '停用批次不可用于创建'), false)
  await unlink(latestLink)
  assert.deepEqual((await api('GET', recordPath + '/cross-space-links')).items, [])
  await setEndpointDisabled(api, targetPath, 'batch', false, async () => {
    assert.deepEqual((await api('GET', candidatesPath, undefined, member)).items, [])
  })
  assert.deepEqual((await api('GET', candidatesPath, undefined, member)).items.map(({ id }) => id).sort(), fixedCandidates)
  const createdTitle = '稳定发布 R7 · 从关联视图新建'
  const prepareRelatedCreate = async title => {
    const options = await api('GET', recordPath + '/cross-space-related-view-create-options?' + viewQuery, undefined, member)
    const option = options.items.find(item => item.projectId === targetProject.id)
    assert.equal(option.typeId, 'batch')
    return {
      title, typeId: option.typeId, expectedConfigRevision: option.configRevision,
      expectedCrossSpaceFieldBindingsRevision: option.crossSpaceFieldBindingsRevision,
      values: { availability: approved, channels: ['stable'] },
      crossSpaceRelatedView: { anchorProjectId: requestProject.id, anchorRecordId: record.id, ...options.guard },
    }
  }
  const createRelated = (body, status) => api('POST', targetPath + '/records', body, {
    ...member, status, headers: { 'Idempotency-Key': randomUUID() },
  })
  const rejectedCreate = '稳定发布 R7 · 过期绑定'
  const stale = await prepareRelatedCreate(rejectedCreate)
  const beforeRebind = await api('GET', bindingsPath)
  const unboundAgain = await api('PUT', bindingsPath, { expectedRevision: beforeRebind.revision, bindings: [] })
  await api('PUT', bindingsPath, { expectedRevision: unboundAgain.revision, bindings: [selectedBinding] })
  assert.equal((await createRelated(stale, 409)).code, 'stale_cross_space_field_bindings_revision')
  assert.ok(!(await api('GET', targetPath + '/records')).items.some(({ title }) => title === rejectedCreate))
  await createRelated(await prepareRelatedCreate(createdTitle), 201)
  const freshLink = (await api('GET', recordPath + '/cross-space-links?' + viewQuery, undefined, member)).items[0]
  assert.equal(freshLink.record.title, createdTitle)
  assert.equal(freshLink.record.projectId, targetProject.id)
  assert.equal((await api('GET', targetPath + '/records/' + freshLink.record.id + '/cross-space-links', undefined, member)).items[0].record.id, record.id)
  await unlink(freshLink)
  const reattached = await api('POST', edges, {
    targetProjectId: targetProject.id, targetRecordId: alternate.id, relationId: relation.id,
  }, member)
  assert.equal((await api('GET', recordPath + '/cross-space-links')).items[0]?.record.id, alternate.id)

  const createdLocalTitle = '在混合视图新建本地需求'
  const local = await api('GET', aggregatePath + '/sources/' + localSource.id + '/create-options', undefined, member)
  await api('POST', recordsPath, {
    typeId: local.typeId, workflowId: 'investigation', title: createdLocalTitle,
    expectedConfigRevision: local.expectedConfigRevision, initialLinks: [local.initialLink],
  }, { ...member, headers: { 'Idempotency-Key': randomUUID() } })
  const createdLocally = (await api('GET', aggregatePath, undefined, member)).items.find(({ title }) => title === createdLocalTitle)
  assert.equal(createdLocally.projectId, requestProject.id)
  assert.deepEqual(createdLocally.sourceIds, [localSource.id])
  await api('DELETE', requestPath + '/links/requests/' + record.id + '/' + sameProjectPeer.id, undefined, { ...member, status: 204 })
  // Include the local item created above and leave the cross-space item on the next page.
  const pageSize = 30
  let sameClassificationLocal
  for (let index = 1; index < pageSize; index += 1) {
    const local = await api('POST', recordsPath, { typeId: 'request', workflowId: 'investigation', title: '本地分页需求 ' + index,
      ...(index === pageSize - 1 ? { values: { [platform.id]: 'z-local-approved' } } : {}) })
    await api('POST', requestPath + '/links', { relationId: 'requests', sourceId: record.id, targetId: local.id })
    if (index === pageSize - 1) sameClassificationLocal = local
  }

  // Time each actual HTTP round trip, including reading and decoding the response.
  // Do not print opaque query cursors or session material.
  const query = async (body, options) => {
    const { cursor, ...params } = body
    const label = JSON.stringify({ role: options.role, ...params, continuation: Boolean(cursor) })
    const start = performance.now()
    try {
      return await api('POST', aggregatePath + ':query', body, options)
    } finally {
      console.log(`POST related-views/${view.id}:query ${label} ${(performance.now() - start).toFixed(1)} ms`)
    }
  }
  let capabilities
  try {
    capabilities = await query({ limit: 1 }, member)
  } catch (error) {
    if (!(error instanceof CrossSpaceFieldsTimeout)) throw error
    console.error(error.message)
    // run.ps1 accepts this exit code only for infra #22 in the full suite.
    process.exitCode = 22
    return
  }
  assert.deepEqual(capabilities.items.map(({ recordId }) => recordId), [sameClassificationLocal.id])
  assert.ok(!capabilities.columns.some(({ id }) => id === crossOnly.id))
  assert.ok(capabilities.operationColumns.some(({ id }) => id === crossOnly.id))
  const sourceCapabilities = await query({ limit: 1 }, { role: 'memberB' })
  assert.ok(sourceCapabilities.operationColumns.some(({ id }) => id === mapped.id))
  assert.ok(!sourceCapabilities.operationColumns.some(({ id }) => id === crossOnly.id))

  const allRows = { limit: pageSize, filter: { fieldId: mapped.id, operator: 'is_set' }, sortColumnId: mapped.id, sortDirection: 'desc' }
  const localPage = await query(allRows, member)
  assert.equal(localPage.items.length, pageSize)
  assert.ok(localPage.items.every(item => item.projectId === requestProject.id))
  assert.equal(localPage.items.at(-1).recordId, sameClassificationLocal.id)
  assert.ok(localPage.nextCursor)
  assert.ok(!localPage.columns.some(column => column.id === crossOnly.id))
  const peerPage = await query({ ...allRows, cursor: localPage.nextCursor }, member)
  assert.deepEqual(peerPage.items.map(item => item.recordId), [alternate.id])
  assert.equal(peerPage.columns.find(column => column.id === crossOnly.id)?.name, crossOnly.name)
  assert.equal(peerPage.items[0].title, alternate.title)
  assert.ok(peerPage.items[0].displayValues[crossOnly.id].includes('稳定轨道'))
  assert.equal(peerPage.nextCursor, undefined)

  const queryOperations = {
    filter: { fieldId: mapped.id, operator: 'eq', value: '允许关联' },
    sortColumnId: mapped.id, sortDirection: 'desc', groupColumnId: mapped.id,
  }
  const queryOne = (input) => query({ ...queryOperations, limit: 1, ...input }, member)
  const firstMatchingPage = await queryOne()
  assert.deepEqual(firstMatchingPage.items.map(({ recordId }) => recordId), [sameClassificationLocal.id])
  assert.ok(firstMatchingPage.nextCursor)
  const secondMatchingPage = await queryOne({ cursor: firstMatchingPage.nextCursor })
  assert.deepEqual(secondMatchingPage.items.map(({ recordId }) => recordId), [alternate.id])
  assert.equal(secondMatchingPage.nextCursor, undefined)
  for (const { items: [item] } of [firstMatchingPage, secondMatchingPage]) {
    assert.equal(item.displayValues?.[mapped.id], '允许关联')
    assert.ok(item.groupKey)
    assert.equal(item.groupLabel, '允许关联')
  }
  assert.equal(firstMatchingPage.items[0].groupKey, secondMatchingPage.items[0].groupKey)
  assert.equal(firstMatchingPage.items[0].values[mapped.id], 'z-local-approved')
  assert.equal(secondMatchingPage.items[0].values[mapped.id], approved)
  const ownProjectMatches = await query(queryOperations, { role: 'memberB' })
  assert.deepEqual(ownProjectMatches.items.map(({ recordId }) => recordId), [sameClassificationLocal.id])
  assert.equal(ownProjectMatches.nextCursor, undefined)
  const changedQuery = await query({
    ...queryOperations, limit: 1, cursor: firstMatchingPage.nextCursor, sortDirection: 'asc',
  }, { ...member, status: 400 })
  assert.equal(changedQuery.code, 'invalid_cursor')

  // A project-scoped relation cannot attach records from another project with an identical definition.
  const siblingProject = await createProjectWithDefinition(api, { spaceId: target.id, name: '独立复核 ' + suffix }, targetDefinition)
  await api('PUT', '/projects/' + siblingProject.id + '/members/' + actors.memberA, { role: 'editor' })
  const peerBatch = await api('POST', '/projects/' + siblingProject.id + '/records', { typeId: 'batch',
    title: '稳定发布 R9 · 独立项目复核', values: { availability: approved, channels: ['stable'] } })
  const batchAttachmentPath = aggregatePath + '/sources/' + crossSource.id + ':attach'
  const readGuard = async (view, source) => {
    const path = recordPath + '/cross-space-link-candidates?' + new URLSearchParams({ viewId: view.id, sourceId: source.id })
    const { viewGuard } = await api('GET', path, undefined, member)
    const { snapshot, expectedConfigRevision, expectedCrossSpaceFieldBindingsRevision, expectedRelationRevision } = viewGuard
    return { snapshot, expectedConfigRevision, expectedCrossSpaceFieldBindingsRevision, expectedRelationRevision }
  }
  const targetItem = record => ({ projectId: targetProject.id, recordId: record.id })
  const crossSpaceGuard = await readGuard(view, crossSource)
  const unrelated = await api('POST', batchAttachmentPath, {
    items: [targetItem(batch), { projectId: siblingProject.id, recordId: peerBatch.id }], crossSpaceGuard,
  }, { ...member, status: 400 })
  assert.equal(unrelated.code, 'invalid_cross_space_link_endpoint')
  assert.deepEqual((await api('GET', edges)).items.map(({ record }) => record.id), [alternate.id])
  const selectedItems = [targetItem(batch), targetItem(freshLink.record)]
  const rejectedBatch = await api('POST', batchAttachmentPath, { items: selectedItems, crossSpaceGuard }, { ...member, status: 409 })
  assert.equal(rejectedBatch.code, 'relation_limit')
  assert.deepEqual((await api('GET', recordPath + '/cross-space-links')).items.map(({ record }) => record.id), [alternate.id])
  await unlink(reattached)
  await api('POST', batchAttachmentPath, { items: selectedItems, crossSpaceGuard }, member)
  assert.deepEqual(new Set((await api('GET', recordPath + '/cross-space-links')).items.map(({ record }) => record.id)), new Set([batch.id, freshLink.record.id]))
  const repeatedBatch = await api('POST', batchAttachmentPath, { items: selectedItems, crossSpaceGuard }, member)
  assert.deepEqual(repeatedBatch.items.map(({ projectId, recordId }) => ({ projectId, recordId })), selectedItems)
  const attachedBatch = (await api('GET', edges)).items.find(item => item.record.id === batch.id)
  await unlink(attachedBatch)
  const adjustmentPath = recordPath + '/related-views/' + reusedView.id + '/sources/' + expedite.id
  const adjustment = { items: [targetItem(batch)], crossSpaceGuard: await readGuard(reusedView, expedite) }
  const preview = await api('POST', adjustmentPath + ':preview-attach', adjustment, member)
  assert.ok(preview.previewHash)
  assert.equal(preview.items[0].title, batch.title)
  assert.equal(preview.items[0].changes[0].fieldId, channels.id)
  assert.deepEqual((await api('GET', batchPath)).values.channels, ['stable'])
  assert.deepEqual((await api('GET', recordPath + '/cross-space-links')).items.map(({ record }) => record.id), [freshLink.record.id])
  await api('POST', adjustmentPath + ':attach', { ...adjustment, previewHash: preview.previewHash }, member)
  assert.deepEqual((await api('GET', batchPath)).values.channels, ['stable', 'express'])

  await api('PUT', targetPath + '/members/' + actors.memberA, { role: 'admin' })
  await api('POST', grantPath + ':revoke', { expectedRevision: relation.revision }, member)
  assert.deepEqual((await api('GET', recordPath + '/cross-space-links')).items, [])
  assert.equal((await api('GET', formPath, undefined, member)).crossSpaceFields[0].relationId, undefined)
  console.log('cross-space fields: scoped bindings, reusable aggregate columns, atomic attach, and previewed peer field adjustments')
}
