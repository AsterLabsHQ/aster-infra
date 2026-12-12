import assert from 'node:assert/strict'
import { createProject, createProjectWithDefinition, enqueueNode, publishTemplate, startPilot, submitNode } from './harness.mjs'
import { checkEmptyProject } from './business-helpers.mjs'
import { publishProduction } from './content-authoring.mjs'

const { api, actors, suffix } = await startPilot('content')
const space = await api('POST', '/spaces', { name: '内容制作 ' + suffix })
const name = '制作模板 ' + suffix
assert.ok(space.id)
const checkIsolation = await checkEmptyProject(api, space, suffix)
const { templateId, draftPath, saved } = await publishProduction(api, space.id, name)
const input = { spaceId: space.id, templateId, templateRevision: 1 }
const project = await createProject(api, { name: '短片制作 ' + suffix, ...input })
assert.ok(project.id)
assert.equal(project.templateId, templateId)
assert.equal(project.templateRevision, 1)
await checkIsolation()
const projectPath = '/projects/' + project.id
for (const role of ['memberA', 'memberB', 'viewer']) {
  await api('PUT', projectPath + '/members/' + actors[role], { role: role === 'viewer' ? 'viewer' : 'editor' })
}
const path = projectPath + '/records'
const recordPath = record => path + '/' + record.id
const asset = (title, values) => api('POST', path, {
  typeId: 'asset', title, values,
  roleAssignments: { lead: [actors.memberA], model: [actors.memberA, actors.memberB], rig: [actors.memberA], qa: [actors.memberA, actors.memberB] },
})
const alan = await asset('阿岚', { category: 'character', cost: 9007199254740991 })
const ahe = await asset('阿禾', { category: 'character', cost: 2.3, secret: true })
const lamp = await asset('油灯', { category: 'prop' })
const shot = await api('POST', path, { typeId: 'shot', title: '开场镜头', initialLinks: [
  { relationId: 'cast', direction: 'forward', recordId: alan.id },
  { relationId: 'cast', direction: 'forward', recordId: ahe.id },
  { relationId: 'props', direction: 'forward', recordId: lamp.id },
] }, { role: 'memberA' })
assert.ok(shot.id)
const links = await api('GET', `${recordPath(shot)}/links`, undefined, { role: 'memberA' })
assert.deepEqual(links.items.filter(link => link.relationId === 'cast').map(link => link.record.title).sort(), ['阿岚', '阿禾'].sort())
assert.deepEqual(links.items.filter(link => link.relationId === 'props').map(link => link.record.title), ['油灯'])
const rollups = await api('GET', `${recordPath(shot)}/rollups`, undefined, { role: 'memberA' })
assert.equal(rollups.items.find(item => item.id === 'size').value, 2)
assert.equal(rollups.items.find(item => item.id === 'cost-sum').exactValue, '9007199254740993.3')
const observerRollups = await api('GET', `${recordPath(shot)}/rollups`, undefined, { role: 'viewer' })
assert.equal(observerRollups.items.find(item => item.id === 'size').value, 1)
assert.equal(observerRollups.items.find(item => item.id === 'cost-sum').exactValue, '9007199254740991')
const observerLinks = await api('GET', `${recordPath(shot)}/links`, undefined, { role: 'viewer' })
assert.deepEqual(observerLinks.items.filter(link => link.relationId === 'cast').map(link => link.record.title), ['阿岚'])
await api('GET', recordPath(ahe), undefined, { role: 'viewer', status: 404 })
await api('PATCH', recordPath(ahe), { revision: (await api('GET', recordPath(ahe))).revision, values: { cost: 3.3 } })
const changed = await api('GET', recordPath(shot) + '/rollups', undefined, { role: 'memberA' })
assert.equal(changed.items.find(item => item.id === 'cost-sum').exactValue, '9007199254740994.3')
const records = (role = 'admin') => api('POST', path + ':query', {}, { role })
const beforeFailure = await records()
const rejected = await api('POST', `${projectPath}/records`, {
  title: '错误地把油灯选为角色', typeId: 'shot',
  initialLinks: [{ relationId: 'cast', direction: 'forward', recordId: lamp.id }],
}, { role: 'memberA', status: 400 })
assert.equal(rejected.code, 'invalid_link_category')
assert.deepEqual(await records(), beforeFailure)

