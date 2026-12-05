import assert from 'node:assert/strict'
import { startPilot } from './harness.mjs'

const dialog = '[role="dialog"]'
const relationSection = '[aria-label="跨空间关联"]'
const spaceTabs = '[aria-label="空间配置栏目"] [role="tab"]'

const pilot = await startPilot('cross-space-links')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

function workflow(id, name) {
  return { id, key: id, name, initialStatusId: 'todo', statuses: [{ id: 'todo', name: '待制作', category: 'todo' }], transitions: [] }
}

function workItemType(id, name, workflowIds) {
  return { id, key: id, name, workflowIds, defaultWorkflowId: workflowIds[0], fieldBindings: [], roleIds: [] }
}

async function run({ suffix, actors, api, page }) {
  const source = await api('POST', '/spaces', { name: `镜头规划空间 ${suffix}` })
  const target = await api('POST', '/spaces', { name: `资产交付空间 ${suffix}` })
  await api('PUT', `/spaces/${source.id}/members/${actors.memberA}`, { role: 'member' })
  await api('PUT', `/spaces/${target.id}/members/${actors.memberA}`, { role: 'admin' })

  const sourceDraftPath = `/spaces/${source.id}/configuration/draft`
  const disabledShot = '停用的镜头类型'
  const disabledAsset = '停用的资产类型'
  const blankSource = await api('GET', sourceDraftPath)
  const sourceDraft = await api('PUT', sourceDraftPath, {
    ...blankSource, types: [workItemType('shot', '镜头', ['planning']), { ...workItemType('inactive-shot', disabledShot, []), disabled: true }],
    workflows: [workflow('planning', '镜头规划流程')],
  })
  const releasedSource = await api('POST', `/spaces/${source.id}/configuration:publish`, { draftRevision: sourceDraft.revision })

  const templateName = `跨空间交付模板 ${suffix}`
  const template = await api('POST', '/templates', { name: templateName, spaceId: target.id, independentDefinitions: true, draftOnly: true })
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

  const makeProject = async (name, definition) => {
    const input = { name: `${name} ${suffix}`, ...definition }
    const preview = await api('POST', '/projects:preview', input)
    assert.equal(preview.canCreate, true)
    return api('POST', '/projects', { ...input, previewHash: preview.previewHash })
  }
  const shotProject = await makeProject('镜头计划', { spaceId: source.id, spaceReleaseRevision: releasedSource.revision })
  const assetProject = await makeProject('制作交付', { spaceId: target.id, templateId: template.id, templateRevision: releasedTarget.revision })
  const subscriber = await createLinkSubscriber(api, suffix, shotProject.id, assetProject.id)
  for (const project of [shotProject, assetProject]) {
    await api('PUT', `/projects/${project.id}/members/${actors.memberA}`, { role: 'editor' })
  }
  await api('PUT', `/projects/${shotProject.id}/members/${actors.viewer}`, { role: 'viewer' })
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

  const admin = await page('admin')
  await fillProposal('关联交付资产', '服务的镜头')
  await admin.field('来源工作项的关联上限', '1', dialog)
  await admin.click(`${dialog} button`, '提交授权申请')
  await admin.hasText('待接受')
  const relation = (await api('GET', sourceCatalog)).items.find(item => item.name === '关联交付资产')
  assert.ok(relation)
  assert.equal(relation.state, 'pending')
  assert.equal(relation.sourceMax, 1)
  assert.deepEqual(relation.target, { spaceId: target.id, templateId: template.id, typeId: 'asset', workflowIds: ['public-flow'] })
  assert.deepEqual((await list(shotPath)).relations, [])
  const connect = (record, options = {}) => api('POST', `${shotPath}/cross-space-links`, {
    relationId: relation.id, targetProjectId: assetProject.id, targetRecordId: record.id,
  }, { role: 'memberA', ...options })
  await connect(asset, { status: 404 })

  const targetAdmin = await page('memberA')
  await openSpace(targetAdmin, target.name)
  await targetAdmin.hasText('关联交付资产')
  await targetAdmin.click('button', '接受授权')
  await targetAdmin.click(`${dialog} button`, '确认接受')
  const active = await waitRelationState(targetAdmin, '已生效', targetCatalog, 'active')
  assert.equal(active.revision, relation.revision + 1)
  assert.deepEqual((await list(shotPath, 'viewer')).relations, [])

  const candidatesPath = `${shotPath}/cross-space-link-candidates?relationId=${relation.id}`
  const first = await api('GET', `${candidatesPath}&limit=1`, undefined, { role: 'memberA' })
  assert.equal(first.items.length, 1)
  assert.ok(first.nextCursor)
  const second = await api('GET', `${candidatesPath}&limit=1&cursor=${encodeURIComponent(first.nextCursor)}`, undefined, { role: 'memberA' })
  assert.deepEqual([first.items[0].id, second.items[0].id].sort(), [asset.id, another.id].sort())
  assert.equal(second.nextCursor, undefined)
  assert.deepEqual((await api('GET', `${candidatesPath}&search=${encodeURIComponent('内部')}`, undefined, { role: 'memberA' })).items, [])
  await connect(restricted, { status: 400 })

  await openRecord(targetAdmin, shotProject.name, shot.title)
  await targetAdmin.pick('跨空间关系', '关联交付资产', true, relationSection)
  await targetAdmin.pick('跨空间工作项', asset.title, true, relationSection)
  await targetAdmin.click(`${relationSection} button`, '添加跨空间关联')
  const linking = await waitLink(targetAdmin, asset.title, shotPath)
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

  const changeSourceType = async disabled => {
    const draft = await api('GET', sourceDraftPath)
    const updated = await api('PUT', sourceDraftPath, {
      ...draft, types: draft.types.map(kind => kind.id === 'shot' ? { ...kind, disabled } : kind),
    })
    return api('POST', `/spaces/${source.id}/configuration:publish`, { draftRevision: updated.revision })
  }
  const adoptSource = async release => {
    const endpoint = `/projects/${shotProject.id}/configuration`
    const active = await api('GET', endpoint)
    const adopted = await api('POST', `${endpoint}:adopt-space-release`, { expectedRevision: active.revision, releaseRevision: release.revision })
    assert.equal(adopted.spaceReleaseRevision, release.revision)
  }
  const reverseCandidates = `${assetPath}/cross-space-link-candidates?relationId=${relation.id}`
  const candidates = endpoint => api('GET', endpoint, undefined, { role: 'memberA' })
  await fillProposal('停用后的过时申请', '停用后的过时反向关系')
  const disabledRelease = await changeSourceType(true)
  assert.deepEqual((await candidates(reverseCandidates)).items.map(({ id }) => id), [shot.id])
  await admin.click(`${dialog} button`, '提交授权申请')
  await admin.hasText('此定义暂无已启用的工作项类型。')
  assert.equal(await admin.evaluate(scope => [...document.querySelectorAll(`${scope} button`)].some(button =>
    button.innerText.trim() === '提交授权申请' && button.disabled), dialog), true)
  assert.equal((await api('GET', sourceCatalog)).items.some(({ name }) => name === '停用后的过时申请'), false)
  await admin.buttonByName('关闭新建跨空间关联', dialog)

  await adoptSource(disabledRelease)
  assert.deepEqual((await candidates(candidatesPath)).items, [])
  assert.deepEqual((await candidates(reverseCandidates)).items, [])
  assert.equal((await list(shotPath)).items[0]?.id, linking.id)
  assert.equal((await connect(asset)).id, linking.id)
  await targetAdmin.buttonByName(`打开跨空间工作项 ${asset.title}`, relationSection)
  await targetAdmin.waitFor(name => [...document.querySelectorAll('input')].some(input => input.value === name &&
    [...(input.labels ?? [])].some(label => label.innerText.trim() === '当前项目')), assetProject.name)
  await targetAdmin.buttonByName(`解除与 ${shot.title} 的跨空间关联`)
  await targetAdmin.waitFor((scope, name) => ![...document.querySelectorAll(`${scope} button`)].some(button =>
    button.getAttribute('aria-label') === name), relationSection, `解除与 ${shot.title} 的跨空间关联`)
  assert.deepEqual((await list(shotPath)).items, [])
  await connect(another, { status: 404 })
  await targetAdmin.pick('跨空间关系', '服务的镜头', false, relationSection)
  await targetAdmin.waitFor(scope => {
    const area = document.querySelector(scope)
    const input = [...(area?.querySelectorAll('input') ?? [])].find(element =>
      [...(element.labels ?? [])].some(label => label.innerText.trim() === '跨空间工作项'))
    const add = [...(area?.querySelectorAll('button') ?? [])].find(button => button.innerText.trim() === '添加跨空间关联')
    return input && !input.disabled && input.placeholder === '选择工作项' && add?.disabled
  }, relationSection)
  await adoptSource(await changeSourceType(false))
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
  await openSpace(targetAdmin, target.name)
  await targetAdmin.click('button', '撤销授权')
  await targetAdmin.click(`${dialog} button`, '确认撤销')
  const revoked = await waitRelationState(targetAdmin, '已撤销', targetCatalog, 'revoked')
  assert.equal(revoked.revision, active.revision + 1)
  assert.deepEqual(await list(shotPath), { items: [], relations: [] })
  assert.deepEqual((await list(path(assetProject, another))).items, [])
  await connect(asset, { status: 404 })
  assert.deepEqual(await subscriber.events(shotProject.id), [])
  admin.assertHealthy()
  targetAdmin.assertHealthy()
  console.log('PASS cross-space links: scoped candidates, endpoint disable and reenable, historical unlink, bilateral revoke, OAuth subscription')

  async function fillProposal(name, reverseName) {
    await openSpace(admin, source.name)
    await admin.click('button', '新建跨空间关联')
    await admin.pick('目标空间', target.name, false, dialog)
    await admin.pick('目标定义', templateName, false, dialog)
    await pickEnabledType(admin, '来源工作项类型', '镜头', disabledShot)
    await pickEnabledType(admin, '目标工作项类型', '资产交付', disabledAsset)
    await admin.pick('目标工作流', '公开制作流程', false, dialog)
    await admin.field('正向名称', name, dialog)
    await admin.field('反向名称', reverseName, dialog)
  }

  async function waitRelationState(browser, label, catalog, state) {
    await browser.hasText(label)
    const current = (await api('GET', catalog, undefined, { role: 'memberA' })).items.find(item => item.id === relation.id)
    assert.equal(current?.state, state)
    return current
  }

  async function waitLink(browser, title, endpoint) {
    await browser.waitFor((scope, name) => [...document.querySelectorAll(`${scope} button`)].some(button =>
      button.getClientRects().length && button.getAttribute('aria-label') === name), relationSection, `解除与 ${title} 的跨空间关联`)
    const current = (await list(endpoint)).items.find(item => item.record.title === title)
    assert.ok(current)
    return current
  }
}

