import assert from 'node:assert/strict'
import { createProject, publishProjectDefinition, publishTemplate, startPilot } from './harness.mjs'

await run(await startPilot('formula-fields'))

async function run({ suffix, actors, api }) {
  const spaceName = `核算空间 ${suffix}`
  const templateName = `采购核算模板 ${suffix}`
  const projectName = `采购核算项目 ${suffix}`
  const groupName = `单价读取组 ${suffix}`
  const group = await api('POST', '/tenant/permission-groups', { name: groupName, memberIds: [actors.memberA] })

  const space = await api('POST', '/spaces', { name: spaceName })
  const listedSpace = (await api('GET', '/spaces')).items.find(item => item.name === spaceName)
  assert.equal(listedSpace?.id, space.id)
  for (const memberId of [actors.memberA, actors.memberB]) {
    await api('PUT', `/spaces/${space.id}/members/${memberId}`, { role: 'member' })
  }
  const template = await api('POST', '/templates', { spaceId: space.id, name: templateName, draftOnly: true })
  const listedTemplate = (await api('GET', '/templates/drafts')).items.find(item => item.name === templateName)
  assert.equal(listedTemplate?.id, template.id)
  const draftPath = '/templates/' + template.id + '/draft'
  const blank = await api('GET', draftPath)
  const field = (id, name, kind, formula) => ({ id, key: id, name, kind, formula })
  const ref = fieldId => ({ op: 'field', fieldId })
  const literal = (kind, value) => ({ op: 'literal', kind, value })
  const formula = (id, name, resultKind, op, ...args) =>
    field(id, name, 'formula', { resultKind, expression: { op, args } })
  const columns = [
    field('quantity', '数量', 'number'), field('price', '单价', 'number'),
    field('start', '开工日期', 'date'), field('end', '结束日期', 'date'),
    formula('total', '报价合计', 'number', 'multiply', ref('quantity'), ref('price')),
    formula('ranking', '金额等级', 'text', 'if',
      { op: 'gt', args: [ref('total'), literal('number', '1000')] }, literal('text', '高额'), literal('text', '常规')),
    formula('duration', '工期天数', 'number', 'daysBetween', ref('start'), ref('end')),
  ]
  const draft = await api('PUT', draftPath, {
    draftRevision: blank.draftRevision, name: templateName,
    definition: { ...blank.definition, fields: columns, types: [{
      id: 'purchase', key: 'purchase', name: '采购核算', roleIds: [], workflowIds: [],
      fieldBindings: columns.map(({ id }) => id === 'price' ? { fieldId: id, readGroupIds: [group.id] } : { fieldId: id }),
    }] },
  })
  const definition = draft.definition
  const [type] = definition.types
  const fields = new Map(definition.fields.map(field => [field.name, field]))
  const [quantity, price, start, end, total, ranking, duration] = ['数量', '单价', '开工日期', '结束日期', '报价合计', '金额等级', '工期天数']
    .map(name => fields.get(name)?.id)
  assert.ok([quantity, price, start, end, total, ranking, duration].every(Boolean))
  assert.equal(fields.get('报价合计').formula.expression.op, 'multiply')
  assert.equal(fields.get('金额等级').formula.expression.args[0].args[0].fieldId, total)
  assert.equal(fields.get('工期天数').formula.expression.op, 'daysBetween')

  await publishTemplate(api, draftPath, draft.draftRevision)
  const project = await createProject(api, { name: projectName, spaceId: space.id, templateId: template.id, templateRevision: 1 })
  const projectPath = `/projects/${project.id}`
  for (const memberId of [actors.memberA, actors.memberB]) {
    await api('PUT', `${projectPath}/members/${memberId}`, { role: 'editor' })
  }

  const createInput = { typeId: type.id, title: '机房设备核算', values: {
    [quantity]: 2, [price]: JSON.rawJSON('9007199254740991.00003'),
    [start]: '2026-12-01', [end]: '2026-12-12',
  } }
  const createHeaders = { headers: { 'Idempotency-Key': `formula-${suffix}` } }
  const created = await api('POST', `${projectPath}/records`, createInput, createHeaders)
  const recordPath = `${projectPath}/records/${created.id}`
  const projected = { [total]: '18014398509481982.00006', [ranking]: '高额', [duration]: '11' }
  const authorizedItem = await api('GET', recordPath, undefined, { role: 'memberA' })
  for (const [id, value] of Object.entries(projected)) assert.equal(authorizedItem.values[id], value)
  const hidden = await api('GET', recordPath, undefined, { role: 'memberB' })
  for (const id of [price, total, ranking]) assert.equal(hidden.values[id], undefined)
  assert.equal(hidden.values[duration], '11')
  const query = { typeIds: [type.id], fieldIds: [total, ranking, duration] }
  const selected = (await api('POST', `${projectPath}/records:query`, query, { role: 'memberA' })).items[0]
  assert.deepEqual(selected.values, projected)
  const redacted = (await api('POST', `${projectPath}/records:query`, query, { role: 'memberB' })).items[0]
  assert.deepEqual(redacted.values, { [duration]: '11' })
  const formulaFilter = { ...query, filter: { fieldId: total, operator: 'is_set' } }
  const readableFormulaMatches = (await api('POST', `${projectPath}/records:query`, formulaFilter, { role: 'memberA' })).items
  assert.deepEqual(readableFormulaMatches.map(item => item.id), [created.id])
  const restrictedFormulaMatches = (await api('POST', `${projectPath}/records:query`, formulaFilter, { role: 'memberB' })).items
  assert.deepEqual(restrictedFormulaMatches, [])
  await api('PATCH', recordPath, { revision: created.revision, values: { [total]: null, [quantity]: 999 } }, { status: 400 })
  assert.equal((await api('GET', recordPath)).values[quantity], 2)

  await api('PATCH', recordPath, { revision: authorizedItem.revision, values: { [quantity]: 3 } }, { role: 'memberA' })
  const changed = await api('GET', recordPath, undefined, { role: 'memberA' })
  assert.equal(changed.values[total], '27021597764222973.00009')
  const history = (await api('GET', `${recordPath}/history`, undefined, { role: 'memberA' })).items
  assert.ok(history.some(event => event.changes?.some(change => change.fieldId === quantity)))
  assert.ok(history.every(event => !event.changes?.some(change => change.fieldId === total)))

  const csv = await api('POST', projectPath + '/records:export', {
    recordIds: [created.id], columns: [total, ranking, duration],
  }, { role: 'memberA', status: 200, raw: true })
  assert.ok(csv.includes('27021597764222973.00009,高额,11'))

  const nextDefinition = {
    ...definition,
    fields: definition.fields.map(field => field.id === total ? {
      ...field,
      formula: { ...field.formula, expression: { op: 'add', args: [
        field.formula.expression, { op: 'literal', kind: 'number', value: '1.5' },
      ] } },
    } : field),
  }
  const nextDraft = await api('PUT', draftPath, {
    draftRevision: draft.draftRevision, name: templateName, definition: nextDefinition,
  })
  const release = await api('POST', draftPath + ':publish', { draftRevision: nextDraft.draftRevision })
  assert.equal(release.revision, 2)
  await publishProjectDefinition(api, projectPath, release.definition)
  const recalculated = await api('GET', recordPath, undefined, { role: 'memberA' })
  assert.equal(recalculated.revision, changed.revision)
  assert.equal(recalculated.values[total], '27021597764222974.50009')
  const replay = await api('POST', `${projectPath}/records`, createInput, createHeaders)
  assert.equal(replay.id, created.id)
  assert.equal(replay.revision, created.revision)
  assert.equal(replay.values[total], '18014398509481983.50006')
  const priorRelease = await api('GET', `/templates/${template.id}/releases/1`)
  assert.equal(priorRelease.definition.fields.find(field => field.id === total).formula.expression.op, 'multiply')
  console.log('PASS formula-fields: arithmetic, dates, conditional formulas, permissions, exact CSV and recomputation')
}