const tasks = await api('POST', recordPath(alan) + '/task-templates/pack:apply', {})
assert.equal(tasks.items.length, 2)
const generated = (await records()).items.filter(item => ['model', 'rig'].includes(item.typeId))
assert.equal(generated.length, 2)
const [model, rig] = await Promise.all(['model', 'rig'].map(type =>
  api('GET', recordPath(generated.find(item => item.typeId === type)))))
assert.deepEqual(model.assigneeIds.toSorted(), [actors.memberA, actors.memberB].toSorted())
assert.deepEqual(rig.assigneeIds, [actors.memberA])
assert.equal(model.ownerId, alan.id)
assert.equal(rig.ownerId, alan.id)
assert.deepEqual(rig.predecessorIds, [model.id])
for (const task of [model, rig]) {
  const links = await api('GET', recordPath(task) + '/links', undefined, { role: 'memberA' })
  assert.equal(links.items[0].record.id, alan.id)
  await api('GET', recordPath(task), undefined, { role: 'viewer', status: 404 })
}
assert.equal((await api('GET', recordPath(model), undefined, { role: 'memberB' })).id, model.id)
await api('GET', recordPath(rig), undefined, { role: 'memberB', status: 404 })
assert.ok(!(await records('viewer')).items.some(item => [model.id, rig.id].includes(item.id)))
await api('POST', path, { title: '只读成员创建', typeId: 'shot' }, { role: 'viewer', status: 403 })

const root = recordPath(alan)
const flow = (role = 'admin') => api('GET', root + '/node-flow', undefined, { role })
const signoff = flow => flow.nodes.find(node => node.nodeId === 'qa')
const parallel = await submitNode(api, root, 'lead', { role: 'memberA' })
assert.deepEqual(parallel.nodes.filter(node => node.state === 'active').map(node => node.nodeId).sort(), ['model', 'rig'])
const mesh = await submitNode(api, root, 'model', { role: 'memberB' })
assert.equal(signoff(mesh).state, 'inactive')
const signing = await submitNode(api, root, 'rig', { role: 'memberA' })
assert.equal(signoff(signing).state, 'active')
assert.equal(signoff(await flow('viewer')).canSubmit, undefined)
await api('POST', root + '/node-flow/nodes/qa:act', {
  revision: signoff(signing).submissionRevision, attempt: signoff(signing).attempt, action: 'confirm',
}, { role: 'viewer', status: 403, headers: { 'Idempotency-Key': suffix + '-viewer' } })
assert.deepEqual(await flow('memberA'), signing)

const [workflow] = saved.definition.workflows
const nodes = workflow.nodeFlow.nodes.map(node => node.id === 'lead' ? { ...node, name: '新版启动制作' } : node)
const revision = await api('PUT', draftPath, {
  draftRevision: saved.draftRevision, name,
  definition: { ...saved.definition, workflows: [{ ...workflow, nodeFlow: { ...workflow.nodeFlow, nodes } }] },
})
assert.equal((await publishTemplate(api, draftPath, revision.draftRevision)).revision, 2)
const upgradePath = '/templates/' + templateId + '/upgrade-projects'
const target = { templateRevision: 2, projects: [{ projectId: project.id }] }
const preview = await api('POST', upgradePath + ':preview', target)
assert.equal(preview.projects[0].status, 'ready', JSON.stringify(preview.projects[0].issues))
assert.ok(preview.previewHash)
const upgrade = await api('POST', upgradePath + ':apply', {
  ...target, previewHash: preview.previewHash, publishConflictFree: true,
})
assert.equal(upgrade.templateRevision, 2)
assert.equal(upgrade.projects[0].status, 'published')
const nextAsset = await asset('下一版新资产', { category: 'character' })
const startName = flow => flow.nodeFlow.nodes.find(node => node.id === 'lead').name
const nextFlow = await api('GET', recordPath(nextAsset) + '/node-flow')
assert.equal(startName(nextFlow), '新版启动制作')
assert.deepEqual((await flow()).nodeFlow, parallel.nodeFlow)
assert.equal(startName(await flow()), '启动制作')
const historical = await createProject(api, { ...input, name: '历史版本复用 ' + suffix })
assert.equal(historical.templateRevision, 1)
const historicalPath = '/projects/' + historical.id
const historicalDraft = await api('GET', historicalPath + '/definition-draft')
assert.equal(startName(historicalDraft.configuration.workflows[0]), '启动制作')
assert.deepEqual((await api('POST', historicalPath + '/records:query', {})).items, [])

