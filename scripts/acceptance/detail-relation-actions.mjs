import assert from 'node:assert/strict'
import { createProjectWithDefinition, startPilot } from './harness.mjs'

const pilot = await startPilot('detail-relation-actions')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ actors, api, page, suffix }) {
  const space = await api('POST', '/spaces', { name: '关联操作空间 ' + suffix })
  const rootType = { id: 'issue', key: 'issue', name: '需求', fieldBindings: [], roleIds: [], workflowIds: [], detailFormId: 'issue-detail' }
  const peerType = { id: 'defect', key: 'defect', name: '缺陷', fieldBindings: [{ fieldId: 'bucket' }],
    roleIds: [], workflowIds: [], visibility: 'participants' }
  const columns = [{ kind: 'title' }, { kind: 'status' }]
  const sourceId = 'primary'
  const views = [
    { id: 'outbound-view', name: '需求关联的缺陷', columns, sources: [{ id: sourceId, name: '产生缺陷',
      relationId: 'origin', direction: 'outbound', filter: { fieldId: 'bucket', operator: 'eq', value: '纳入' } }] },
    { id: 'inbound-view', name: '引用需求的缺陷', columns, sources: [{ id: sourceId, name: '引用缺陷', relationId: 'reference', direction: 'inbound' }] },
  ]
  const project = await createProjectWithDefinition(api, { name: '关联操作项目 ' + suffix, spaceId: space.id }, {
    types: [rootType, peerType],
    fields: [{ id: 'bucket', key: 'bucket', name: '纳入标记', kind: 'text' }],
    relations: [
      { id: 'origin', name: '产生缺陷', reverseName: '需求来源', sourceTypeId: rootType.id, targetTypeId: peerType.id, sourceMax: 2 },
      { id: 'reference', name: '引用需求', reverseName: '引用缺陷', sourceTypeId: peerType.id, targetTypeId: rootType.id },
    ],
    forms: [{ id: 'issue-detail', key: 'issue-detail', name: '需求详情', typeId: rootType.id, context: 'detail', fields: [],
      detailLayout: { tabs: [{ id: 'related', name: '需求关联', groups: [], relatedViews: views }] } }],
  })
  const path = '/projects/' + project.id
  const records = path + '/records'
  await api('PUT', path + '/members/' + actors.memberA, { role: 'editor' })
  await api('PUT', path + '/members/' + actors.viewer, { role: 'viewer' })
  const anchor = await api('POST', records, { typeId: rootType.id, title: '关联动作需求' })
  const existing = await api('POST', records, { typeId: peerType.id, title: '查找这个已有缺陷', assigneeIds: [actors.memberA],
    values: { bucket: '纳入' } })
  const excluded = await api('POST', records, { typeId: peerType.id, title: '查找这个不符合筛选的缺陷', assigneeIds: [actors.memberA],
    values: { bucket: '排除' } })
  await api('POST', records, { typeId: peerType.id, title: '查找这个受限缺陷', values: { bucket: '纳入' } })
  const editor = await page('memberA')
  const viewer = await page('viewer')
  const openAnchor = async (browser) => {
    await browser.navigate()
    await browser.pick('当前项目', project.name)
    await browser.buttonByName('打开 ' + anchor.title)
    await browser.hasText('需求关联的缺陷')
  }
  await openAnchor(viewer)
  assert.equal(await viewer.evaluate(() => [...document.querySelectorAll('section.detail-section button')].some(button =>
    ['关联已有工作项', '新建并关联'].includes(button.innerText.trim()))), false, 'A viewer sees no mutation entry')

  await openAnchor(editor)
  const modal = '.mantine-Modal-content[role="dialog"]'
  const anchorLinks = records + '/' + anchor.id + '/links'
  const widget = (name) => `section[aria-label="${name}"]`
  const waitForRow = (name, title) => editor.waitFor((selector, title) => !![...document.querySelectorAll(selector + ' tbody button')]
    .find(button => button.innerText.trim() === title), widget(name), title)
  await editor.click(widget(views[0].name) + ' button', '关联已有工作项')
  await editor.field('搜索工作项', '查找这个', modal)
  const candidates = await api('GET', records + '/' + anchor.id + '/link-candidates?' + new URLSearchParams({ viewId: views[0].id, sourceId, search: '查找这个' }),
    undefined, { role: 'memberA' })
  assert.deepEqual(candidates.items.map(({ id }) => id), [existing.id], 'Only the visible candidate satisfying the saved filter is selectable')
  const scope = { viewId: views[0].id, sourceId, expectedConfigRevision: candidates.configRevision,
    expectedFormId: candidates.formId, expectedAnchorRevision: candidates.anchorRevision }
  const rejectedLink = await api('POST', anchorLinks, {
    ...scope, recordId: excluded.id,
  }, { role: 'memberA', status: 409 })
  assert.equal(rejectedLink.code, 'record_link_view_filter_mismatch')
  const staleLink = await api('POST', anchorLinks, {
    ...scope, recordId: existing.id, expectedConfigRevision: candidates.configRevision + 1,
  }, { role: 'memberA', status: 409 })
  assert.equal(staleLink.code, 'stale_config_revision')
  const changedForm = await api('POST', anchorLinks, {
    ...scope, recordId: existing.id, expectedFormId: 'other-form',
  }, { role: 'memberA', status: 409 })
  assert.equal(changedForm.code, 'stale_record_link_view')
  await editor.pick('选择工作项', existing.title, false, modal)
  await editor.click(modal + ' button', '确认关联')
  await waitForRow(views[0].name, existing.title)

  const createInView = async (view, title, bucket) => {
    await editor.click(widget(view.name) + ' button', '新建并关联')
    await editor.hasText('创建时关联 · ' + anchor.title)
    await editor.field('名称', title, modal)
    if (bucket !== undefined) await editor.field('纳入标记', bucket, modal)
    await editor.click(modal + ' button', '创建')
  }
  const mismatchedTitle = '不符合筛选应整体回滚'
  await createInView(views[0], mismatchedTitle, '排除')
  await editor.hasText('工作项不符合此关联视图的筛选条件')
  const mismatched = await api('POST', records + ':query', { typeIds: [peerType.id], search: mismatchedTitle, fieldIds: [] })
  assert.deepEqual(mismatched.items, [])
  await editor.click(modal + ' button', '取消')

  const createdTitle = '从正向关联视图创建的缺陷'
  await createInView(views[0], createdTitle, '纳入')
  await waitForRow(views[0].name, createdTitle)
  const inboundTitle = '从反向关联视图创建的缺陷'
  await createInView(views[1], inboundTitle)
  await waitForRow(views[1].name, inboundTitle)
  const readView = (view) => api('GET', anchorLinks + '?' + new URLSearchParams({ viewId: view.id, sourceId }), undefined, { role: 'memberA' })
  const outbound = (await readView(views[0])).items
  assert.deepEqual(new Set(outbound.map(({ record }) => record.title)), new Set([existing.title, createdTitle]))
  assert.ok(outbound.every(({ sourceId }) => sourceId === anchor.id))
  const inbound = (await readView(views[1])).items
  assert.deepEqual(inbound.map(({ record, targetId }) => [record.title, targetId]), [[inboundTitle, anchor.id]])

  const rejectedTitle = '超过关联上限应整体回滚'
  await createInView(views[0], rejectedTitle, '纳入')
  await editor.hasText('此关系的关联数量已达到上限')
  const rejected = await api('POST', records + ':query', { typeIds: [peerType.id], search: rejectedTitle, fieldIds: [] })
  assert.deepEqual(rejected.items, [], 'An admin cannot find an orphan after the association failed')
  assert.equal((await readView(views[0])).items.length, 2)
  await editor.click(modal + ' button', '取消')
  await editor.buttonByName('关闭工作项详情')

  const batchAnchor = await api('POST', records, { typeId: rootType.id, title: '批量关联动作需求' })
  const secondTarget = await api('POST', records, { typeId: peerType.id, title: '另一批量缺陷', assigneeIds: [actors.memberA], values: { bucket: '纳入' } })
  const batchRecord = records + '/' + batchAnchor.id
  const batchCandidates = await api('GET', batchRecord + '/link-candidates?' + new URLSearchParams({ viewId: views[0].id, sourceId }), undefined, { role: 'memberA' })
  const localGuard = { expectedConfigRevision: batchCandidates.configRevision,
    expectedFormId: batchCandidates.formId, expectedAnchorRevision: batchCandidates.anchorRevision }
  const batchPath = batchRecord + '/related-views/' + views[0].id + '/sources/' + sourceId + ':attach'
  const target = ({ id }) => ({ projectId: project.id, recordId: id })
  const invalidBatch = await api('POST', batchPath, { items: [target(existing), target(excluded)], localGuard }, { role: 'memberA', status: 409 })
  assert.equal(invalidBatch.code, 'record_link_view_filter_mismatch')
  assert.deepEqual((await api('GET', batchRecord + '/links', undefined, { role: 'memberA' })).items, [])

  await editor.navigate()
  await editor.pick('当前项目', project.name)
  await editor.buttonByName('打开 ' + batchAnchor.title)
  await editor.click(widget(views[0].name) + ' button', '关联已有工作项')
  await editor.field('搜索工作项', '查找这个已有', modal)
  await editor.pick('选择工作项', existing.title, false, modal)
  await editor.field('搜索工作项', secondTarget.title, modal)
  await editor.pick('选择工作项', secondTarget.title, false, modal)
  await editor.hasText('已选 2 项')
  await editor.click(modal + ' button', '确认关联')
  await waitForRow(views[0].name, existing.title)
  await waitForRow(views[0].name, secondTarget.title)
  const replay = await api('POST', batchPath, { items: [target(existing), target(secondTarget)], localGuard }, { role: 'memberA' })
  assert.deepEqual(replay.items.map(({ recordId }) => recordId), [existing.id, secondTarget.id])
  assert.equal((await api('GET', batchRecord + '/links', undefined, { role: 'memberA' })).items.length, 2)

  const adjustAnchor = await api('POST', records, { typeId: rootType.id, title: '需要调整字段的关联需求' })
  const adjustRecord = records + '/' + adjustAnchor.id
  await editor.navigate()
  await editor.pick('当前项目', project.name)
  await editor.buttonByName('打开 ' + adjustAnchor.title)
  await editor.click(widget(views[0].name) + ' button', '关联已有工作项')
  await editor.click(modal + ' button', '按 ID 添加')
  await editor.field('工作项 ID', excluded.id, modal)
  await editor.click(modal + ' button', '加入已选')
  await editor.click(modal + ' button', '预览关联变更')
  await editor.waitFor((selector, title) => {
    const preview = document.querySelector(selector + ' [aria-label="字段变更预览"]')?.innerText
    return preview?.includes(title) && preview.includes('纳入标记') && preview.includes('排除') && preview.includes('纳入')
  }, modal, excluded.title)
  assert.equal((await api('GET', records + '/' + excluded.id, undefined, { role: 'memberA' })).values.bucket, '排除')
  assert.deepEqual((await api('GET', adjustRecord + '/links', undefined, { role: 'memberA' })).items, [])
  await editor.click(modal + ' button', '确认变更并关联')
  await waitForRow(views[0].name, excluded.title)
  assert.equal((await api('GET', records + '/' + excluded.id, undefined, { role: 'memberA' })).values.bucket, '纳入')
  await editor.assertHealthy()
  await viewer.assertHealthy()
  console.log('detail-relation-actions: guarded creation, atomic batch attach, and explicit field adjustment preview/confirmation')
}
