import assert from 'node:assert/strict'
import { createProjectWithDefinition, startPilot } from './harness.mjs'

const roadmapField = { id: 'selected-roadmap', name: '所属 Roadmap', contexts: ['create', 'detail'], requiredOnCreate: true }
const iterationField = { id: 'planned-iteration', name: '规划迭代', contexts: ['create', 'detail'], requiredOnCreate: true }
const requestField = { id: 'linked-request', name: '所属需求', contexts: ['detail'] }
await run(await startPilot('cross-space-paths'))

async function run({ suffix, actors, api }) {
  async function createSpace(name, typeId, typeName, crossSpaceFields = []) {
    const space = await api('POST', '/spaces', { name: name + ' ' + suffix })
    const spacePath = '/spaces/' + space.id
    const workflow = { id: 'delivery', key: 'delivery', name: '交付', initialStatusId: 'todo',
      statuses: [{ id: 'todo', name: '待处理', category: 'todo' }], transitions: [] }
    const type = { id: typeId, key: typeId, name: typeName, fieldBindings: [], roleIds: [],
      workflowIds: [workflow.id], defaultWorkflowId: workflow.id, crossSpaceFields }
    const project = await createProjectWithDefinition(api, { name: typeName + '项目 ' + suffix, spaceId: space.id },
      { types: [type], workflows: [workflow] })
    return { space, spacePath, type, project, path: '/projects/' + project.id }
  }

  const source = await createSpace('需求管理空间', 'request', '需求', [roadmapField, iterationField])
  const mediator = await createSpace('路线图空间', 'roadmap', 'Roadmap')
  const target = await createSpace('迭代管理空间', 'iteration', '迭代', [requestField])

  async function approveRelation(from, to, name, reverseName) {
    const proposed = await api('POST', from.spacePath + '/cross-space-relations', {
      name, reverseName, sourceMax: 1,
      source: { spaceId: from.space.id, projectId: from.project.id, typeId: from.type.id },
      target: { spaceId: to.space.id, projectId: to.project.id, typeId: to.type.id },
    })
    const path = to.spacePath + '/cross-space-relations/' + proposed.id
    const active = await api('POST', path + ':accept', { expectedRevision: proposed.revision })
    assert.equal(active.state, 'active')
    return { ...active, path }
  }

  const sourceHop = await approveRelation(source, mediator, '需求归属路线图', '路线图包含需求')
  const targetHop = await approveRelation(target, mediator, '迭代归属路线图', '路线图包含迭代')
  const direct = await approveRelation(source, target, '需求规划迭代', '迭代安排需求')
  const sharedPath = { sourceRelationId: sourceHop.id, targetRelationId: targetHop.id }

  for (const endpoint of [source, mediator, target]) {
    await api('PUT', endpoint.path + '/members/' + actors.memberA, { role: 'editor' })
  }
  for (const endpoint of [source, target]) {
    await api('PUT', endpoint.path + '/members/' + actors.memberB, { role: 'editor' })
  }

  function createRecord(endpoint, title) {
    return api('POST', endpoint.path + '/records', { typeId: endpoint.type.id, title })
  }
  function recordPath(endpoint, record) {
    return endpoint.path + '/records/' + record.id
  }
  function link(from, record, to, other, relation, options) {
    return api('POST', recordPath(from, record) + '/cross-space-links', {
      relationId: relation.id, targetProjectId: to.project.id, targetRecordId: other.id,
    }, options)
  }

  const west = await createRecord(mediator, '西区 Roadmap')
  const east = await createRecord(mediator, '东区 Roadmap')
  const westIteration = await createRecord(target, '西区迭代')
  const eastIteration = await createRecord(target, '东区迭代')
  const secondEastIteration = await createRecord(target, '东区后续迭代')
  await link(target, westIteration, mediator, west, targetHop)
  await link(target, eastIteration, mediator, east, targetHop)
  await link(target, secondEastIteration, mediator, east, targetHop)

  const bindingsPath = source.path + '/cross-space-field-bindings'
  const unbound = await api('GET', bindingsPath)
  const directOption = unbound.options.find(({ fieldId, relationId }) => fieldId === iterationField.id && relationId === direct.id)
  const pathOption = directOption?.sharedPathOptions?.find(({ sourceRelationId, targetRelationId }) =>
    sourceRelationId === sourceHop.id && targetRelationId === targetHop.id)
  assert.ok(pathOption, 'Expected a selectable path through the approved Roadmap relations')
  assert.equal(pathOption.viaSpaceId, mediator.space.id)
  assert.equal(pathOption.viaTypeId, mediator.type.id)
  await api('PUT', bindingsPath, {
    expectedRevision: unbound.revision,
    bindings: [
      { typeId: source.type.id, fieldId: roadmapField.id, relationId: sourceHop.id },
      { typeId: source.type.id, fieldId: iterationField.id, relationId: direct.id, candidateScope: { sharedPath } },
    ],
  })
  const bound = await api('GET', bindingsPath)
  assert.equal(bound.revision, unbound.revision + 1)
  assert.deepEqual(bound.bindings.find(({ fieldId }) => fieldId === iterationField.id)?.candidateScope?.sharedPath, sharedPath)

  const draftCandidatesPath = source.path + '/record-types/' + source.type.id + '/cross-space-fields/' + iterationField.id + '/candidates'
  const endpointValue = (endpoint, record) => ({ projectId: endpoint.project.id, recordId: record.id })
  const draftLinks = (roadmap) => roadmap ? { [roadmapField.id]: [endpointValue(mediator, roadmap)] } : {}
  const draftCandidates = (roadmap) => api('POST', draftCandidatesPath, {
    workflowId: 'delivery', sourceTitle: '候选预览', sourceLinks: draftLinks(roadmap),
  }, { role: 'memberA' })
  assert.deepEqual((await draftCandidates()).items, [])
  assert.deepEqual((await draftCandidates(west)).items.map(({ id }) => id), [westIteration.id])
  const eastIDs = [eastIteration.id, secondEastIteration.id].sort()
  assert.deepEqual((await draftCandidates(east)).items.map(({ id }) => id).sort(), eastIDs)

  const record = await api('POST', source.path + '/records', {
    typeId: source.type.id, title: '按路线图规划迭代', expectedCrossSpaceFieldBindingsRevision: bound.revision,
    crossSpaceFieldValues: { ...draftLinks(east), [iterationField.id]: [endpointValue(target, eastIteration)] },
  }, { role: 'memberA' })
  const sourceRecordPath = recordPath(source, record)
  assert.equal((await api('GET', sourceRecordPath, undefined, { role: 'memberA' })).title, '按路线图规划迭代')
  const storedEdges = () => api('GET', sourceRecordPath + '/cross-space-links', undefined, { role: 'memberA' })
  assert.deepEqual((await storedEdges()).items.map(({ record }) => record.id).sort(), [east.id, eastIteration.id].sort())

  const deniedCreate = await api('POST', source.path + '/records', {
    typeId: source.type.id, title: '不应跨路线图创建', crossSpaceFieldValues: {
      ...draftLinks(east), [iterationField.id]: [endpointValue(target, westIteration)],
    },
  }, { role: 'memberA', status: 404 })
  assert.equal(deniedCreate.code, 'cross_space_link_not_found')
  assert.deepEqual((await api('GET', source.path + '/records')).items.map(({ id }) => id), [record.id])

  const savedCandidates = (role) => api('GET', sourceRecordPath + '/cross-space-link-candidates?relationId=' + direct.id, undefined, { role })
  assert.deepEqual((await savedCandidates('memberA')).items.map(({ id }) => id).sort(), eastIDs)
  assert.deepEqual((await savedCandidates('memberB')).items, [])
  const rejectedReverse = await link(target, westIteration, source, record, direct, { role: 'memberA', status: 404 })
  assert.equal(rejectedReverse.code, 'cross_space_link_not_found')

  const reverseBindingsPath = target.path + '/cross-space-field-bindings'
  await api('PUT', reverseBindingsPath, { expectedRevision: 0, bindings: [{ typeId: target.type.id,
    fieldId: requestField.id, relationId: direct.id,
    candidateScope: { sharedPath: { sourceRelationId: targetHop.id, targetRelationId: sourceHop.id } },
  }] })
  const clearedBindings = bound.bindings.map(binding =>
    binding.fieldId === iterationField.id ? { ...binding, candidateScope: {} } : binding)
  const reciprocalOnly = await api('PUT', bindingsPath, { expectedRevision: bound.revision, bindings: clearedBindings })
  const reciprocalForm = await api('GET', source.path + '/record-types/' + source.type.id + '/create-form', undefined, { role: 'memberA' })
  assert.equal(reciprocalForm.crossSpaceFields.find(({ id }) => id === iterationField.id)?.pathSourceFieldId, undefined)
  assert.deepEqual((await draftCandidates(east)).items.find(({ id }) => id === eastIteration.id)?.pathSourceRelationIds, [sourceHop.id])

  assert.deepEqual((await draftCandidates(west)).items.map(({ id }) => id), [westIteration.id])
  const restored = await api('PUT', bindingsPath, { expectedRevision: reciprocalOnly.revision, bindings: bound.bindings })

  await api('POST', targetHop.path + ':revoke', { expectedRevision: targetHop.revision })
  assert.deepEqual((await savedCandidates('memberA')).items, [])
  const afterRevoke = await link(target, secondEastIteration, source, record, direct, { role: 'memberA', status: 404 })
  assert.equal(afterRevoke.code, 'cross_space_link_not_found')
  const historical = (await storedEdges()).items.find(({ relationId }) => relationId === direct.id)
  assert.equal(historical?.record.id, eastIteration.id)
  await api('DELETE', sourceRecordPath + '/cross-space-links/' + historical.id, undefined, { role: 'memberA', status: 204 })
  assert.deepEqual((await storedEdges()).items.map(({ record }) => record.id), [east.id])

  assert.deepEqual((await api('GET', bindingsPath)).bindings.find(({ fieldId }) => fieldId === iterationField.id)?.candidateScope?.sharedPath, sharedPath)
  await api('PUT', bindingsPath, { expectedRevision: restored.revision, bindings: clearedBindings })
  const cleared = await api('GET', bindingsPath)
  assert.equal(cleared.revision, restored.revision + 1)
  assert.equal(cleared.bindings.find(({ fieldId }) => fieldId === iterationField.id)?.candidateScope?.sharedPath, undefined)

  console.log('cross-space paths: approved shared Roadmap, local and reciprocal draft selection, hidden and revoked path checks, historical unlink')
}