const receipt = await enqueueNode(api, root, 'qa', { role: 'memberA' })
assert.equal(receipt.expiresAt, undefined)
const firstVote = await flow()
assert.deepEqual(signoff(firstVote).confirmedMemberIds, [])
assert.equal(signoff(firstVote).state, 'active')
assert.equal(firstVote.status, 'active')
const history = () => api('GET', root + '/history')
const beforeRejection = await history()
const memberFlow = await flow('memberB')
assert.equal(memberFlow.forms.signoff.fields.find(field => field.id === 'review').required, true)
// Admission acknowledges an opinion. Without the required form the worker cannot finalize it.
await enqueueNode(api, root, 'qa', { role: 'memberB' })
await submitNode(api, recordPath(nextAsset), 'lead', { role: 'memberA' })
assert.deepEqual(await flow(), firstVote)
assert.deepEqual(await history(), beforeRejection)
const review = '角色与绑定可交付'
const final = await submitNode(api, root, 'qa', { role: 'memberB', values: { review } })
assert.equal(final.state, 'completed')
assert.equal(final.status, 'done')
assert.deepEqual(final.nodeFlow, parallel.nodeFlow)
assert.deepEqual(signoff(final).confirmedMemberIds.toSorted(), [actors.memberA, actors.memberB].toSorted())
assert.equal((await api('GET', root)).values.review, review)
const opinions = (await history()).items.filter(entry => entry.data?.nodeId === 'qa')
assert.ok(opinions.some(entry => entry.type === 'work_item.node_confirmed' && entry.actor.id === actors.memberA))
assert.ok(opinions.some(entry => entry.type === 'work_item.node_completed' && entry.actor.id === actors.memberB))
await verifyProductionDeliveryView({ api, actors, suffix })
console.log('PASS content: scoped rollups, classified links, tasks, parallel review and cross-space delivery')

