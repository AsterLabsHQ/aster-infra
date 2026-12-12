import assert from 'node:assert/strict'
import { startPilot, submitNode } from './harness.mjs'
import { checkEmptyProject, createAndRead, createFromTemplate } from './business-helpers.mjs'
import { publishSoftwareTemplate } from './software-authoring.mjs'

const { api, actors, suffix } = await startPilot('software')
const space = await api('POST', '/spaces', { name: '软件交付空间 ' + suffix })
assert.ok(space.id)
const checkIsolation = await checkEmptyProject(api, space, suffix)
const template = await api('POST', '/templates', { spaceId: space.id, name: '交付验收模板 ' + suffix, draftOnly: true })
assert.ok(template.id)
assert.equal(template.spaceId, space.id)
const templatePath = '/templates/' + template.id
assert.deepEqual((await api('GET', templatePath + '/draft')).definition.types, [])
assert.equal(await publishSoftwareTemplate(api, template, '联合会签'), 1)
const create = (name, templateRevision) => createFromTemplate(api, {
  spaceId: space.id, name: name + ' ' + suffix, templateId: template.id, templateRevision,
})
const project = await create('软件交付验收', 1)
const path = '/projects/' + project.id
const records = path + '/records'
assert.deepEqual((await api('GET', records)).items, [])
await checkIsolation()
await moduleViews(path)
const identities = await Promise.all(['memberA', 'memberB', 'viewer'].map(role => api('GET', '/me', undefined, { role })))
assert.equal(new Set(identities.map(member => member.id)).size, 3)
for (const role of ['memberA', 'memberB', 'viewer']) {
  await api('PUT', path + '/members/' + actors[role], { role: role === 'viewer' ? 'viewer' : 'editor' })
}

const roleAssignments = { lead: [actors.memberA], reviewers: [actors.memberA, actors.memberB], publisher: [actors.memberB] }
const createStory = title => api('POST', records, { typeId: 'story', title, roleAssignments })
const story = await createStory('需求 · 导出审计明细')
const storyPath = records + '/' + story.id
const iteration = await api('POST', records, { typeId: 'iteration', title: '迭代 · 六月交付' })
await api('POST', path + '/links', { relationId: 'stories', sourceId: iteration.id, targetId: story.id })

const defects = []
for (const [role, title] of [['memberA', '缺陷 · CSV 编码错误'], ['memberB', '缺陷 · 日期筛选偏移']]) {
  const defect = await createAndRead(api, records, { typeId: 'defect', title, assigneeIds: [actors[role]] }, { role })
  assert.equal(defect.typeId, 'defect')
  assert.equal(defect.status, 'open')
  await api('PATCH', records + '/' + defect.id, { revision: defect.revision, status: 'done' }, { role })
  const fixed = await api('GET', records + '/' + defect.id, undefined, { role })
  assert.equal(fixed.status, 'done')
  assert.deepEqual(fixed.assigneeIds, [actors[role]])
  await api('POST', path + '/links', { relationId: 'defects', sourceId: story.id, targetId: defect.id })
  defects.push(defect.id)
}
const links = async (role, relation) => {
  const result = await api('GET', storyPath + '/links?relationId=' + relation, undefined, { role })
  return result.items.map(link => link.record.id).sort()
}
assert.deepEqual(await links('admin', 'defects'), defects.toSorted())
assert.deepEqual(await links('memberA', 'defects'), [defects[0]])
assert.deepEqual(await links('memberB', 'defects'), [defects[1]])
assert.deepEqual(await links('viewer', 'defects'), [])
assert.deepEqual(await links('admin', 'stories'), [iteration.id])
await api('GET', records + '/' + defects[0], undefined, { role: 'memberB', status: 404 })

const flow = (role = 'admin') => api('GET', storyPath + '/node-flow', undefined, { role })
const node = (snapshot, id) => snapshot.nodes.find(item => item.nodeId === id)
const act = (id, role, options) => submitNode(api, storyPath, id, { role, ...options })
const reviewName = snapshot => snapshot.nodeFlow.nodes.find(item => item.id === 'quality').name
const qualityPath = storyPath + '/node-flow/nodes/quality:act'
const parallel = await act('intake', 'memberA')
assert.equal(node(parallel, 'quality').state, 'active')
assert.equal(node(parallel, 'implementation').state, 'active')
assert.equal(node(await flow('viewer'), 'quality').canSubmit, undefined)
const first = node(parallel, 'quality')
const oldCommand = { action: 'confirm', revision: first.submissionRevision, attempt: first.attempt }
await api('POST', qualityPath, oldCommand, {
  role: 'viewer', status: 403, headers: { 'Idempotency-Key': suffix + '-viewer' },
})

