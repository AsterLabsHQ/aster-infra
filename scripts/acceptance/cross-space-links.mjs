import assert from 'node:assert/strict'
import { createProjectWithDefinition, createProject, startPilot } from './harness.mjs'
import { oauthClient, setEndpointDisabled } from './cross-helpers.mjs'

await run(await startPilot('cross-space-links'))

function workflow(id, name) {
  return { id, key: id, name, initialStatusId: 'todo', statuses: [{ id: 'todo', name: '待制作', category: 'todo' }], transitions: [] }
}

function workItemType(id, name, workflowIds) {
  return { id, key: id, name, workflowIds, defaultWorkflowId: workflowIds[0], fieldBindings: [], roleIds: [] }
}

async function run({ suffix, actors, api, origin }) {
  const source = await api('POST', '/spaces', { name: `镜头规划空间 ${suffix}` })
  const target = await api('POST', '/spaces', { name: `资产交付空间 ${suffix}` })
  await api('PUT', `/spaces/${source.id}/members/${actors.memberA}`, { role: 'member' })
  await api('PUT', `/spaces/${target.id}/members/${actors.memberA}`, { role: 'admin' })

  const shotType = workItemType('shot', '镜头', ['planning'])
  const inactiveShot = { ...workItemType('inactive-shot', '停用的镜头类型', []), disabled: true }
  const shotProject = await createProjectWithDefinition(api, { name: '镜头计划 ' + suffix, spaceId: source.id }, {
    types: [shotType, inactiveShot],
    workflows: [workflow('planning', '镜头规划流程')],
  })
  const disabledAsset = '停用的资产类型'
  const templateName = `跨空间交付模板 ${suffix}`
  const template = await api('POST', '/templates', { name: templateName, spaceId: target.id, draftOnly: true })
  const targetDraftPath = `/templates/${template.id}/draft`
  const blankTarget = await api('GET', targetDraftPath)
  const targetDraft = await api('PUT', targetDraftPath, {
    draftRevision: blankTarget.draftRevision, name: templateName,
    definition: {
      ...blankTarget.definition,
      types: [workItemType('asset', '资产交付', ['public-flow', 'internal-flow']), { ...workItemType('inactive-asset', disabledAsset, []), disabled: true }],
      workflows: [workflow('public-flow', '公开制作流程'), workflow('internal-flow', '内部制作流程')],
    },
  })
  const releasedTarget = await api('POST', `${targetDraftPath}:publish`, { draftRevision: targetDraft.draftRevision })

  const assetProject = await createProject(api, {
    name: '制作交付 ' + suffix, spaceId: target.id, templateId: template.id, templateRevision: releasedTarget.revision,
  })
  const subscriber = await createLinkSubscriber(api, origin, suffix, shotProject.id, assetProject.id)
  await api('PUT', `/projects/${assetProject.id}/members/${actors.memberA}`, { role: 'admin' })
  await api('PUT', `/projects/${shotProject.id}/members/${actors.memberA}`, { role: 'editor' })
  await api('PUT', `/projects/${shotProject.id}/members/${actors.viewer}`, { role: 'viewer' })
  await api('PUT', `/projects/${shotProject.id}/members/${actors.memberB}`, { role: 'editor' })
  const create = (project, typeId, title, workflowId) => api('POST', `/projects/${project.id}/records`, {
    typeId, title, ...(workflowId ? { workflowId } : {}),
  })
  const shot = await create(shotProject, 'shot', '镜头 · SH070')
  const asset = await create(assetProject, 'asset', '公开 · 油灯')
  const another = await create(assetProject, 'asset', '公开 · 座椅')
  const restricted = await create(assetProject, 'asset', '内部 · 原型', 'internal-flow')
  const path = (project, record) => `/projects/${project.id}/records/${record.id}`
  const shotPath = path(shotProject, shot)
  const assetPath = path(assetProject, asset)
  const list = (endpoint, role = 'memberA') => api('GET', `${endpoint}/cross-space-links`, undefined, { role })
  const sourceCatalog = `/spaces/${source.id}/cross-space-relations`
  const targetCatalog = `/spaces/${target.id}/cross-space-relations`

  const proposal = {
    name: '关联交付资产', reverseName: '服务的镜头', sourceMax: 1,
    source: { spaceId: source.id, projectId: shotProject.id, typeId: 'shot' },
    target: { spaceId: target.id, projectId: assetProject.id, typeId: 'asset', workflowIds: ['public-flow'] },
  }
  for (const [side, typeId] of [['source', inactiveShot.id], ['target', 'inactive-asset']]) {
    const disabled = await api('POST', sourceCatalog, {
      ...proposal, [side]: { ...proposal[side], typeId, workflowIds: [] },
    }, { status: 409 })
    assert.equal(disabled.code, 'work_item_type_disabled')
  }
  const proposed = await api('POST', sourceCatalog, proposal)
  const relation = (await api('GET', sourceCatalog)).items.find(item => item.name === proposal.name)
  assert.ok(relation)
  assert.equal(relation.id, proposed.id)
  assert.equal(relation.state, 'pending')
  assert.equal(relation.sourceMax, 1)
  assert.deepEqual(relation.target, proposal.target)
  assert.deepEqual((await list(shotPath)).relations, [])
  const connect = (record, options = {}) => api('POST', `${shotPath}/cross-space-links`, {
    relationId: relation.id, targetProjectId: assetProject.id, targetRecordId: record.id,
  }, { role: 'memberA', ...options })
  assert.equal((await connect(asset, { status: 404 })).code, 'cross_space_link_not_found')

  const transition = async (action, current) => {
    const changed = await api('POST', `${targetCatalog}/${relation.id}:${action}`,
      { expectedRevision: current.revision }, { role: 'memberA' })
    const persisted = (await api('GET', targetCatalog, undefined, { role: 'memberA' })).items.find(item => item.id === relation.id)
    assert.equal(persisted?.state, changed.state)
    assert.equal(persisted.revision, changed.revision)
    return persisted
  }
  const active = await transition('accept', relation)
  assert.equal(active.state, 'active')
  assert.equal(active.revision, relation.revision + 1)
  assert.deepEqual((await list(shotPath, 'viewer')).relations, [])

  await api('PUT', `/projects/${assetProject.id}/members/${actors.memberA}`, { role: 'editor' })
  const candidatesPath = `${shotPath}/cross-space-link-candidates?relationId=${relation.id}`
  const sourceOnly = { role: 'memberB', status: 404 }
  assert.equal((await api('GET', candidatesPath, undefined, sourceOnly)).code, 'cross_space_link_not_found')
  assert.equal((await connect(asset, sourceOnly)).code, 'project_not_found')
  assert.deepEqual((await list(shotPath)).items, [])
  const first = await api('GET', `${candidatesPath}&limit=1`, undefined, { role: 'memberA' })
  assert.equal(first.items.length, 1)
  assert.ok(first.nextCursor)
  const second = await api('GET', `${candidatesPath}&limit=1&cursor=${encodeURIComponent(first.nextCursor)}`, undefined, { role: 'memberA' })
  assert.deepEqual([first.items[0].id, second.items[0].id].sort(), [asset.id, another.id].sort())
  assert.equal(second.nextCursor, undefined)
  assert.deepEqual((await api('GET', `${candidatesPath}&search=${encodeURIComponent('内部')}`, undefined, { role: 'memberA' })).items, [])
  assert.equal((await connect(restricted, { status: 400 })).code, 'invalid_cross_space_link_endpoint')

  const created = await connect(asset)
  const linking = (await list(shotPath)).items.find(item => item.record.title === asset.title)
  assert.ok(linking)
  assert.equal(linking.id, created.id)
  assert.equal(linking.direction, 'outbound')
  assert.equal(linking.record.id, asset.id)
  assert.equal((await connect(asset)).id, linking.id)
  const [shotSignal, assetSignal] = await Promise.all([subscriber.events(shotProject.id), subscriber.events(assetProject.id)])
  assert.equal(shotSignal.length, 1)
  assert.equal(assetSignal.length, 1)
  assert.notEqual(shotSignal[0].event_id, assetSignal[0].event_id)
  assert.deepEqual(shotSignal[0].resource, { type: 'cross_space_link', id: linking.id })
  assert.deepEqual(shotSignal[0].data, {
    relationId: relation.id, sourceProjectId: shotProject.id, sourceRecordId: shot.id,
    targetProjectId: assetProject.id, targetRecordId: asset.id,
  })
  assert.deepEqual(assetSignal[0].data, shotSignal[0].data)
  assert.deepEqual((await list(shotPath, 'viewer')).items, [])
  await connect(another, { status: 409 })
  const inbound = (await list(assetPath)).items[0]
  assert.equal(inbound?.id, linking.id)
  assert.equal(inbound.direction, 'inbound')
  assert.equal(inbound.record.id, shot.id)

  const reverseCandidates = `${assetPath}/cross-space-link-candidates?relationId=${relation.id}`
  const candidates = endpoint => api('GET', endpoint, undefined, { role: 'memberA' })
  await setEndpointDisabled(api, '/projects/' + shotProject.id, shotType.id, true, async () => {
    assert.deepEqual((await candidates(reverseCandidates)).items.map(({ id }) => id), [shot.id])
  })
  const rejected = await api('POST', sourceCatalog, {
    ...proposal, name: '停用后的过时申请', reverseName: '停用后的过时反向关系',
  }, { status: 409 })
  assert.equal(rejected.code, 'work_item_type_disabled')
  assert.equal((await api('GET', sourceCatalog)).items.some(({ name }) => name === '停用后的过时申请'), false)
  assert.deepEqual((await candidates(candidatesPath)).items, [])
  assert.deepEqual((await candidates(reverseCandidates)).items, [])
  assert.equal((await list(shotPath)).items[0]?.id, linking.id)
  assert.equal((await connect(asset)).id, linking.id)
  await api('DELETE', `${assetPath}/cross-space-links/${linking.id}`, undefined, { role: 'memberA', status: 204 })
  assert.deepEqual((await list(shotPath)).items, [])
  await connect(another, { status: 404 })
  await setEndpointDisabled(api, '/projects/' + shotProject.id, shotType.id, false)
  assert.deepEqual((await candidates(reverseCandidates)).items.map(({ id }) => id), [shot.id])
  const restored = await connect(another)
  assert.notEqual(restored.id, linking.id)
  const beforeRevoke = await subscriber.events(shotProject.id)
  assert.deepEqual(beforeRevoke.map(event => event.type), [
    'work_item.cross_space_linked', 'work_item.cross_space_unlinked', 'work_item.cross_space_linked',
  ])
  await api('DELETE', subscriber.grantPath(assetProject.id), undefined, { status: 204 })
  assert.deepEqual(await subscriber.events(shotProject.id), [])
  await api('PUT', subscriber.grantPath(assetProject.id), { role: 'viewer' })
  assert.deepEqual(await subscriber.events(shotProject.id), [])
  await api('DELETE', `${shotPath}/cross-space-links/${restored.id}`, undefined, { role: 'memberA', status: 204 })
  const current = await connect(another)
  const afterRegrant = await subscriber.events(shotProject.id)
  assert.deepEqual(afterRegrant.map(event => event.resource.id), [restored.id, current.id])
  await api('PUT', `/projects/${assetProject.id}/members/${actors.memberA}`, { role: 'admin' })
  const revoked = await transition('revoke', active)
  assert.equal(revoked.state, 'revoked')
  assert.equal(revoked.revision, active.revision + 1)
  assert.deepEqual(await list(shotPath), { items: [], relations: [] })
  assert.deepEqual((await list(path(assetProject, another))).items, [])
  await connect(asset, { status: 404 })
  assert.deepEqual(await subscriber.events(shotProject.id), [])
  console.log('PASS cross-space links: scoped candidates, endpoint disable and reenable, historical unlink, bilateral revoke, OAuth subscription')
}

