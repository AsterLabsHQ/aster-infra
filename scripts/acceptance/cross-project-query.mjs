import assert from 'node:assert/strict'
import { createProjectWithDefinition, startPilot } from './harness.mjs'

const pilot = await startPilot('cross-project-query')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ api, actors, page, suffix }) {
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

  const browser = await page('memberA')
  await browser.navigate()
  const searchPanel = '[aria-label="跨项目查询"]'
  const searchInBrowser = async () => {
    await browser.click('aside button', '跨项目查询')
    await browser.pick('查询项目', incoming.name, false, searchPanel)
    await browser.pick('查询项目', delivery.name, false, searchPanel)
    await browser.field('工作项名称', '交付', searchPanel)
    await browser.click(searchPanel + ' button', '查询')
    return browser.waitFor((scope, count) => {
      const rows = [...document.querySelectorAll(scope + ' tbody tr')]
      return rows.length === count ? rows.map(row => row.innerText) : false
    }, searchPanel, 2)
  }
  const displayed = await searchInBrowser()
  assert.ok(displayed[0].includes(middle.title) && displayed[0].includes(delivery.name))
  assert.ok(displayed[1].includes(first.title) && displayed[1].includes(incoming.name))
  await browser.buttonByName('打开 ' + middle.title, searchPanel)
  await browser.waitFor(title => document.querySelector('[role="dialog"]')?.innerText.includes(title), middle.title)
  await browser.buttonByName('关闭工作项详情')
  await searchInBrowser()

  const scopes = ['work_items:read']
  const application = await api('POST', '/applications', { name: '跨项目查询应用 ' + suffix, visibility: 'private', scopes })
  const credential = await api('POST', '/application-installations', { applicationId: application.id, scopes })
  const grantPath = project => `/application-installations/${credential.installation.id}/projects/${project.id}`
  for (const project of [incoming, delivery]) await api('PUT', grantPath(project), { role: 'viewer' })
  const tokenURL = process.env.ONES_ACCEPTANCE_OAUTH_URL ?? 'http://127.0.0.1:8081/oauth/token'
  const response = await fetch(tokenURL, {
    method: 'POST',
    headers: { Authorization: 'Basic ' + Buffer.from(credential.clientId + ':' + credential.clientSecret).toString('base64') },
    body: new URLSearchParams({ grant_type: 'client_credentials', scope: scopes[0] }),
  })
  assert.equal(response.status, 200)
  const token = await response.json()
  const app = { headers: { Authorization: 'Bearer ' + token.access_token } }
  const appPage = await api('POST', queryPath, body, app)
  assertFirstPage(appPage)
  await api('POST', queryPath, { ...body, cursor: memberPage.nextCursor }, { ...app, status: 400 })
  await api('DELETE', grantPath(delivery))
  await api('POST', queryPath, { ...body, cursor: appPage.nextCursor }, { ...app, status: 404 })
  await api('DELETE', memberPath(delivery))
  await api('POST', queryPath, { ...body, cursor: memberPage.nextCursor }, { ...member, status: 404 })
  await browser.buttonByName('打开 ' + middle.title, searchPanel)
  await browser.hasText('无法查询工作项')
  assert.equal(await browser.evaluate(scope => document.querySelectorAll(scope + ' tbody tr').length, searchPanel), 0)
  assert.equal(await browser.evaluate(() => Boolean(document.querySelector('[role="dialog"]'))), false)
  await browser.close()
  console.log('cross-project-query: member + OAuth project scope, per-project filters, merged pagination and revocation')
}
