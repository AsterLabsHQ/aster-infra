import assert from 'node:assert/strict'
import { publishTemplate, startPilot } from './harness.mjs'
import { createFromTemplate } from './business-helpers.mjs'

await run(await startPilot('business-line-views'))

async function run({ suffix, api, actors }) {
  const space = await api('POST', '/spaces', { name: '视图空间 ' + suffix })
  const directoryPath = '/spaces/' + space.id + '/business-lines'
  const lines = [
    { id: 'delivery', name: '交付', routingKey: 'customer-delivery', position: 0, active: true },
    { id: 'verification', name: '验收', parentId: 'delivery', position: 0, active: true },
    { id: 'internal', name: '内部', position: 1, active: true },
  ]
  const directory = await api('PUT', directoryPath, { revision: 0, items: lines })
  const name = '视图模板 ' + suffix
  const template = await api('POST', '/templates', { spaceId: space.id, name, draftOnly: true })
  const draftPath = '/templates/' + template.id + '/draft'
  const blank = await api('GET', draftPath)
  const draft = await api('PUT', draftPath, {
    draftRevision: blank.draftRevision, name,
    definition: {
      ...blank.definition,
      types: [{ id: 'issue', key: 'issue', name: '事项', roleIds: [], workflowIds: [], fieldBindings: [] }],
    },
  })
  const release = await publishTemplate(api, draftPath, draft.draftRevision)
  const input = { name: '使用业务线视图 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: release.revision }
  const project = await createFromTemplate(api, input)
  const base = '/projects/' + project.id
  await api('PUT', base + '/members/' + actors.viewer, { role: 'viewer' })
  const create = (title, businessLineId) => api('POST', base + '/records', { typeId: 'issue', title, businessLineId })
  const parent = await create('客户交付记录', 'delivery')
  const historical = await create('历史子线记录', 'verification')
  const other = await create('内部工作记录', 'internal')
  const unassigned = await create('待分配工作记录', undefined)
  await api('PUT', directoryPath, {
    revision: directory.revision,
    items: lines.map(line => line.id === 'verification' ? { ...line, active: false } : line),
  })

  const all = await api('GET', base + '/records')
  assert.deepEqual(new Set(all.items.map(({ id }) => id)), new Set([parent.id, historical.id, other.id, unassigned.id]))
  const nameOfView = '交付及历史子线'
  const businessLineFilter = { routingKeys: ['customer-delivery'], includeDescendants: true, includeUnassigned: true }
  const filtered = await api('POST', base + '/records:query', { businessLineFilter })
  assert.deepEqual(new Set(filtered.items.map(({ id }) => id)), new Set([parent.id, historical.id, unassigned.id]))
  await api('POST', base + '/views', { name: nameOfView, visibility: 'shared', mode: 'list', businessLineFilter })
  const { items } = await api('GET', base + '/views')
  const saved = items.find(view => view.name === nameOfView)
  assert.ok(saved)
  assert.deepEqual(saved.businessLineFilter, { routingKeys: ['customer-delivery'], includeDescendants: true, includeUnassigned: true })
  const queried = await api('POST', base + '/records:query', { viewId: saved.id }, { role: 'viewer' })
  assert.deepEqual(new Set(queried.items.map(({ id }) => id)), new Set([parent.id, historical.id, unassigned.id]))

  const reopened = await api('GET', base + '/views/' + saved.id, undefined, { role: 'viewer' })
  assert.deepEqual(reopened.businessLineFilter, businessLineFilter)
  console.log('business line views: saved and reopened a shared view with descendants, archived assignments and unassigned records')
}