const history = async () => (await api('GET', storyPath + '/history')).items
async function countersign(proof) {
  const pending = await act('quality', 'memberA', { until: value => node(value, 'quality').state === 'active' })
  assert.equal(node(pending, 'quality').state, 'active')
  assert.deepEqual(node(pending, 'quality').confirmedMemberIds, [])
  if (node(pending, 'quality').attempt === first.attempt) {
    // Admission revisions are caller-scoped. A's pre-vote token cannot authorize B.
    const before = await history()
    const invalid = await api('POST', qualityPath, oldCommand, {
      role: 'memberB', status: 409, headers: { 'Idempotency-Key': suffix + '-old-vote' },
    })
    assert.equal(invalid.code, 'stale_revision')
    assert.deepEqual(await flow('memberA'), pending)
    assert.deepEqual(await history(), before)
  }
  const committed = await act('quality', 'memberB', { values: { proof } })
  assert.equal(node(committed, 'quality').state, 'completed')
  assert.deepEqual(new Set(node(committed, 'quality').confirmedMemberIds), new Set(roleAssignments.reviewers))
  assert.equal((await api('GET', storyPath)).values.proof, proof)
  return committed
}

const reviewed = await countersign('两名评审已核对筛选与编码')
assert.equal(node(reviewed, 'ship').state, 'inactive')
const implemented = await act('implementation', 'memberA')
assert.equal(node(implemented, 'ship').state, 'active')
const returned = await act('ship', 'memberB', {
  action: 'return', targetNodeId: 'intake', reason: '补验空白筛选',
  until: value => node(value, 'intake').attempt === 2 && node(value, 'intake').state === 'active',
})
assert.equal(node(returned, 'intake').attempt, 2)
assert.equal(node(returned, 'intake').state, 'active')
assert.ok(returned.attempts.some(attempt => attempt.nodeId === 'ship' && attempt.returnReason === '补验空白筛选'))
assert.ok((await history()).some(entry => entry.type === 'work_item.node_returned' && entry.actor.id === actors.memberB))

assert.equal(await publishSoftwareTemplate(api, template, '联合会签（二版）'), 2)
const target = { templateRevision: 2, projects: [{ projectId: project.id }] }
const preview = await api('POST', templatePath + '/upgrade-projects:preview', target)
assert.equal(preview.projects[0].status, 'ready', JSON.stringify(preview.projects[0].issues))
assert.ok(preview.previewHash)
const result = await api('POST', templatePath + '/upgrade-projects:apply', {
  ...target, previewHash: preview.previewHash, publishConflictFree: true,
})
assert.equal(result.projects[0].status, 'published')
assert.equal(result.templateRevision, 2)
const published = await api('GET', path + '/definition-draft')
assert.equal(reviewName(published.configuration.workflows.find(flow => flow.id === 'delivery')), '联合会签（二版）')
const nextStory = await createStory('二版需求 · 导出预览')
assert.deepEqual((await flow()).nodeFlow, parallel.nodeFlow)
assert.equal(reviewName(await flow()), '联合会签')
const current = await api('GET', records + '/' + nextStory.id + '/node-flow')
assert.equal(reviewName(current), '联合会签（二版）')
assert.deepEqual(current.nodeFlow, published.configuration.workflows.find(flow => flow.id === 'delivery').nodeFlow)

const second = await act('intake', 'memberA')
assert.equal(node(second, 'quality').attempt, 2)
const previous = await history()
const beforeStale = await flow()
const stale = await api('POST', qualityPath, oldCommand, {
  role: 'memberA', status: 409, headers: { 'Idempotency-Key': suffix + '-old-round' },
})
assert.equal(stale.code, 'node_attempt_conflict')
assert.deepEqual(await flow(), beforeStale)
assert.deepEqual(await history(), previous)
await act('implementation', 'memberA')
await countersign('空白筛选已补验')
await act('ship', 'memberB')
assert.equal((await api('GET', storyPath)).status, 'released')
assert.equal(reviewName(await flow()), '联合会签')
assert.deepEqual((await flow()).nodeFlow, parallel.nodeFlow)

async function moduleViews(projectPath) {
  const config = await api('GET', projectPath + '/configuration')
  const views = (await api('GET', projectPath + '/views')).items
  return ['ready', 'released'].map(status => {
    const module = config.modules.find(item => item.id === status)
    assert.equal(module.name, status === 'ready' ? '需求待评审' : '已上线需求')
    const viewId = module.defaultViewId
    assert.equal(views.find(item => item.id === viewId)?.statusId, status)
    return viewId
  })
}
const [ready, released] = await moduleViews(path)
const visible = async viewId => (await api('POST', records + ':query', { viewId })).items.map(item => item.id)
assert.deepEqual(await visible(ready), [nextStory.id])
assert.deepEqual(await visible(released), [story.id])

for (const [version, label] of [[1, '联合会签'], [2, '联合会签（二版）']]) {
  const sibling = await create('复用独立版本 ' + version, version)
  const siblingPath = '/projects/' + sibling.id
  assert.deepEqual((await api('GET', siblingPath + '/records')).items, [])
  await api('GET', siblingPath + '/workspace', undefined, { role: 'memberA', status: 404 })
  const views = await moduleViews(siblingPath)
  const currentViews = (await api('GET', path + '/views')).items
  assert.ok(views.every(view => !currentViews.some(entry => entry.id === view)))
  const draft = await api('GET', siblingPath + '/definition-draft')
  const delivery = draft.configuration.workflows.find(item => item.id === 'delivery')
  assert.equal(reviewName(delivery), label)
}
console.log('software: linked private defects, countersignatures, return, template upgrade, pinned workflows and isolated views verified')