async function pickEnabledType(browser, label, name, excludedName) {
  const inputID = await browser.waitFor((scope, label) => {
    const input = [...(document.querySelector(scope)?.querySelectorAll('input') ?? [])].find(element => !element.disabled &&
      [...(element.labels ?? [])].some(item => item.innerText.trim().startsWith(label)))
    if (!input) return false
    input.focus()
    input.click()
    return input.id
  }, dialog, label)
  const options = await browser.waitFor((inputID, name) => {
    const input = document.getElementById(inputID)
    const list = document.getElementById(input?.getAttribute('aria-controls'))
    const options = [...(list?.querySelectorAll('[role="option"]') ?? [])]
      .filter(item => item.getClientRects().length).map(item => item.innerText.trim())
    return options.includes(name) && options
  }, inputID, name)
  assert.ok(!options.includes(excludedName))
  await browser.click('[role="option"]', name)
  await browser.evaluate(inputID => document.getElementById(inputID)?.blur(), inputID)
}

async function createLinkSubscriber(api, suffix, sourceProjectId, targetProjectId) {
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
  const tokenURL = process.env.ONES_ACCEPTANCE_OAUTH_URL ?? 'http://127.0.0.1:8081/oauth/token'
  const tokenResponse = await fetch(tokenURL, {
    method: 'POST',
    headers: { Authorization: 'Basic ' + Buffer.from(credential.clientId + ':' + credential.clientSecret).toString('base64') },
    body: new URLSearchParams({ grant_type: 'client_credentials', scope: 'events:read' }),
  })
  assert.equal(tokenResponse.status, 200)
  const token = await tokenResponse.json()
  assert.equal(token.token_type, 'Bearer')
  const events = async projectId => {
    const subscription = subscriptions.get(projectId)
    const feed = await api('GET', `/subscriptions/${subscription.id}/events?cursor=${encodeURIComponent(subscription.startCursor)}`,
      undefined, { headers: { Authorization: 'Bearer ' + token.access_token } })
    return feed.items
  }
  return { events, grantPath }
}

async function openSpace(browser, name) {
  await browser.navigate()
  await browser.click('aside button', '空间配置')
  await browser.pick('当前空间', name)
  await browser.click(spaceTabs, '跨空间关联')
}

async function openRecord(browser, project, title) {
  await browser.navigate()
  await browser.pick('当前项目', project)
  await browser.buttonByName(`打开 ${title}`)
}
