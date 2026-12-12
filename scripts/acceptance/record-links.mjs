import assert from 'node:assert/strict'
import { createProjectWithDefinition, startPilot } from './harness.mjs'

await run(await startPilot('record-links'))

async function run({ suffix, actors, api }) {
  const space = await api('POST', '/spaces', { name: '关联查询空间 ' + suffix })
  const kind = (id, name) => ({ id, key: id, name, fieldBindings: [], roleIds: [], workflowIds: [] })
  const relation = (id, name, reverseName, targetTypeId) =>
    ({ id, name, reverseName, sourceTypeId: 'issue', targetTypeId })
  const project = await createProjectWithDefinition(api, { name: '关联查询项目 ' + suffix, spaceId: space.id }, {
    types: [kind('issue', '工作事项'), { ...kind('private', '受限事项'), visibility: 'participants' }],
    relations: [
      relation('references', '引用事项', '被引用事项', 'issue'),
      relation('private-notes', '受限关联', '受限关联来源', 'private'),
    ],
  })
  const projectPath = '/projects/' + project.id
  const records = projectPath + '/records'
  await api('PUT', projectPath + '/members/' + actors.viewer, { role: 'viewer' })

  const anchor = await api('POST', records, { typeId: 'issue', title: '分页根事项' })
  const names = []
  for (let index = 1; index <= 31; index += 1) {
    const title = '分页目标 ' + String(index).padStart(2, '0')
    const item = await api('POST', records, { typeId: 'issue', title })
    await api('POST', projectPath + '/links', { relationId: 'references', sourceId: anchor.id, targetId: item.id })
    names.push(item.title)
  }
  const privateItem = await api('POST', records, { typeId: 'private', title: '受限目标验收' })
  await api('POST', projectPath + '/links', { relationId: 'private-notes', sourceId: anchor.id, targetId: privateItem.id })
  const anchorLinks = records + '/' + anchor.id + '/links'
  assert.deepEqual((await api('GET', anchorLinks + '?relationId=private-notes', undefined, { role: 'viewer' })).items, [])

  const viewer = { role: 'viewer' }
  const path = anchorLinks + '?relationId=references&direction=outbound&limit=30'
  const first = await api('GET', path, undefined, viewer)
  assert.equal(first.items.length, 30)
  assert.equal(new Set(first.items.map(({ record }) => record.title)).size, 30)
  assert.ok(first.nextCursor)
  assert.deepEqual((await api('GET', anchorLinks + '?direction=inbound', undefined, viewer)).items, [])
  const second = await api('GET', path + '&cursor=' + encodeURIComponent(first.nextCursor), undefined, viewer)
  assert.equal(second.nextCursor, undefined)
  const titles = page => page.items.map(({ record }) => record.title)
  assert.deepEqual([...titles(first), ...titles(second)].sort(), names.sort())
  const unrestricted = await api('GET', anchorLinks + '?limit=100', undefined, viewer)
  assert.equal(JSON.stringify(unrestricted).includes(privateItem.title), false)
  const linked = first.items[0].record
  const reverse = await api('GET', records + '/' + linked.id + '/links?direction=inbound', undefined, viewer)
  assert.deepEqual(titles(reverse), [anchor.title])
  assert.deepEqual(titles(await api('GET', anchorLinks + '?relationId=private-notes')), [privateItem.title])

  const all = () => api('GET', anchorLinks + '?relationId=references&direction=outbound&limit=100')
  await api('DELETE', projectPath + '/links/references/' + anchor.id + '/' + linked.id, undefined, { status: 204 })
  const afterRemove = titles(await all())
  assert.equal(afterRemove.length, 30)
  assert.equal(afterRemove.includes(linked.title), false)
  await api('POST', projectPath + '/links', { relationId: 'references', sourceId: anchor.id, targetId: linked.id })
  assert.equal(titles(await api('GET', path)).includes(linked.title), true)
  assert.deepEqual(titles(await all()).sort(), names.sort())
  console.log('record-links: paged outbound links, navigated to inbound links, filtered a restricted record, and refreshed after both mutations')
}
