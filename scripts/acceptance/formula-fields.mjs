import assert from 'node:assert/strict'
import { publishProjectDefinition, startPilot } from './harness.mjs'

const businessTabs = '[aria-label="模板业务定义"] [role="tab"]'
const controls = path => `[data-formula-path="${path}"] [data-formula-controls]`
const typeName = '采购核算'
const title = '机房设备核算'

const pilot = await startPilot('formula-fields')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ suffix, actors, api, page }) {
  const spaceName = `核算空间 ${suffix}`
  const templateName = `采购核算模板 ${suffix}`
  const projectName = `采购核算项目 ${suffix}`
  const groupName = `单价读取组 ${suffix}`
  await api('POST', '/tenant/permission-groups', { name: groupName, memberIds: [actors.memberA] })

  const admin = await page('admin')
  await admin.navigate()
  await admin.click('aside button', '项目模板')
  await admin.click('button', '新建空间')
  await admin.field('空间名称', spaceName)
  await admin.click('button', '创建空间')
  await admin.hasText(`${spaceName}的项目模板`)
  const space = (await api('GET', '/spaces')).items.find(item => item.name === spaceName)
  assert.ok(space)
  for (const memberId of [actors.memberA, actors.memberB]) {
    await api('PUT', `/spaces/${space.id}/members/${memberId}`, { role: 'member' })
  }
  await admin.click('button', '新建模板')
  await admin.field('模板名称', templateName)
  await admin.click('button', '创建模板草稿')
  await admin.hasText(`编辑模板草稿 · ${templateName}`)
  await admin.click('button', '添加工作项类型')
  await admin.field('工作项类型名称', typeName)
  await admin.click(businessTabs, '字段管理')

  async function addField(name, kind) {
    await admin.click('button', '添加字段')
    await admin.field('字段名称', name)
    await admin.pick('字段类型', kind)
  }
  const operation = (path, label) => admin.pick('计算方式', label, false, controls(path))
  async function reference(path, name) {
    await operation(path, '字段值')
    await admin.pick('引用字段', name, false, controls(path))
  }
  async function literal(path, text) {
    await operation(path, '固定值')
    await admin.field('固定值', text, controls(path))
  }

  for (const [name, kind] of [['数量', '数字'], ['单价', '数字'], ['开工日期', '日期'], ['结束日期', '日期']]) {
    await addField(name, kind)
  }
  await addField('报价合计', '公式')
  await operation('root', '乘法')
  await reference('root.1', '数量')
  await reference('root.2', '单价')
  await addField('金额等级', '公式')
  await admin.pick('公式结果类型', '文本')
  await operation('root', '条件判断')
  await operation('root.1', '大于')
  await reference('root.1.1', '报价合计')
  await literal('root.1.2', '1000')
  await literal('root.2', '高额')
  await literal('root.3', '常规')
  await addField('工期天数', '公式')
  await operation('root', '日期间隔（天）')
  await reference('root.1', '开工日期')
  await reference('root.2', '结束日期')

  await admin.click(businessTabs, '工作项类型')
  await admin.click('button.config-type', typeName)
  for (const fieldName of ['数量', '单价', '开工日期', '结束日期', '报价合计', '金额等级', '工期天数']) {
    await admin.pick('使用的空间字段', fieldName)
  }
  await admin.pick('单价的读取权限组', groupName)
  await admin.click('button', '保存草稿')
  await admin.hasText('已保存草稿修订')
  const template = (await api('GET', '/templates/drafts')).items.find(item => item.name === templateName)
  assert.ok(template)
  const draftPath = `/templates/${template.id}/draft`
  const draft = await api('GET', draftPath)
  const definition = draft.definition
  const [type] = definition.types
  const fields = new Map(definition.fields.map(field => [field.name, field]))
  const [quantity, price, start, end, total, ranking, duration] = ['数量', '单价', '开工日期', '结束日期', '报价合计', '金额等级', '工期天数']
    .map(name => fields.get(name)?.id)
  assert.ok([quantity, price, start, end, total, ranking, duration].every(Boolean))
  assert.equal(fields.get('报价合计').formula.expression.op, 'multiply')
  assert.equal(fields.get('金额等级').formula.expression.args[0].args[0].fieldId, total)
  assert.equal(fields.get('工期天数').formula.expression.op, 'daysBetween')

  await admin.click('button', '发布预检')
  await admin.hasText('发布预检通过')
  await admin.click('button', '发布模板')
  await admin.click('button', '确认发布')
  await admin.hasText(`已发布「${templateName}」版本 1`)
  const projectInput = { name: projectName, spaceId: space.id, templateId: template.id, templateRevision: 1 }
  const projectPreview = await api('POST', '/projects:preview', projectInput)
  assert.equal(projectPreview.canCreate, true)
  const project = await api('POST', '/projects', { ...projectInput, previewHash: projectPreview.previewHash })
  const projectPath = `/projects/${project.id}`
  for (const memberId of [actors.memberA, actors.memberB]) {
    await api('PUT', `${projectPath}/members/${memberId}`, { role: 'editor' })
  }

  const createInput = { typeId: type.id, title, values: {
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
  await api('PATCH', recordPath, { revision: authorizedItem.revision, values: { [total]: null, [quantity]: 999 } }, { status: 400 })
  assert.equal((await api('GET', recordPath)).values[quantity], 2)

  const editor = await page('memberA')
  await editor.navigate()
  await editor.pick('当前项目', projectName)
  await editor.buttonByName(`打开 ${title}`)
  const expectAmount = value => editor.waitFor(value => [...document.querySelectorAll('input[readonly]')].some(input =>
    input.getClientRects().length && input.value === value && [...(input.labels ?? [])].some(label => label.innerText.trim() === '报价合计')),
  value)
  await expectAmount('18014398509481982.00006')
  await editor.field('数量', '3')
  await editor.click('button', '保存变更')
  await expectAmount('27021597764222973.00009')
  const changed = await api('GET', recordPath, undefined, { role: 'memberA' })
  assert.equal(changed.values[total], '27021597764222973.00009')
  const history = (await api('GET', `${recordPath}/history`, undefined, { role: 'memberA' })).items
  assert.ok(history.some(event => event.changes?.some(change => change.fieldId === quantity)))
  assert.ok(history.every(event => !event.changes?.some(change => change.fieldId === total)))

  const csv = await editor.evaluate(async (path, id, columns) => {
    const response = await fetch('/open/v1' + path, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ recordIds: [id], columns }) })
    return { status: response.status, text: await response.text() }
  }, `${projectPath}/records:export`, created.id, [total, ranking, duration])
  assert.equal(csv.status, 200)
  assert.ok(csv.text.includes('27021597764222973.00009,高额,11'))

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

  admin.assertHealthy()
  editor.assertHealthy()
  console.log('formula fields: authored arithmetic/date/conditional formulas in browser, verified exact reads, write rejection, dependency authorization, recompute, CSV and project definition publication')
}
