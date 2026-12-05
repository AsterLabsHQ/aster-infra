import assert from 'node:assert/strict'
import { createProjectWithDefinition, startPilot } from './harness.mjs'

const dialog = '[role="dialog"]'
const roadmapField = { id: 'selected-roadmap', name: '所属 Roadmap', contexts: ['create', 'detail'], requiredOnCreate: true }
const iterationField = { id: 'planned-iteration', name: '规划迭代', contexts: ['create', 'detail'], requiredOnCreate: true }
const requestField = { id: 'linked-request', name: '所属需求', contexts: ['detail'] }
const iterationSettings = '[aria-label="字段绑定 ' + iterationField.name + '"]'
const pilot = await startPilot('cross-space-paths')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ suffix, actors, api, page }) {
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
  const pathLabel = `${pathOption.sourceRelationName} → ${pathOption.viaSpaceName} / ${pathOption.viaTypeName} ← ${pathOption.targetRelationName}`

  const admin = await page('admin')
  async function openBindings() {
    await admin.navigate()
    await admin.pick('当前项目', source.project.name)
    await admin.click('aside button', '项目设置')
    await admin.click('button.config-type', '跨空间字段绑定')
  }
  await openBindings()
  await admin.pick('绑定 ' + roadmapField.name, sourceHop.name, true)
  await admin.pick('绑定 ' + iterationField.name, direct.name, true)
  await admin.click(iterationSettings + ' button', '候选范围', true)
  await admin.pick('共享关系路径', pathLabel, false, iterationSettings)
  await admin.click('button', '保存字段绑定')
  await admin.hasText('已保存跨空间字段绑定。')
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

  const editor = await page('memberA')
  await editor.navigate()
  await editor.pick('当前项目', source.project.name)
  await editor.click('button', '新建工作项')
  await editor.pick('工作项类型', source.type.name, false, dialog)
  const title = '按路线图规划迭代'
  await editor.field('名称', title, dialog)
  const label = (record, endpoint) => record.title + ' · ' + endpoint.project.name
  await editor.pick(roadmapField.name, label(west, mediator), false, dialog)
  await editor.pick(iterationField.name, label(westIteration, target), false, dialog)
  await editor.buttonByName('清除 ' + roadmapField.name, dialog)
  await editor.pick(roadmapField.name, label(east, mediator), false, dialog)
  await editor.hasText('路径起点已更改，请重新选择关联工作项。')

  const picker = await editor.waitFor((scope, field) => {
    const input = [...(document.querySelector(scope)?.querySelectorAll('input') ?? [])].find((element) =>
      [...(element.labels ?? [])].some((item) => item.innerText.trim().startsWith(field)))
    if (!input || input.value) return false
    input.focus()
    input.click()
    if (!input.getAttribute('aria-controls')) {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    }
    return input.id
  }, dialog, iterationField.name)
  await editor.waitFor((inputID, expected, selected) => {
    const list = document.getElementById(document.getElementById(inputID)?.getAttribute('aria-controls'))
    const choices = [...(list?.querySelectorAll('[role="option"]') ?? [])].filter((item) => item.getClientRects().length)
    if (JSON.stringify(choices.map((item) => item.innerText.trim()).sort()) !== JSON.stringify(expected)) return false
    choices.find((item) => item.innerText.trim() === selected).click()
    return true
  }, picker, [label(eastIteration, target), label(secondEastIteration, target)].sort(), label(eastIteration, target))
  await editor.click(dialog + ' button', '创建')
  await editor.waitFor((label) => [...document.querySelectorAll('button')].some((button) =>
    button.getClientRects().length && button.getAttribute('aria-label') === label), '解除与 ' + eastIteration.title + ' 的跨空间关联')
  const record = (await api('GET', source.path + '/records')).items.find((item) => item.title === title)
  assert.ok(record)
  const sourceRecordPath = recordPath(source, record)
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
  const reciprocalOnly = await api('PUT', bindingsPath, { expectedRevision: bound.revision, bindings: bound.bindings.map((binding) =>
    binding.fieldId === iterationField.id ? { ...binding, candidateScope: {} } : binding) })
  const reciprocalForm = await api('GET', source.path + '/record-types/' + source.type.id + '/create-form', undefined, { role: 'memberA' })
  assert.equal(reciprocalForm.crossSpaceFields.find(({ id }) => id === iterationField.id)?.pathSourceFieldId, undefined)
  assert.deepEqual((await draftCandidates(east)).items.find(({ id }) => id === eastIteration.id)?.pathSourceRelationIds, [sourceHop.id])

  await editor.navigate()
  await editor.pick('当前项目', source.project.name)
  await editor.click('button', '新建工作项')
  await editor.pick('工作项类型', source.type.name, false, dialog)
  await editor.field('名称', '在对端配置路径的草稿', dialog)
  await editor.pick(roadmapField.name, label(east, mediator), false, dialog)
  await editor.pick(iterationField.name, label(eastIteration, target), false, dialog)
  await editor.buttonByName('清除 ' + roadmapField.name, dialog)
  await editor.pick(roadmapField.name, label(west, mediator), false, dialog)
  await editor.hasText('路径起点已更改，请重新选择关联工作项。')
  await editor.pick(iterationField.name, label(westIteration, target), false, dialog)
  await editor.click(dialog + ' button', '取消')

  const restored = await api('PUT', bindingsPath, { expectedRevision: reciprocalOnly.revision, bindings: bound.bindings })

  await api('POST', targetHop.path + ':revoke', { expectedRevision: targetHop.revision })
  assert.deepEqual((await savedCandidates('memberA')).items, [])
  const afterRevoke = await link(target, secondEastIteration, source, record, direct, { role: 'memberA', status: 404 })
  assert.equal(afterRevoke.code, 'cross_space_link_not_found')
  const historical = (await storedEdges()).items.find(({ relationId }) => relationId === direct.id)
  assert.equal(historical?.record.id, eastIteration.id)
  await api('DELETE', sourceRecordPath + '/cross-space-links/' + historical.id, undefined, { role: 'memberA', status: 204 })
  assert.deepEqual((await storedEdges()).items.map(({ record }) => record.id), [east.id])

  await openBindings()
  await admin.hasText('已保存的路径当前不可用，关联会受限。可更换或清除路径。')
  assert.deepEqual((await api('GET', bindingsPath)).bindings.find(({ fieldId }) => fieldId === iterationField.id)?.candidateScope?.sharedPath, sharedPath)
  await admin.click(iterationSettings + ' button', '清除失效路径')
  await admin.click('button', '保存字段绑定')
  await admin.hasText('已保存跨空间字段绑定。')
  const cleared = await api('GET', bindingsPath)
  assert.equal(cleared.revision, restored.revision + 1)
  assert.equal(cleared.bindings.find(({ fieldId }) => fieldId === iterationField.id)?.candidateScope?.sharedPath, undefined)

  admin.assertHealthy()
  editor.assertHealthy()
  console.log('cross-space paths: approved shared Roadmap, local and reciprocal draft selection, hidden and revoked path checks, historical unlink')
}
