import assert from 'node:assert/strict'
import { createProjectWithDefinition, startPilot } from './harness.mjs'

const pilot = await startPilot('panorama-views')
const resultScope = '[aria-label="全景工作项"]'
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ suffix, actors, api, page }) {
  const catalog = '/panorama-views'
  const home = await api('POST', '/spaces', { name: '全景视图所属空间 ' + suffix })
  const partner = await api('POST', '/spaces', { name: '跨团队交付空间 ' + suffix })
  for (const id of [actors.memberA, actors.memberB]) {
    await api('PUT', '/spaces/' + home.id + '/members/' + id, { role: 'member' })
  }
  const group = await api('POST', '/tenant/permission-groups', { name: '交付保密组 ' + suffix, memberIds: [actors.admin] })
  async function source(space, name, typeId, typeName, fieldId, fieldName, includeSecret) {
    const publicField = { id: fieldId, key: fieldId, name: fieldName, kind: 'text' }
    const estimateField = { id: typeId + '-estimate', key: typeId + '-estimate', name: typeName + '估算', kind: 'number' }
    const phaseField = { id: typeId + '-phase', key: typeId + '-phase', name: typeName + '阶段', kind: 'select',
      options: [{ id: typeId + '-backlog', label: 'Backlog' }, { id: typeId + '-review', label: 'Review' }] }
    const secretField = { id: 'restricted-note', key: 'restricted-note', name: '内部备注', kind: 'text' }
    const fields = [publicField, estimateField, phaseField]
    const project = await createProjectWithDefinition(api, { name: name + ' ' + suffix, spaceId: space.id }, {
      fields: includeSecret ? [...fields, secretField] : fields,
      types: [{
        id: typeId, key: typeId, name: typeName, roleIds: [], workflowIds: [],
        fieldBindings: [...fields.map(({ id }) => ({ fieldId: id })),
          ...(includeSecret ? [{ fieldId: secretField.id, readGroupIds: [group.id] }] : [])],
      }],
    })
    return { project, path: '/projects/' + project.id, typeId, typeName, fieldId, fieldName, estimateField, phaseField }
  }
  const first = await source(home, '需求推进', 'request', '需求', 'priority', '需求级别', true)
  const second = await source(partner, '测试修复', 'issue', '缺陷', 'severity', '缺陷级别', false)
  await api('PUT', first.path + '/members/' + actors.memberA, { role: 'viewer' })
  for (const item of [first, second]) {
    await api('PUT', item.path + '/members/' + actors.memberB, { role: 'viewer' })
  }
  await api('PUT', second.path + '/members/' + actors.viewer, { role: 'viewer' })
  const create = (source, title, value, additional = {}) => api('POST', source.path + '/records', {
    typeId: source.typeId, title, values: { [source.fieldId]: value, ...additional },
  })
  await create(first, '00 普通需求', '普通')
  await create(second, '00 普通缺陷', '普通')
  const request = await create(first, '01 紧急发版需求', '紧急', {
    [first.estimateField.id]: 2, [first.phaseField.id]: 'request-backlog', 'restricted-note': '只有交付组可见的细节',
  })
  const issue = await create(second, '02 紧急修复缺陷', '紧急', {
    [second.estimateField.id]: 10, [second.phaseField.id]: 'issue-backlog',
  })
  const schema = await api('GET', first.path + '/record-schema')
  assert.deepEqual(new Set(schema.types[0].publicFilterFieldIds), new Set([first.fieldId, first.estimateField.id, first.phaseField.id]))

  const admin = await page('admin')
  await admin.navigate()
  await admin.click('aside button', '全景视图')
  await admin.click('button', '新建全景视图')
  const title = '紧急跨团队进度 ' + suffix
  const dialog = '[role="dialog"]'
  await admin.field('视图名称', title, dialog)
  await admin.pick('所属空间', home.name, false, dialog)
  await admin.pick('可见范围', '空间共享', false, dialog)
  await admin.pick('排序', '名称升序', false, dialog)
  for (const [index, item] of [first, second].entries()) {
    if (index || !(await admin.evaluate(() => !!document.querySelector('[aria-label="数据源 1"]')))) {
      await admin.click(dialog + ' button', '添加数据源')
    }
    const scope = '[aria-label="数据源 ' + (index + 1) + '"]'
    await admin.pick('来源项目', item.project.name, false, scope)
    await admin.pick('工作项类型', item.typeName, false, scope)
    await admin.click(scope + ' button', '添加筛选条件')
    await admin.pick('筛选字段', item.fieldName, false, scope)
    await admin.pick('运算符', '等于', false, scope)
    await admin.field('比较值', '紧急', scope)
  }
  await admin.click(dialog + ' button', '添加展示列')
  await admin.field('列名称', '处理级别', '[aria-label="展示列 1"]')
  await admin.pick('数据源 1 的字段', first.fieldName, false, '[aria-label="展示列 1"]')
  await admin.pick('数据源 2 的字段', second.fieldName, false, '[aria-label="展示列 1"]')
  await admin.click(dialog + ' button', '添加展示列')
  await admin.field('列名称', '团队备注', '[aria-label="展示列 2"]')
  await admin.pick('数据源 1 的字段', '内部备注', false, '[aria-label="展示列 2"]')
  await admin.click(dialog + ' button', '添加展示列')
  await admin.field('列名称', '估算', '[aria-label="展示列 3"]')
  await admin.pick('数据源 1 的字段', first.estimateField.name, false, '[aria-label="展示列 3"]')
  await admin.pick('数据源 2 的字段', second.estimateField.name, false, '[aria-label="展示列 3"]')
  await admin.click(dialog + ' button', '添加展示列')
  await admin.field('列名称', '处理阶段', '[aria-label="展示列 4"]')
  await admin.pick('数据源 1 的字段', first.phaseField.name, false, '[aria-label="展示列 4"]')
  await admin.pick('数据源 2 的字段', second.phaseField.name, false, '[aria-label="展示列 4"]')
  await admin.click(dialog + ' button', '添加展示列')
  await admin.field('列名称', '单来源估算', '[aria-label="展示列 5"]')
  await admin.pick('数据源 1 的字段', first.estimateField.name, false, '[aria-label="展示列 5"]')
  await admin.click(dialog + ' button', '添加展示列')
  await admin.field('列名称', '测试估算', '[aria-label="展示列 6"]')
  await admin.pick('数据源 2 的字段', second.estimateField.name, false, '[aria-label="展示列 6"]')
  await admin.click(dialog + ' button', '保存视图')
  await admin.waitFor(scope => !!document.querySelector(scope)?.innerText.includes('02 紧急修复缺陷'), resultScope)

  const created = (await api('GET', catalog)).items.find(({ name }) => name === title)
  assert.ok(created)
  const viewPath = catalog + '/' + created.id
  const definitions = await api('GET', viewPath)
  assert.equal(definitions.visibility, 'shared')
  assert.deepEqual(definitions.sources.map(({ projectId, typeId }) => [projectId, typeId]),
    [first, second].map(({ project, typeId }) => [project.id, typeId]))
  const mapped = definitions.columns.find(({ name }) => name === '处理级别').id
  const secret = definitions.columns.find(({ name }) => name === '团队备注').id
  const estimate = definitions.columns.find(({ name }) => name === '估算').id
  const phase = definitions.columns.find(({ name }) => name === '处理阶段').id
  const firstEstimate = definitions.columns.find(({ name }) => name === '单来源估算').id
  const secondEstimate = definitions.columns.find(({ name }) => name === '测试估算').id
  const queryPath = viewPath + '/records:query'
  const all = await api('POST', queryPath, {})
  assert.deepEqual(all.items.map(({ record }) => record.id), [request.id, issue.id])
  assert.deepEqual(all.items.map(({ record }) => record.values[mapped]), ['紧急', '紧急'])
  assert.equal(all.items[0].record.values[secret], '只有交付组可见的细节')

  const reader = await api('GET', viewPath, undefined, { role: 'memberB' })
  assert.equal(reader.canEdit, false)
  assert.equal(reader.sources, undefined)
  assert.ok(reader.columns.every((column) => !Object.hasOwn(column, 'mappings')))
  const operations = Object.fromEntries(reader.columns.map(({ id, operationsKind }) => [id, operationsKind]))
  assert.deepEqual(operations, {
    [mapped]: 'text', [secret]: undefined, [estimate]: 'number', [phase]: 'select', [firstEstimate]: 'number', [secondEstimate]: 'number',
  })
  assert.equal(definitions.columns.find(({ id }) => id === secret).operationsKind, undefined)
  const firstPage = await api('POST', queryPath, { limit: 1 }, { role: 'memberB' })
  assert.equal(firstPage.items[0].record.id, request.id)
  assert.equal(firstPage.items[0].record.values[secret], undefined)
  assert.ok(firstPage.nextCursor)
  const next = await api('POST', queryPath, { limit: 1, cursor: firstPage.nextCursor }, { role: 'memberB' })
  assert.equal(next.items[0].record.id, issue.id)
  assert.equal(next.nextCursor, undefined)
  assert.deepEqual((await api('POST', queryPath, {}, { role: 'memberA' })).items.map(({ record }) => record.id), [request.id])
  await api('GET', viewPath, undefined, { role: 'viewer', status: 404 })
  await api('POST', queryPath, {}, { role: 'viewer', status: 404 })

  const review = await create(second, '03 紧急复核缺陷', '紧急', {
    [second.estimateField.id]: 20, [second.phaseField.id]: 'issue-review',
  })
  const unclassified = await create(second, '04 紧急未归类缺陷', '紧急', { [second.estimateField.id]: 8 })
  const sort = { sortColumnId: estimate, sortDirection: 'desc' }
  const groupBy = { ...sort, groupColumnId: phase }
  const groupPage = await api('POST', queryPath, { ...groupBy, limit: 1 }, { role: 'memberB' })
  assert.equal(groupPage.items[0].record.id, issue.id)
  assert.equal(groupPage.items[0].groupValue, 'Backlog')
  assert.ok(groupPage.nextCursor)
  const grouped = await api('POST', queryPath, { ...groupBy, limit: 3, cursor: groupPage.nextCursor }, { role: 'memberB' })
  assert.deepEqual(grouped.items.map(({ record, groupValue }) => [record.id, groupValue ?? null]),
    [[request.id, 'Backlog'], [review.id, 'Review'], [unclassified.id, null]])
  assert.equal(grouped.nextCursor, undefined)
  await api('POST', queryPath, { ...groupBy, sortDirection: 'asc', cursor: groupPage.nextCursor }, { role: 'memberB', status: 400 })
  const filter = { all: [{ fieldId: phase, operator: 'eq', value: 'Backlog' }, { any: [
    { fieldId: estimate, operator: 'gt', value: 1 }, { fieldId: estimate, operator: 'is_empty' },
  ] }] }
  const filtered = await api('POST', queryPath, { ...sort, filter }, { role: 'memberB' })
  assert.deepEqual(filtered.items.map(({ record }) => record.id), [issue.id, request.id])
  const literal = await api('POST', queryPath, { filter: { fieldId: mapped, operator: 'contains', value: '急' } }, { role: 'memberB' })
  assert.deepEqual(literal.items.map(({ record }) => record.id), [request.id, issue.id, review.id, unclassified.id])
  const noPhase = await api('POST', queryPath, { filter: { fieldId: phase, operator: 'is_empty' } }, { role: 'memberB' })
  assert.deepEqual(noPhase.items.map(({ record }) => record.id), [unclassified.id])
  const missingMapping = await api('POST', queryPath, { filter: { fieldId: firstEstimate, operator: 'is_empty' } }, { role: 'memberB' })
  assert.deepEqual(missingMapping.items.map(({ record }) => record.id), [issue.id, review.id, unclassified.id])
  await api('POST', queryPath, { sortColumnId: secret }, { role: 'memberB', status: 400 })
  await api('POST', queryPath, { groupColumnId: secret }, { status: 400 })
  await api('POST', queryPath, { filter: { fieldId: secret, operator: 'is_set' } }, { role: 'memberB', status: 400 })

  const viewer = await page('memberB')
  await viewer.navigate()
  await viewer.click('aside button', '全景视图')
  await viewer.pick('当前全景视图', title)
  await viewer.waitFor(scope => !!document.querySelector(scope)?.innerText.includes('02 紧急修复缺陷'), resultScope)
  await chooseBacklogOperations(viewer, dialog)
  await viewer.click(dialog + ' button', '应用')
  await expectPanorama(viewer, [issue.title, request.title], ['Backlog'])
  await viewer.click(resultScope + ' button', issue.title)
  await viewer.waitFor(name => [...document.querySelectorAll('input')].some(input => input.value === name &&
    [...(input.labels ?? [])].some(label => label.innerText.trim() === '当前项目')), second.project.name)
  await viewer.hasText(issue.title)
  assert.equal((await api('GET', viewPath)).defaultOperations, undefined)

  await chooseBacklogOperations(admin, dialog)
  await admin.click(dialog + ' button', '保存为视图默认')
  await expectPanorama(admin, [issue.title, request.title], ['Backlog'])
  const defaults = await api('GET', viewPath)
  assert.equal(defaults.revision, definitions.revision + 1)
  assert.deepEqual(defaults.defaultOperations, {
    ...groupBy, filter: { all: [{ fieldId: phase, operator: 'eq', value: 'Backlog' }] },
  })
  const catalogItem = (await api('GET', catalog, undefined, { role: 'memberB' })).items.find(({ id }) => id === created.id)
  assert.equal(catalogItem.defaultOperations, undefined)
  const inherited = await page('memberB')
  await inherited.navigate()
  await inherited.click('aside button', '全景视图')
  await inherited.pick('当前全景视图', title)
  await expectPanorama(inherited, [issue.title, request.title], ['Backlog'])
  await inherited.click(resultScope + ' button', '筛选、排序与分组')
  assert.equal(await inherited.evaluate((scope) => [...document.querySelectorAll(scope + ' button')]
    .some((button) => button.innerText.trim() === '保存为视图默认'), dialog), false)
  await inherited.click(dialog + ' button', '清空本次设置')
  await inherited.click(dialog + ' button', '应用')
  await expectPanorama(inherited, [request.title, issue.title, review.title, unclassified.title], [])
  await inherited.click(resultScope + ' button', '筛选、排序与分组')
  await inherited.click(dialog + ' button', '恢复默认')
  await inherited.click(dialog + ' button', '应用')
  await expectPanorama(inherited, [issue.title, request.title], ['Backlog'])
  const forMember = await api('GET', viewPath, undefined, { role: 'memberB' })
  assert.deepEqual(forMember.defaultOperations, defaults.defaultOperations)
  assert.equal(forMember.sources, undefined)
  const subset = await api('POST', queryPath, {}, { role: 'memberA' })
  assert.deepEqual(subset.items.map(({ record, groupValue }) => [record.id, groupValue]), [[request.id, 'Backlog']])
  const inheritedFirst = await api('POST', queryPath, { limit: 1 }, { role: 'memberB' })
  assert.deepEqual(inheritedFirst.items.map(({ record }) => record.id), [issue.id])
  const inheritedNext = await api('POST', queryPath, { limit: 1, cursor: inheritedFirst.nextCursor }, { role: 'memberB' })
  assert.deepEqual(inheritedNext.items.map(({ record }) => record.id), [request.id])
  const cursorStale = await api('POST', queryPath, { limit: 1, cursor: firstPage.nextCursor }, { role: 'memberB', status: 409 })
  assert.equal(cursorStale.code, 'stale_query_cursor')
  const overridden = await api('POST', queryPath, { filter: { fieldId: phase, operator: 'is_empty' } }, { role: 'memberB' })
  assert.deepEqual(overridden.items.map(({ record }) => record.id), [unclassified.id])
  const skipped = await api('POST', queryPath, { skipViewDefaults: true }, { role: 'memberB' })
  assert.deepEqual(skipped.items.map(({ record }) => record.id), [request.id, issue.id, review.id, unclassified.id])

  const currentInput = toWriteInput(defaults)
  await api('PUT', viewPath, { ...currentInput, defaultOperations: {} }, { role: 'memberB', status: 403 })
  const preserved = await api('PUT', viewPath, { ...currentInput, name: title + ' 新版' })
  assert.deepEqual((await api('GET', viewPath)).defaultOperations, defaults.defaultOperations)
  const preservedInput = toWriteInput(preserved)
  const removedColumn = await api('PUT', viewPath, {
    ...preservedInput, columns: preservedInput.columns.filter(({ id }) => id !== phase),
  }, { status: 400 })
  assert.equal(removedColumn.code, 'invalid_panorama_view_defaults')
  assert.equal((await api('GET', viewPath)).revision, preserved.revision)
  const soleDefaults = await api('PUT', viewPath, {
    ...preservedInput, defaultOperations: {
      filter: { fieldId: secondEstimate, operator: 'gte', value: 10 }, ...sort,
    },
  })
  assert.deepEqual((await api('POST', queryPath, {}, { role: 'memberB' })).items.map(({ record }) => record.id), [review.id, issue.id])
  const unavailable = await api('GET', viewPath, undefined, { role: 'memberA' })
  assert.equal(unavailable.defaultOperationsUnavailable, true)
  assert.equal(unavailable.defaultOperations, undefined)
  const unavailableError = await api('POST', queryPath, {}, { role: 'memberA', status: 409 })
  assert.equal(unavailableError.code, 'panorama_view_defaults_unavailable')
  assert.deepEqual((await api('POST', queryPath, { skipViewDefaults: true }, { role: 'memberA' })).items.map(({ record }) => record.id), [request.id])

  await api('DELETE', second.path + '/members/' + actors.memberB, undefined, { status: 204 })
  await api('POST', queryPath, { limit: 1, cursor: firstPage.nextCursor }, { role: 'memberB', status: 409 })
  await api('POST', queryPath, { ...groupBy, limit: 1, cursor: groupPage.nextCursor }, { role: 'memberB', status: 409 })
  await api('POST', queryPath, {}, { role: 'memberB', status: 409 })
  await inherited.navigate()
  await inherited.click('aside button', '全景视图')
  await inherited.pick('当前全景视图', soleDefaults.name)
  await inherited.click(resultScope + ' button', '仅查看可访问工作项')
  await expectPanorama(inherited, [request.title], [])
  await api('PUT', viewPath, { ...toWriteInput(soleDefaults), defaultOperations: {} })
  assert.equal((await api('GET', viewPath)).defaultOperations, undefined)
  assert.deepEqual((await api('POST', queryPath, {}, { role: 'memberB' })).items.map(({ record }) => record.id), [request.id])

  const personal = await api('POST', catalog, {
    name: '个人跟踪', spaceId: home.id, visibility: 'private', sources: [{ projectId: first.project.id, typeId: first.typeId }],
  }, { role: 'memberA' })
  await api('GET', catalog + '/' + personal.id, undefined, { role: 'memberB', status: 404 })
  await api('DELETE', catalog + '/' + personal.id + '?revision=' + personal.revision, undefined, { role: 'memberA', status: 204 })
  admin.assertHealthy()
  viewer.assertHealthy()
  inherited.assertHealthy()
  console.log('panorama views: verified mapped operations, saved defaults, per-reader authorization, explicit bypass and cursor invalidation')
}