async function createLinkSubscriber(api, origin, suffix, sourceProjectId, targetProjectId) {
  const eventTypes = ['work_item.cross_space_linked', 'work_item.cross_space_unlinked']
  const catalog = await api('GET', '/event-types')
  for (const type of eventTypes) assert.ok(catalog.items.some(item => item.type === type))
  const scopes = ['events:read']
  const app = await api('POST', '/applications', { name: `关联订阅 ${suffix}`, visibility: 'private', scopes })
  const credential = await api('POST', '/application-installations', { applicationId: app.id, scopes })
  const install = credential.installation.id
  const grantPath = projectId => `/application-installations/${install}/projects/${projectId}`
  const subscriptions = new Map()
  for (const projectId of [sourceProjectId, targetProjectId]) {
    await api('PUT', grantPath(projectId), { role: 'viewer' })
    const { subscription } = await api('POST', '/subscriptions', { installationId: install, projectId, eventTypes })
    subscriptions.set(projectId, subscription)
  }
  const client = await oauthClient(origin, credential, scopes[0])
  const events = async projectId => {
    const subscription = subscriptions.get(projectId)
    const feed = await api('GET', `/subscriptions/${subscription.id}/events?cursor=${encodeURIComponent(subscription.startCursor)}`,
      undefined, client)
    return feed.items
  }
  return { events, grantPath }
}
