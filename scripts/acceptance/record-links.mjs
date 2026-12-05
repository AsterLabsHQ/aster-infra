import assert from 'node:assert/strict'
import { createProjectWithDefinition, startPilot } from './harness.mjs'

const pilot = await startPilot('record-links')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ actors, api, page, suffix }) {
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

  const openAnchor = async browser => {
    await browser.navigate()
    await browser.pick('当前项目', project.name)
    await browser.buttonByName('打开 ' + anchor.title)
  }
  const awaitTitles = (browser, heading, count) => browser.waitFor((heading, count) => {
    const section = [...document.querySelectorAll('section.detail-section')]
      .find(section => section.querySelector('h3')?.textContent.trim() === heading)
    if (!section || section.getAttribute('aria-busy') === 'true') return false
    const titles = [...section.querySelectorAll('.relation-pill button:first-child')].map(button => button.textContent.trim())
    return titles.length === count ? titles : false
  }, heading, count)

  const viewer = await page('viewer')
  await openAnchor(viewer)
  const outbound = 'section[aria-label="引用事项"]'
  const firstPage = await awaitTitles(viewer, '引用事项', 30)
  assert.equal(new Set(firstPage).size, 30)
  assert.deepEqual(await awaitTitles(viewer, '被引用事项', 0), [])
  await viewer.click(outbound + ' button', '加载更多关联')
  assert.deepEqual((await awaitTitles(viewer, '引用事项', 31)).sort(), names.sort())
  assert.equal(await viewer.evaluate(title => document.querySelector('[role="dialog"]').innerText.includes(title), privateItem.title), false)
  await viewer.click(outbound + ' .relation-pill button:first-child', firstPage[0])
  assert.deepEqual(await awaitTitles(viewer, '被引用事项', 1), [anchor.title])
  await viewer.close()

  const admin = await page()
  await openAnchor(admin)
  assert.deepEqual(await awaitTitles(admin, '受限关联', 1), [privateItem.title])
  await awaitTitles(admin, '引用事项', 30)
  await admin.click(outbound + ' button', '加载更多关联')
  await awaitTitles(admin, '引用事项', 31)
  await admin.buttonByName('解除与 ' + firstPage[0] + ' 的关联')
  const afterRemove = await awaitTitles(admin, '引用事项', 30)
  assert.equal(afterRemove.includes(firstPage[0]), false)
  assert.equal((await api('GET', anchorLinks + '?relationId=references&direction=outbound&limit=100')).items.length, 30)
  await admin.pick('选择关联记录', firstPage[0], false, outbound)
  await admin.click(outbound + ' button', '添加')
  assert.equal((await awaitTitles(admin, '引用事项', 30)).includes(firstPage[0]), true)
  await admin.click(outbound + ' button', '加载更多关联')
  assert.deepEqual((await awaitTitles(admin, '引用事项', 31)).sort(), names.sort())
  console.log('record-links: paged outbound links, navigated to inbound links, filtered a restricted record, and refreshed after both mutations')
}