function toWriteInput(view) {
  const { name, spaceId, visibility, sort, revision, sources, columns } = view
  return { name, spaceId, visibility, sort, revision, sources, columns: columns.map(({ id, name, mappings }) => ({ id, name, mappings })) }
}

async function chooseBacklogOperations(actor, dialog) {
  await actor.click(resultScope + ' button', '筛选、排序与分组')
  await actor.pick('排序字段', '估算', false, dialog)
  await actor.pick('排序方向', '降序', false, dialog)
  await actor.pick('分组字段', '处理阶段', false, dialog)
  await actor.click(dialog + ' button', '添加筛选条件')
  await actor.pick('筛选字段', '处理阶段', false, dialog)
  await actor.pick('运算符', '等于', false, dialog)
  await actor.field('比较值', 'Backlog', dialog)
}

async function expectPanorama(actor, titles, headings) {
  await actor.waitFor((scope, titles, headings) => {
    const table = document.querySelector(scope)
    if (!table) return false
    const shownHeadings = [...table.querySelectorAll('th[scope="rowgroup"]')].map((cell) => cell.innerText.trim())
    const shownTitles = [...table.querySelectorAll('tbody .record-name')].map((button) => button.innerText.trim())
    return JSON.stringify(shownHeadings) === JSON.stringify(headings) && JSON.stringify(shownTitles) === JSON.stringify(titles)
  }, resultScope, titles, headings)
}
