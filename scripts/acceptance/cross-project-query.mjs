import assert from 'node:assert/strict'
import { createProjectWithDefinition, startPilot } from './harness.mjs'
import { oauthClient } from './cross-helpers.mjs'

await run(await startPilot('cross-project-query'))

async function run({ suffix, actors, api, origin }) {
  const queryPath = '/records:query'
  const space = await api('POST', '/spaces', { name: '跨项目查询空间 ' + suffix })
  const issue = {
    id: 'issue', key: 'issue', name: '事项', workflowIds: [], roleIds: ['reviewer'],
    fieldBindings: [{ fieldId: 'summary' }, { fieldId: 'secret', readRoleIds: ['reviewer'] }],
  }
  const definition = {
    types: [issue, { ...issue, id: 'restricted', key: 'restricted', name: '受限事项', visibility: 'participants' }],
    fields: [
      { id: 'summary', key: 'summary', name: '说明', kind: 'text' },
      { id: 'secret', key: 'secret', name: '保密内容', kind: 'text' },
    ],
    roles: [{ id: 'reviewer', key: 'reviewer', name: '审核人' }],
  }
  const newProject = label => createProjectWithDefinition(api, { name: label + ' ' + suffix, spaceId: space.id }, definition)
  const incoming = await newProject('客户请求项目')
  const delivery = await newProject('研发交付项目')
  const unrelated = await newProject('独立协作项目')
  const memberPath = project => `/projects/${project.id}/members/${actors.memberA}`
  for (const project of [incoming, delivery]) await api('PUT', memberPath(project), { role: 'viewer' })
  const create = (project, title, summary, typeId = 'issue') => api('POST', `/projects/${project.id}/records`, {
    title, typeId, values: { summary, secret: '此私有字段不会出现在查询结果中' },
  })
  const first = await create(incoming, '客户请求-确认交付', '请求描述')
  await create(incoming, '忽略的本地事项', '过滤掉')
  const middle = await create(delivery, '研发交付-记录规格', '规格描述')
  await create(delivery, '研发交付-仅参与者', '不可见的工作项', 'restricted')
  const last = await create(incoming, '客户请求-补充范围', '范围描述')
  const body = { limit: 2, projects: [
    { projectId: incoming.id, query: { search: '客户请求-', fieldIds: ['summary'] } },
    { projectId: delivery.id, query: { search: '研发交付-', fieldIds: ['summary'] } },
  ] }
  const assertFirstPage = result => {
    assert.deepEqual(result.items.map(({ id, projectId }) => [id, projectId]), [[last.id, incoming.id], [middle.id, delivery.id]])
    assert.deepEqual(result.items.map(item => item.values), [{ summary: '范围描述' }, { summary: '规格描述' }])
    assert.ok(result.nextCursor)
  }
  const member = { role: 'memberA' }
  const memberPage = await api('POST', queryPath, body, member)
  assertFirstPage(memberPage)
  assert.deepEqual((await api('POST', queryPath, { ...body, cursor: memberPage.nextCursor }, member))
    .items.map(({ id, projectId }) => [id, projectId]), [[first.id, incoming.id]])
  await api('POST', queryPath, { ...body, projects: [...body.projects, { projectId: unrelated.id }] }, { ...member, status: 404 })

  const search = {
    projects: [incoming, delivery].map(project => ({ projectId: project.id, query: { search: '交付' } })),
  }
  const combined = await api('POST', queryPath, search, member)
  assert.deepEqual(combined.items.map(({ title, projectId }) => [title, projectId]),
    [[middle.title, delivery.id], [first.title, incoming.id]])
  const projectNames = async () => new Map((await api('GET', '/projects', undefined, member)).items.map(p => [p.id, p.name]))
  const names = await projectNames()
  assert.deepEqual(combined.items.map(row => [row.title, names.get(row.projectId)]),
    [[middle.title, delivery.name], [first.title, incoming.name]])
  const detail = '/projects/' + delivery.id + '/records/' + middle.id
  assert.equal((await api('GET', detail, undefined, member)).title, middle.title)

  const scopes = ['work_items:read']
  const application = await api('POST', '/applications', { name: '跨项目查询应用 ' + suffix, visibility: 'private', scopes })
  const credential = await api('POST', '/application-installations', { applicationId: application.id, scopes })
  const grantPath = project => `/application-installations/${credential.installation.id}/projects/${project.id}`
  for (const project of [incoming, delivery]) await api('PUT', grantPath(project), { role: 'viewer' })
  const app = await oauthClient(origin, credential, scopes[0])
  const appPage = await api('POST', queryPath, body, app)
  assertFirstPage(appPage)
  await api('POST', queryPath, { ...body, cursor: memberPage.nextCursor }, { ...app, status: 400 })
  await api('DELETE', grantPath(delivery))
  await api('POST', queryPath, { ...body, cursor: appPage.nextCursor }, { ...app, status: 404 })
  await api('DELETE', memberPath(delivery))
  await api('POST', queryPath, { ...body, cursor: memberPage.nextCursor }, { ...member, status: 404 })
  const deniedPage = await api('POST', queryPath, search, { ...member, status: 404 })
  assert.equal(deniedPage.items, undefined)
  const deniedDetail = await api('GET', detail, undefined, { ...member, status: 404 })
  assert.equal(deniedDetail.title, undefined)
  assert.equal((await projectNames()).has(delivery.id), false)
  console.log('cross-project-query: member + OAuth project scope, per-project filters, merged pagination and revocation')
}
