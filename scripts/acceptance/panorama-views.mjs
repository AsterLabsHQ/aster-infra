import assert from 'node:assert/strict'
import { createProjectWithDefinition, startPilot } from './harness.mjs'

await run(await startPilot('panorama-views'))

async function run({ suffix, actors, api }) {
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

  const title = '紧急跨团队进度 ' + suffix
  const mapping = (item, fieldId) => ({ projectId: item.project.id, typeId: item.typeId, fieldId })
  const sources = [first, second]
  await api('POST', catalog, {
    name: title, spaceId: home.id, visibility: 'shared', sort: 'title_asc',
    sources: sources.map(({ project, typeId, fieldId }) => ({
      projectId: project.id, typeId, filter: { fieldId, operator: 'eq', value: '紧急' },
    })),
    columns: [
      { id: 'priority', name: '处理级别', mappings: sources.map(item => mapping(item, item.fieldId)) },
      { id: 'restricted', name: '团队备注', mappings: [mapping(first, 'restricted-note')] },
      { id: 'estimate', name: '估算', mappings: sources.map(item => mapping(item, item.estimateField.id)) },
      { id: 'phase', name: '处理阶段', mappings: sources.map(item => mapping(item, item.phaseField.id)) },
      { id: 'request-estimate', name: '单来源估算', mappings: [mapping(first, first.estimateField.id)] },
      { id: 'issue-estimate', name: '测试估算', mappings: [mapping(second, second.estimateField.id)] },
    ],
  })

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
    [mapped]: 'text', [estimate]: 'number', [phase]: 'select', [firstEstimate]: 'number', [secondEstimate]: 'number',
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

  const backlog = { ...groupBy, filter: { all: [{ fieldId: phase, operator: 'eq', value: 'Backlog' }] } }
  const temporary = await api('POST', queryPath, backlog, { role: 'memberB' })
  assert.deepEqual(temporary.items.map(({ record, groupValue }) => [record.id, groupValue]),
    [[issue.id, 'Backlog'], [request.id, 'Backlog']])
  assert.equal((await api('GET', viewPath)).defaultOperations, undefined)
  await api('PUT', viewPath, { revision: definitions.revision, defaultOperations: backlog })
  const defaults = await api('GET', viewPath)
  assert.match(defaults.revision, /^[a-f0-9]{64}$/)
  assert.notEqual(defaults.revision, definitions.revision)
  assert.deepEqual(defaults.defaultOperations, backlog)
  const catalogItem = (await api('GET', catalog, undefined, { role: 'memberB' })).items.find(({ id }) => id === created.id)
  assert.equal(catalogItem.defaultOperations, undefined)
  const forMember = await api('GET', viewPath, undefined, { role: 'memberB' })
  assert.equal(forMember.defaultOperations, undefined)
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

  await api('PUT', viewPath, { revision: forMember.revision, defaultOperations: {} }, { role: 'memberB', status: 403 })
  const preserved = await api('PUT', viewPath, { revision: defaults.revision, name: title + ' 新版' })
  assert.deepEqual((await api('GET', viewPath)).defaultOperations, defaults.defaultOperations)
  const removedColumn = await api('PUT', viewPath, {
    revision: preserved.revision, defaultOperations: defaults.defaultOperations,
    columns: preserved.columns.filter(({ id }) => id !== phase).map(({ id }) => ({ id })),
  }, { status: 400 })
  assert.equal(removedColumn.code, 'invalid_panorama_view_defaults')
  assert.equal((await api('GET', viewPath)).revision, preserved.revision)
  await api('PUT', viewPath, {
    revision: preserved.revision, defaultOperations: {
      filter: { fieldId: secondEstimate, operator: 'gte', value: 10 }, ...sort,
    },
  })
  assert.deepEqual((await api('POST', queryPath, {}, { role: 'memberB' })).items.map(({ record }) => record.id), [review.id, issue.id])
  const unavailable = await api('GET', viewPath, undefined, { role: 'memberA' })
  assert.equal(unavailable.defaultOperations, undefined)
  assert.equal(unavailable.defaultOperationsUnavailable, undefined)
  assert.equal(unavailable.columns.some(column => column.id === secondEstimate), false)
  const fallback = await api('POST', queryPath, {}, { role: 'memberA' })
  assert.deepEqual(fallback.items.map(({ record }) => record.id), [request.id])
  assert.deepEqual((await api('POST', queryPath, { skipViewDefaults: true }, { role: 'memberA' })).items.map(({ record }) => record.id), [request.id])

  await api('DELETE', second.path + '/members/' + actors.memberB, undefined, { status: 204 })
  await api('POST', queryPath, { limit: 1, cursor: firstPage.nextCursor }, { role: 'memberB', status: 409 })
  await api('POST', queryPath, { ...groupBy, limit: 1, cursor: groupPage.nextCursor }, { role: 'memberB', status: 409 })
  assert.deepEqual((await api('POST', queryPath, {}, { role: 'memberB' })).items.map(({ record }) => record.id), [request.id])
  const afterRevocation = await api('GET', viewPath, undefined, { role: 'memberB' })
  assert.equal(afterRevocation.defaultOperations, undefined)
  assert.equal(afterRevocation.defaultOperationsUnavailable, undefined)
  assert.equal(afterRevocation.columns.some(column => column.id === secondEstimate), false)
  const partial = await api('POST', queryPath, { skipViewDefaults: true }, { role: 'memberB' })
  assert.deepEqual(partial.items.map(({ record }) => record.id), [request.id])
  const current = await api('GET', viewPath)
  await api('PUT', viewPath, { revision: current.revision, defaultOperations: {} })
  assert.equal((await api('GET', viewPath)).defaultOperations, undefined)
  assert.deepEqual((await api('POST', queryPath, {}, { role: 'memberB' })).items.map(({ record }) => record.id), [request.id])

  const personal = await api('POST', catalog, {
    name: '个人跟踪', spaceId: home.id, visibility: 'private', sources: [{ projectId: first.project.id, typeId: first.typeId }],
  }, { role: 'memberA' })
  await api('GET', catalog + '/' + personal.id, undefined, { role: 'memberB', status: 404 })
  await api('DELETE', catalog + '/' + personal.id + '?revision=' + personal.revision, undefined, { role: 'memberA', status: 204 })
  console.log('panorama views: verified mapped operations, saved defaults, per-reader authorization, explicit bypass and cursor invalidation')
}