async function verifyProductionDeliveryView({ suffix, actors, api }) {
  const viewName = '资产工序与交付评审'
  const view = { id: 'asset-delivery', name: viewName, sources: [
    { id: 'tasks', name: '制作工序', relationId: 'asset-tasks', direction: 'outbound' },
    { id: 'reviews', name: '交付评审', crossSpaceFieldId: 'delivery-reviews',
      crossSpaceFilter: { fieldKey: 'include-in-delivery', fieldKind: 'boolean', operator: 'eq', value: true } },
  ], columns: [{ kind: 'title' }, { kind: 'type' }, { kind: 'project' }, { kind: 'aggregate', aggregateFieldId: 'hours' },
    { kind: 'field', id: 'review-notes', name: '内部评审备注', fieldKind: 'text', mappings: [
      { sourceId: 'reviews', fieldKey: 'internal-notes' },
    ] }] }
  const type = (id, name, fieldBindings = []) => ({ id, key: id, name, fieldBindings, roleIds: [], workflowIds: [] })
  const field = (id, key, name, kind) => ({ id, key, name, kind })
  const makeSpace = async (name, definition) => {
    const space = await api('POST', '/spaces', { name: name + ' ' + suffix })
    const project = await createProjectWithDefinition(api, { spaceId: space.id, name: name + '项目 ' + suffix }, definition)
    return { space, project }
  }
  const production = await makeSpace('角色资产交付', {
    fields: [field('task-hours', 'task-hours', '制作工时', 'number')],
    aggregateFields: [{ id: 'hours', key: 'planned-hours', name: '预计工时', fieldKind: 'number', mappings: [
      { typeId: 'task', fieldId: 'task-hours' }, { anchorTypeId: 'asset', crossSpaceFieldId: 'delivery-reviews', fieldKey: 'review-hours' },
    ] }],
    types: [{ ...type('asset', '角色资产'), detailFormId: 'asset-detail',
      crossSpaceFields: [{ id: 'delivery-reviews', name: '交付评审', contexts: ['detail'] }] },
    type('task', '制作任务', [{ fieldId: 'task-hours' }])],
    forms: [{ id: 'asset-detail', key: 'asset-detail', name: '角色资产详情', typeId: 'asset', context: 'detail', fields: [],
      detailLayout: { tabs: [{ id: 'delivery', name: '交付情况', relatedViews: [view] }] } }],
    relations: [{ id: 'asset-tasks', name: '制作任务', reverseName: '所属资产', sourceTypeId: 'asset', targetTypeId: 'task' }],
  })
  const quality = await makeSpace('美术制作质检', {
    fields: [field('peer-hours-id', 'review-hours', '预计评审工时', 'number'),
      field('in-delivery-id', 'include-in-delivery', '计入交付', 'boolean'), field('notes-id', 'internal-notes', '内部备注', 'text')],
    roles: [{ id: 'qa', key: 'qa', name: '质检负责人' }],
    types: [{ ...type('review', '交付评审', [{ fieldId: 'peer-hours-id' }, { fieldId: 'in-delivery-id' },
      { fieldId: 'notes-id', readRoleIds: ['qa'] }]), roleIds: ['qa'] }],
  })
  const grant = await api('POST', '/spaces/' + production.space.id + '/cross-space-relations', {
    name: '资产送审', reverseName: '所属送审资产', source: { spaceId: production.space.id, projectId: production.project.id, typeId: 'asset' },
    target: { spaceId: quality.space.id, projectId: quality.project.id, typeId: 'review' },
  })
  const relationPath = '/spaces/' + quality.space.id + '/cross-space-relations/' + grant.id
  const relation = await api('POST', relationPath + ':accept', { expectedRevision: grant.revision })
  const local = '/projects/' + production.project.id
  const peer = '/projects/' + quality.project.id
  await api('PUT', local + '/cross-space-field-bindings', { expectedRevision: 0, bindings: [
    { typeId: 'asset', fieldId: 'delivery-reviews', relationId: relation.id },
  ] })
  await api('PUT', local + '/members/' + actors.memberA, { role: 'editor' })
  await api('PUT', peer + '/members/' + actors.memberA, { role: 'viewer' })
  const asset = await api('POST', local + '/records', { typeId: 'asset', title: '场景角色阿岚' })
  const task = await api('POST', local + '/records', { typeId: 'task', title: '模型交付整改', values: { 'task-hours': 8.5 } })
  const laterTask = await api('POST', local + '/records', { typeId: 'task', title: '贴图打包补充', values: { 'task-hours': 18 } })
  for (const item of [task, laterTask]) await api('POST', local + '/links', { relationId: 'asset-tasks', sourceId: asset.id, targetId: item.id })
  const sourceRecord = local + '/records/' + asset.id
  const createReview = async (title, visible, hours) => {
    const record = await api('POST', peer + '/records', { typeId: 'review', title,
      values: { 'peer-hours-id': hours, 'in-delivery-id': visible, 'notes-id': '审核组专用信息' } })
    await api('POST', sourceRecord + '/cross-space-links', { relationId: relation.id,
      targetProjectId: quality.project.id, targetRecordId: record.id })
    return record
  }
  const review = await createReview('模型交付验收', true, 8.5)
  const internalReview = await createReview('交付前内部试评', false, 0.5)
  const url = sourceRecord + '/related-views/' + view.id + ':query'
  const operations = { filter: { fieldId: 'hours', operator: 'lt', value: 10 }, groupColumnId: 'hours', limit: 1 }
  const first = await api('POST', url, operations, { role: 'memberA' })
  const second = await api('POST', url, { ...operations, cursor: first.nextCursor }, { role: 'memberA' })
  assert.equal(first.items[0].recordId, review.id)
  assert.ok(first.nextCursor)
  assert.equal(second.items[0].recordId, task.id)
  assert.equal(first.items[0].groupKey, second.items[0].groupKey)
  assert.equal(second.nextCursor, undefined)
  assert.ok(!first.operationColumns.some(({ id }) => id === 'review-notes'))
  assert.ok(!JSON.stringify(first).includes('审核组专用信息'))
  assert.ok(![...first.items, ...second.items].some(({ recordId }) => recordId === internalReview.id))

  await api('DELETE', peer + '/members/' + actors.memberA)
  const withdrawn = await api('POST', url, { ...operations, cursor: first.nextCursor }, { role: 'memberA', status: 409 })
  assert.equal(withdrawn.code, 'stale_query_cursor')
  assert.deepEqual((await api('POST', url, operations, { role: 'memberA' })).items.map(({ recordId }) => recordId), [task.id])
}
