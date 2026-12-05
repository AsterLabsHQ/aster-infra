import assert from 'node:assert/strict'
import { startPilot } from './harness.mjs'

const businessTabs = '[aria-label="模板业务定义"] [role="tab"]'
const dialog = '[role="dialog"]'
const fieldName = '发版批次'
const viewName = '发布批次详情视图'
const secondaryViewName = '需求交付分类复用'
const secondaryCrossSource = '加急批次确认'
const localSourceName = '同项目需求'
const crossSourceName = '跨空间发布'
const fieldSection = '[aria-label="' + fieldName + '"]'
const pilot = await startPilot('cross-space-fields')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

function workflow(id, name) {
  return { id, key: id, name, initialStatusId: 'todo', statuses: [{ id: 'todo', name: '待处理', category: 'todo' }], transitions: [] }
}

function kind(id, name, workflowIds) {
  return { id, key: id, name, fieldBindings: [], roleIds: [], workflowIds, defaultWorkflowId: workflowIds[0] }
}

async function run({ suffix, actors, api, page }) {
  const source = await api('POST', '/spaces', { name: '需求交付空间 ' + suffix })
  const target = await api('POST', '/spaces', { name: '发布管理空间 ' + suffix })
  const releaseLine = { id: 'release-track', name: '稳定交付', position: 0, active: true }
  await api('PUT', '/spaces/' + source.id + '/business-lines', { revision: 0, items: [releaseLine] })
  const templateName = '需求发版模板 ' + suffix
  const template = await api('POST', '/templates', { spaceId: source.id, name: templateName, independentDefinitions: true, draftOnly: true })
  const draftPath = '/templates/' + template.id + '/draft'
  const blank = await api('GET', draftPath)
  const platform = { id: 'platform', key: 'platform', name: '候选发布平台', kind: 'select',
    options: [{ id: 'web', label: '网页端' }, { id: 'other', label: '其他端' }, { id: 'z-local-approved', label: '允许关联' }] }
  const track = { id: 'delivery-track', key: 'delivery-track', name: '候选发布轨道', kind: 'select',
    options: [{ id: 'regular', label: '常规发版' }, { id: 'numbered', label: '编号发版' }] }
  const form = { id: 'request-detail', key: 'request-detail', typeId: 'request', context: 'detail', name: '需求详情',
    fields: [{ fieldId: platform.id }, { fieldId: track.id }] }
  await api('PUT', draftPath, {
    name: templateName, draftRevision: blank.draftRevision,
    definition: {
      ...blank.definition,
      fields: [platform, track],
      types: [{ ...kind('request', '需求', ['release', 'investigation']), businessLineForm: { createMode: 'optional' }, detailFormId: form.id,
        fieldBindings: [{ fieldId: platform.id, defaultValue: 'web' }, { fieldId: track.id }] }],
      workflows: [workflow('release', '发版交付'), workflow('investigation', '研究验证')],
      forms: [form],
      relations: [{ id: 'requests', name: '相关需求', reverseName: '来源需求', sourceTypeId: 'request', targetTypeId: 'request' }],
    },
  })
  const targetDraftPath = '/spaces/' + target.id + '/configuration/draft'
  const targetDraft = await api('GET', targetDraftPath)
  const prepare = workflow('prepare', '发布准备')
  prepare.statuses.push({ id: 'sealed', name: '已封版', category: 'done' })
  prepare.transitions.push({ from: 'todo', to: 'sealed' })
  const approved = 'approved-' + 'x'.repeat(119)
  const availability = { id: 'availability', key: 'availability', name: '批次可用性', kind: 'select',
    options: [{ id: approved, label: '允许关联' }, { id: 'pending', label: '待确认' }] }
  const channels = { id: 'channels', key: 'channels', name: '发布渠道', kind: 'multi_select',
    options: [{ id: 'stable', label: '稳定轨道' }, { id: 'express', label: '加急轨道' }] }
  const updated = await api('PUT', targetDraftPath, {
    ...targetDraft,
    fields: [availability, channels],
    types: [{ ...kind('batch', '发布批次', ['prepare']), fieldBindings: [availability, channels].map(({ id }) => ({ fieldId: id })),
      crossSpaceFields: [{ id: 'linked-request', name: '交付需求', contexts: ['detail'] }] }],
    workflows: [prepare],
  })
  const targetRelease = await api('POST', '/spaces/' + target.id + '/configuration:publish', { draftRevision: updated.revision })
  await api('PUT', '/spaces/' + source.id + '/members/' + actors.memberA, { role: 'member' })
  await api('PUT', '/spaces/' + target.id + '/members/' + actors.memberA, { role: 'admin' })

  const admin = await page('admin')
  await admin.navigate()
  await admin.click('aside button', '项目模板')
  await admin.pick('当前空间', source.name)
  await admin.buttonByName('编辑草稿 ' + templateName)
  await admin.click(businessTabs, '工作项类型')
  await admin.click('button.config-type', '需求')
  await admin.click('button', '添加跨空间关联字段')
  await admin.field('字段名称', fieldName)
  await admin.click('label', '创建时必填')
  await admin.pick('适用工作流', '发版交付')
  await admin.click('button', '保存草稿')
  await admin.hasText('已保存草稿修订')
  const authored = await api('GET', draftPath)
  const [field] = authored.definition.types[0].crossSpaceFields
  assert.equal(field.name, fieldName)
  assert.deepEqual([...field.contexts].sort(), ['create', 'detail'])
  assert.equal(field.requiredOnCreate, true)
  assert.deepEqual(field.workflowIds, ['release'])

  const aggregateName = '交付分类'
  const aggregateKey = 'delivery-category'
  await admin.click(businessTabs, '聚合字段')
  await admin.click('button', '添加聚合字段')
  await admin.field('聚合字段名称', aggregateName)
  await admin.field('聚合字段键', aggregateKey)
  await admin.pick('聚合字段类型', '单选')
  await admin.click('button', '添加项目内映射')
  await admin.pick('目标工作项类型', '需求')
  await admin.pick('目标字段', platform.name)
  await admin.click('button', '添加跨空间映射')
  await admin.pick('锚点工作项类型', '需求')
  await admin.pick('跨空间关联字段', fieldName)
  await admin.field('对端字段键', availability.key)
  await admin.click('button', '保存草稿')
  await admin.hasText('已保存草稿修订')

  const layoutDialog = '.mantine-Modal-content[role="dialog"]'
  await admin.click(businessTabs, '表单管理')
  await admin.click('button.config-type', form.name)
  await admin.click('button', '配置详情布局')
  await admin.click(layoutDialog + ' button', '添加关联视图')
  await admin.field('关联视图名称', viewName, layoutDialog)
  await admin.field('来源名称', localSourceName, layoutDialog)
  await admin.click(layoutDialog + ' button', '添加筛选条件')
  await admin.pick('筛选字段', platform.name, false, layoutDialog)
  await admin.pick('运算符', '有值', false, layoutDialog)
  await admin.click(layoutDialog + ' button', '添加来源')
  await admin.pick('关系与方向', fieldName, false, layoutDialog)
  await admin.field('来源名称', crossSourceName, layoutDialog)
  const crossSourceCard = `[aria-label="来源 ${crossSourceName}"]`
  await admin.click(crossSourceCard + ' button', '添加跨空间筛选条件')
  await admin.field('对端筛选字段键', availability.key, crossSourceCard)
  await admin.pick('筛选字段类型', '单选', false, crossSourceCard)
  await admin.pick('运算符', '等于', false, crossSourceCard)
  await admin.field('比较值', '允许关联', crossSourceCard)
  await admin.click(crossSourceCard + ' button', '添加筛选条件')
  await admin.field('对端筛选字段键', channels.key, crossSourceCard)
  await admin.pick('筛选字段类型', '多选', false, crossSourceCard)
  await admin.pick('运算符', '包含', false, crossSourceCard)
  await admin.field('比较值', '稳定轨道', crossSourceCard)
  await admin.pick('展示列', '所属项目', false, layoutDialog)
  await admin.pick('添加聚合字段列', aggregateName, false, layoutDialog)
  await admin.click(layoutDialog + ' button', '添加自定义列')
  await admin.field('列名', '跨空间渠道', layoutDialog)
  await admin.pick('列类型', '多选', false, layoutDialog)
  await admin.field(crossSourceName + ' · 对端字段键', channels.key, layoutDialog)
  await admin.click(layoutDialog + ' button', '添加关联视图')
  await admin.field('关联视图名称', secondaryViewName, layoutDialog)
  const secondaryLayout = `${layoutDialog} [role="group"][aria-label="${secondaryViewName}"]`
  await admin.pick('关系与方向', '相关需求（正向） · 需求', false, secondaryLayout)
  await admin.pick('添加聚合字段列', aggregateName, false, secondaryLayout)
  await admin.click(secondaryLayout + ' button', '添加来源')
  await admin.pick('关系与方向', fieldName, false, secondaryLayout)
  await admin.field('来源名称', secondaryCrossSource, secondaryLayout)
  const expediteCard = `[aria-label="来源 ${secondaryCrossSource}"]`
  await admin.click(expediteCard + ' button', '添加跨空间筛选条件')
  await admin.field('对端筛选字段键', channels.key, expediteCard)
  await admin.pick('筛选字段类型', '多选', false, expediteCard)
  await admin.pick('运算符', '包含', false, expediteCard)
  await admin.field('比较值', '加急轨道', expediteCard)
  await admin.click(layoutDialog + ' button', '应用布局')
  await admin.click('button', '保存草稿')
  await admin.hasText('已保存草稿修订')
  const updatedDefinition = (await api('GET', draftPath)).definition
  const [view, reusedView] = updatedDefinition.forms[0].detailLayout.tabs[0].relatedViews
  const [mapped] = updatedDefinition.aggregateFields
  assert.deepEqual(mapped, { id: mapped.id, key: aggregateKey, name: aggregateName, fieldKind: 'select', mappings: [
    { typeId: 'request', fieldId: platform.id }, { anchorTypeId: 'request', crossSpaceFieldId: field.id, fieldKey: availability.key },
  ] })
  assert.ok(view.id)
  assert.equal(view.name, viewName)
  assert.equal(view.sources.length, 2)
  const [localSource, crossSource] = view.sources
  assert.deepEqual(localSource, { id: localSource.id, name: localSourceName, relationId: 'requests', direction: 'outbound',
    filter: { all: [{ fieldId: platform.id, operator: 'is_set' }] } })
  assert.deepEqual(crossSource, { id: crossSource.id, name: crossSourceName, crossSpaceFieldId: field.id, crossSpaceFilter: { all: [
    { fieldKey: availability.key, fieldKind: 'select', operator: 'eq', value: '允许关联' },
    { fieldKey: channels.key, fieldKind: 'multi_select', operator: 'contains', value: '稳定轨道' },
  ] } })
  assert.deepEqual(view.columns.slice(0, 3), [{ kind: 'title' }, { kind: 'status' }, { kind: 'project' }])
  const [reference, crossOnly] = view.columns.slice(3)
  assert.deepEqual(reference, { kind: 'aggregate', aggregateFieldId: mapped.id })
  assert.equal(reusedView.name, secondaryViewName)
  assert.deepEqual(reusedView.columns.find(({ kind }) => kind === 'aggregate'), reference)
  assert.deepEqual(crossOnly, { kind: 'field', id: crossOnly.id, name: '跨空间渠道', fieldKind: 'multi_select',
    mappings: [{ sourceId: crossSource.id, fieldKey: channels.key }] })
  await admin.click('button', '发布预检')
  await admin.hasText('发布预检通过')
  await admin.click('button', '发布模板')
  await admin.click('button', '确认发布')
  await admin.hasText('已发布「' + templateName + '」版本 1')

  const catalog = '/spaces/' + source.id + '/cross-space-relations'
  const pending = await api('POST', catalog, {
    name: '交付所属发布批次', reverseName: '此批次的交付需求', sourceMax: 2,
    source: { spaceId: source.id, templateId: template.id, typeId: 'request', workflowIds: ['release'] },
    target: { spaceId: target.id, typeId: 'batch' },
  })
  const grantPath = '/spaces/' + target.id + '/cross-space-relations/' + pending.id
  const relation = await api('POST', grantPath + ':accept', { expectedRevision: pending.revision }, { role: 'memberA' })
  assert.equal(relation.state, 'active')
  assert.ok(!JSON.stringify(await api('GET', draftPath)).includes(relation.id), 'Portable draft must not embed a live relation ID')

  async function makeProject(name, definition) {
    const body = { name: name + ' ' + suffix, ...definition }
    const preview = await api('POST', '/projects:preview', body)
    if (definition.templateId === template.id) {
      assert.deepEqual(preview.dependencies.crossSpaceFields, [{ typeId: 'request', fieldId: field.id, typeName: '需求', name: fieldName }])
    }
    return api('POST', '/projects', { ...body, previewHash: preview.previewHash })
  }
  const sourceConfig = { spaceId: source.id, templateId: template.id, templateRevision: 1 }
  const requestProject = await makeProject('需求推进', sourceConfig)
  const targetProject = await makeProject('发布管理', { spaceId: target.id, spaceReleaseRevision: targetRelease.revision })
  const requestPath = '/projects/' + requestProject.id
  const targetPath = '/projects/' + targetProject.id
  const bindingsPath = requestPath + '/cross-space-field-bindings'
  await api('PUT', targetPath + '/cross-space-field-bindings', { expectedRevision: 0, bindings: [{
    typeId: 'batch', fieldId: 'linked-request', relationId: relation.id, candidateScope: {
      fieldConditions: [{ fieldId: platform.id, kind: 'select', operator: 'eq', value: 'web' }],
    },
  }] })
  await api('PUT', requestPath + '/members/' + actors.memberA, { role: 'editor' })
  await api('PUT', requestPath + '/members/' + actors.memberB, { role: 'editor' })
  await api('PUT', targetPath + '/members/' + actors.memberA, { role: 'editor' })
  await api('GET', bindingsPath, undefined, { role: 'memberA', status: 403 })
  const unbound = await api('GET', bindingsPath)
  assert.equal(unbound.revision, 0)
  assert.deepEqual(unbound.bindings, [])
  const bindingOption = unbound.options.find(({ fieldId }) => fieldId === field.id)
  assert.equal(bindingOption.relationId, relation.id)
  assert.deepEqual(bindingOption.candidateFields.map(({ id }) => id).sort(), [availability.id, channels.id].sort())
  assert.deepEqual(bindingOption.sourceCandidateFields.map(({ id }) => id).sort(), [platform.id, track.id].sort())
  const makeBatch = (title, availabilityId = approved, channelIds = ['stable']) => api('POST', targetPath + '/records', {
    typeId: 'batch', title, values: { availability: availabilityId, channels: channelIds },
  })
  const batch = await makeBatch('稳定发布 R1')
  const alternate = await makeBatch('稳定发布 R2', approved, ['express', 'stable'])
  const expedited = await makeBatch('加急发布 R3', approved, ['express'])
  await makeBatch('内部同步')
  const sealed = await makeBatch('稳定发布 R4')
  await api('PATCH', targetPath + '/records/' + sealed.id, { revision: sealed.revision, status: 'sealed' })
  await makeBatch('稳定发布 R5', 'pending')
  const wrongChannel = await makeBatch('稳定发布 R6', approved, ['express'])
  const unnumbered = await makeBatch('稳定发布 Beta')
  const selectedBinding = { typeId: 'request', fieldId: field.id, relationId: relation.id, candidateScope: {
    excludeStatuses: ['sealed'], titleContains: '发布',
    fieldConditions: [{ fieldId: availability.id, kind: 'select', operator: 'eq', value: approved }],
    byBusinessLine: [{ businessLineId: releaseLine.id, titleContains: '稳定',
      fieldConditions: [{ fieldId: channels.id, kind: 'multi_select', operator: 'contains', value: 'stable' }] }],
  } }

  async function openProjectBindings() {
    await admin.navigate()
    await admin.pick('当前项目', requestProject.name)
    await admin.click('aside button', '项目设置')
    await admin.click('button.config-type', '跨空间字段绑定')
  }
  await openProjectBindings()
  await admin.pick('绑定 ' + fieldName, relation.name, true)
  await admin.click('button', '候选范围')
  await admin.field('排除目标状态 ID', 'sealed')
  await admin.field('目标名称包含', '发布')
  const fixedFieldConditions = '[aria-label="固定字段条件"]'
  await admin.click(fixedFieldConditions + ' button', '添加字段条件')
  await admin.pick('目标字段', availability.name, false, fixedFieldConditions)
  await admin.pick('字段条件值', '允许关联', false, fixedFieldConditions)
  await admin.click('button', '添加业务线条件')
  await admin.pick('来源业务线', releaseLine.name)
  await admin.field('该业务线的目标名称包含', '稳定')
  const lineFieldConditions = '[aria-label="业务线字段条件 ' + releaseLine.name + '"]'
  await admin.click(lineFieldConditions + ' button', '添加字段条件')
  await admin.pick('目标字段', channels.name, false, lineFieldConditions)
  await admin.pick('字段条件值', '稳定轨道', false, lineFieldConditions)
  await admin.click('button', '添加来源字段规则')
  const sourceRule = '[aria-label="来源字段规则 1"]'
  const sourceConditions = sourceRule + ' [aria-label="来源匹配条件"]'
  await admin.click(sourceConditions + ' button', '添加字段条件')
  await admin.pick('来源字段', track.name, false, sourceConditions)
  await admin.pick('字段条件值', '编号发版', false, sourceConditions)
  await admin.field('该规则的目标名称包含', '发布 R', sourceRule)
  await admin.click('button', '保存字段绑定')
  await admin.hasText('已保存跨空间字段绑定。')
  const bindings = await api('GET', bindingsPath)
  assert.equal(bindings.revision, 1)
  const [savedSourceRule] = bindings.bindings[0].candidateScope.bySourceField
  assert.match(savedSourceRule.id, /^[a-f0-9-]{36}$/)
  selectedBinding.candidateScope.bySourceField = [{ id: savedSourceRule.id, titleContains: '发布 R',
    when: [{ fieldId: track.id, kind: 'select', operator: 'eq', value: 'numbered' }] }]
  assert.deepEqual(bindings.bindings, [selectedBinding])
  await openProjectBindings()
  await admin.click('button', '候选范围', true)
  await admin.waitFor((title, lineName) => {
    const inputs = [...document.querySelectorAll('input')]
    const matches = (label, value) => inputs.some((input) => input.getClientRects().length && input.value === value &&
      [...(input.labels ?? [])].some((item) => item.innerText.trim().startsWith(label)))
    const save = [...document.querySelectorAll('button')].find((button) => button.innerText.trim() === '保存字段绑定')
    return matches('排除目标状态 ID', 'sealed') && matches('目标名称包含', title) && matches('来源业务线', lineName) &&
      matches('该业务线的目标名称包含', '稳定') && matches('字段条件值', '允许关联') && matches('字段条件值', '稳定轨道') &&
      matches('来源字段', '候选发布轨道') && matches('字段条件值', '编号发版') && matches('该规则的目标名称包含', '发布 R') && save?.disabled
  }, '发布', releaseLine.name)
  const sibling = await makeProject('同模板独立项目', sourceConfig)
  assert.deepEqual((await api('GET', '/projects/' + sibling.id + '/cross-space-field-bindings')).bindings, [])

  const formPath = requestPath + '/record-types/request/create-form'
  const createForm = await api('GET', formPath, undefined, { role: 'memberA' })
  assert.equal(createForm.crossSpaceFieldBindingsRevision, 1)
  const fieldForm = createForm.crossSpaceFields.find(({ id }) => id === field.id)
  assert.equal(fieldForm.relationId, relation.id)
  assert.equal(fieldForm.required, true)
  assert.equal(fieldForm.max, 2)
  const candidatesPath = requestPath + '/record-types/request/cross-space-fields/' + field.id + '/candidates?workflowId=release'
  const candidatesPreviewPath = candidatesPath.split('?')[0]
  const options = await api('GET', candidatesPath, undefined, { role: 'memberA' })
  const fixedCandidates = [batch.id, alternate.id, expedited.id, wrongChannel.id, unnumbered.id].sort()
  assert.deepEqual(options.items.map(({ id }) => id).sort(), fixedCandidates)
  const scopedOptions = await api('GET', candidatesPath + '&businessLineId=' + releaseLine.id, undefined, { role: 'memberA' })
  assert.deepEqual(scopedOptions.items.map(({ id }) => id).sort(), [batch.id, alternate.id, unnumbered.id].sort())
  const noMatch = await api('POST', candidatesPreviewPath, {
    workflowId: 'release', sourceValues: { [track.id]: 'regular' },
  }, { role: 'memberA' })
  assert.deepEqual(noMatch.items.map(({ id }) => id).sort(), fixedCandidates)
  const byTrack = await api('POST', candidatesPreviewPath, {
    workflowId: 'release', sourceValues: { [track.id]: 'numbered' },
  }, { role: 'memberA' })
  assert.deepEqual(byTrack.items.map(({ id }) => id).sort(), fixedCandidates.filter((id) => id !== unnumbered.id))
  await api('GET', candidatesPath, undefined, { role: 'memberB', status: 404 })

  const recordsPath = requestPath + '/records'
  const values = { [field.id]: [{ projectId: targetProject.id, recordId: batch.id }] }
  await api('POST', recordsPath, { typeId: 'request', title: '缺少必填批次' }, { role: 'memberA', status: 400 })
  await api('POST', recordsPath, { typeId: 'request', title: '没有对端项目权限', crossSpaceFieldValues: values },
    { role: 'memberB', status: 404 })
  const invalidBranchTarget = await api('POST', recordsPath, {
    typeId: 'request', title: '编号发版需要编号批次', values: { [track.id]: 'numbered' },
    crossSpaceFieldValues: { [field.id]: [{ projectId: targetProject.id, recordId: unnumbered.id }] },
  }, { role: 'memberA', status: 404 })
  assert.equal(invalidBranchTarget.code, 'cross_space_link_not_found')
  const research = await api('POST', recordsPath, { typeId: 'request', title: '不走发版流程', workflowId: 'investigation' }, { role: 'memberA' })
  assert.equal(research.workflowId, 'investigation')
  assert.deepEqual((await api('GET', recordsPath)).items.map(({ id }) => id), [research.id])

  const editor = await page('memberA')
  await editor.navigate()
  await editor.pick('当前项目', requestProject.name)
  await editor.click('button', '新建工作项')
  await editor.pick('工作项类型', '需求', false, dialog)
  const title = '浏览器填入发布批次'
  await editor.field('名称', '修改名称前的需求', dialog)
  await editor.pick(fieldName, expedited.title + ' · ' + targetProject.name, false, dialog)
  await editor.field('名称', title, dialog)
  await editor.hasText('名称或业务线已更改，请重新选择跨空间工作项。')
  await editor.pick(fieldName, expedited.title + ' · ' + targetProject.name, false, dialog)
  await editor.pick(platform.name, '其他端', false, dialog)
  await editor.hasText('来源字段已更改，请重新选择跨空间工作项。')
  const draftCandidates = await api('POST', candidatesPreviewPath, {
    workflowId: 'release', sourceTitle: title, sourceValues: { [platform.id]: 'other' },
  }, { role: 'memberA' })
  assert.deepEqual(draftCandidates.items, [])
  await editor.pick(platform.name, '网页端', false, dialog)
  await editor.pick(fieldName, unnumbered.title + ' · ' + targetProject.name, false, dialog)
  await editor.pick(track.name, '编号发版', false, dialog)
  await editor.hasText('来源字段已更改，请重新选择跨空间工作项。')
  await editor.pick('业务线', releaseLine.name, false, dialog)
  const picker = await editor.waitFor((scope, label) => {
    const candidate = [...(document.querySelector(scope)?.querySelectorAll('input') ?? [])].find((input) =>
      [...(input.labels ?? [])].some((item) => item.innerText.trim().startsWith(label)))
    if (!candidate || candidate.value) return false
    candidate.focus()
    candidate.click()
    if (!candidate.getAttribute('aria-controls')) {
      candidate.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    }
    return candidate.id
  }, dialog, fieldName)
  const filteredLabels = [batch.title, alternate.title].map((value) => value + ' · ' + targetProject.name).sort()
  await editor.waitFor((inputID, expected, selected) => {
    const list = document.getElementById(document.getElementById(inputID)?.getAttribute('aria-controls'))
    const choices = [...(list?.querySelectorAll('[role="option"]') ?? [])].filter((item) => item.getClientRects().length)
    if (JSON.stringify(choices.map((item) => item.innerText.trim()).sort()) !== JSON.stringify(expected)) return false
    choices.find((item) => item.innerText.trim() === selected).click()
    return true
  }, picker, filteredLabels, batch.title + ' · ' + targetProject.name)
  await editor.click(dialog + ' button', '创建')
  const unlink = '解除与 ' + batch.title + ' 的跨空间关联'
  await editor.waitFor((scope, label) => [...document.querySelectorAll(scope + ' button')].some(button =>
    button.getAttribute('aria-label') === label && button.getClientRects().length), fieldSection, unlink)
  const record = (await api('GET', recordsPath)).items.find((item) => item.title === title)
  assert.ok(record)
  assert.equal(record.businessLineId, releaseLine.id)
  const recordPath = recordsPath + '/' + record.id
  const sameProjectPeer = await api('POST', recordsPath, { typeId: 'request', workflowId: 'investigation', title: '同项目研究需求' })
  await api('POST', requestPath + '/links', { relationId: 'requests', sourceId: record.id, targetId: sameProjectPeer.id })
  const aggregatePath = recordPath + '/related-views/' + encodeURIComponent(view.id)
  const reused = await api('GET', recordPath + '/related-views/' + encodeURIComponent(reusedView.id), undefined, { role: 'memberA' })
  assert.deepEqual(reused.items.map(({ recordId }) => recordId), [sameProjectPeer.id])
  assert.equal(reused.items[0].displayValues?.[mapped.id], '网页端')
  assert.equal(reused.columns.find(({ id }) => id === mapped.id)?.name, aggregateName)
  const firstViewPage = await api('GET', aggregatePath + '?limit=1', undefined, { role: 'memberA' })
  assert.ok(firstViewPage.nextCursor)
  assert.equal(Object.hasOwn(firstViewPage, 'operationColumns'), false)
  const secondViewPage = await api('GET', aggregatePath + '?limit=1&cursor=' + encodeURIComponent(firstViewPage.nextCursor), undefined, { role: 'memberA' })
  assert.equal(secondViewPage.nextCursor, undefined)
  const merged = [...firstViewPage.items, ...secondViewPage.items]
  assert.deepEqual(new Set(merged.map(({ recordId }) => recordId)), new Set([sameProjectPeer.id, batch.id]))
  assert.deepEqual(merged.find(({ recordId }) => recordId === sameProjectPeer.id).sourceIds, [localSource.id])
  assert.deepEqual(merged.find(({ recordId }) => recordId === batch.id).sourceIds, [crossSource.id])
  assert.equal(merged.find(({ recordId }) => recordId === sameProjectPeer.id).displayValues?.[mapped.id], '网页端')
  assert.equal(merged.find(({ recordId }) => recordId === batch.id).displayValues?.[mapped.id], '允许关联')
  const sourceOnly = await api('GET', aggregatePath, undefined, { role: 'memberB' })
  assert.deepEqual(sourceOnly.items.map(({ recordId }) => recordId), [sameProjectPeer.id])
  const from = (await api('GET', recordPath + '/cross-space-links', undefined, { role: 'memberA' })).items[0]
  const to = (await api('GET', targetPath + '/records/' + batch.id + '/cross-space-links', undefined, { role: 'memberA' })).items[0]
  assert.equal(from.id, to.id)
  assert.equal(from.record.id, batch.id)
  assert.equal(to.record.id, record.id)
  const widget = `section[aria-label="${viewName}"]`
  await editor.navigate()
  await editor.pick('当前项目', requestProject.name)
  await editor.buttonByName('打开 ' + title)
  await editor.waitFor((selector, name, projectName, localTitle) => {
    const contents = document.querySelector(selector)?.innerText
    return Boolean(contents?.includes(name) && contents.includes(projectName) && contents.includes('所属项目') &&
      contents.includes(localTitle) && contents.includes('网页端') && contents.includes('允许关联'))
  }, widget, batch.title, targetProject.name, sameProjectPeer.title)
  await editor.buttonByName(unlink, fieldSection)
  await editor.waitFor((scope, label) => ![...document.querySelectorAll(scope + ' button')].some(button =>
    button.getAttribute('aria-label') === label && button.getClientRects().length), fieldSection, unlink)
  const scopeRejection = await api('POST', targetPath + '/records/' + expedited.id + '/cross-space-links', {
    relationId: relation.id, targetProjectId: requestProject.id, targetRecordId: record.id,
  }, { role: 'memberA', status: 404 })
  assert.equal(scopeRejection.code, 'cross_space_link_not_found')
  const reverseBranchRejection = await api('POST', targetPath + '/records/' + unnumbered.id + '/cross-space-links', {
    relationId: relation.id, targetProjectId: requestProject.id, targetRecordId: record.id,
  }, { role: 'memberA', status: 404 })
  assert.equal(reverseBranchRejection.code, 'cross_space_link_not_found')

  const batchPath = targetPath + '/records/' + batch.id
  const beforeChange = await api('GET', batchPath)
  const afterChange = await api('PATCH', batchPath, { revision: beforeChange.revision, values: { availability: 'pending' } })
  const refreshed = await api('POST', candidatesPreviewPath, {
    workflowId: 'release', businessLineId: releaseLine.id, sourceValues: { [track.id]: 'numbered' },
  }, { role: 'memberA' })
  assert.deepEqual(refreshed.items.map(({ id }) => id), [alternate.id])
  const staleCandidate = await api('POST', batchPath + '/cross-space-links', {
    relationId: relation.id, targetProjectId: requestProject.id, targetRecordId: record.id,
  }, { role: 'memberA', status: 404 })
  assert.equal(staleCandidate.code, 'cross_space_link_not_found')
  await api('PATCH', batchPath, { revision: afterChange.revision, values: { availability: approved } })

  const viewQuery = new URLSearchParams({ viewId: view.id, sourceId: crossSource.id })
  const viewCandidatesPath = recordPath + '/cross-space-link-candidates?' + viewQuery
  const viewCandidates = await api('GET', viewCandidatesPath, undefined, { role: 'memberA' })
  assert.deepEqual(viewCandidates.items.map(({ id }) => id).sort(), [batch.id, alternate.id].sort())
  assert.ok(viewCandidates.viewGuard?.snapshot)
  assert.deepEqual((await api('GET', viewCandidatesPath, undefined, { role: 'memberB' })).items, [])
  await editor.pick('操作来源', crossSourceName, false, widget)
  await editor.click(widget + ' button', '关联已有工作项')
  await editor.pick('跨空间工作项', alternate.title + ' · ' + targetProject.name, false, widget)
  await editor.click(widget + ' button', '添加跨空间关联')
  const secondUnlink = '解除与 ' + alternate.title + ' 的跨空间关联'
  await editor.waitFor((scope, label) => [...document.querySelectorAll(scope + ' button')].some(button =>
    button.getAttribute('aria-label') === label && button.getClientRects().length), fieldSection, secondUnlink)
  const latestLink = (await api('GET', recordPath + '/cross-space-links')).items[0]
  assert.equal(latestLink.record.id, alternate.id)
  await editor.waitFor((scope, title) => document.querySelector(scope)?.innerText.includes(title), widget, alternate.title)
  assert.ok(!(await api('GET', viewCandidatesPath, undefined, { role: 'memberA' })).items.some(({ id }) => id === alternate.id))
  const alternatePath = targetPath + '/records/' + alternate.id
  const alternateRecord = await api('GET', alternatePath)
  const movedOffTrack = await api('PATCH', alternatePath, { revision: alternateRecord.revision, values: { channels: ['express'] } })
  assert.deepEqual((await api('GET', aggregatePath, undefined, { role: 'memberA' })).items.map(({ recordId }) => recordId), [sameProjectPeer.id])
  assert.deepEqual((await api('GET', recordPath + '/cross-space-links?' + viewQuery, undefined, { role: 'memberA' })).items, [])
  assert.equal((await api('GET', recordPath + '/cross-space-links', undefined, { role: 'memberA' })).items[0].id, latestLink.id)
  await api('PATCH', alternatePath, { revision: movedOffTrack.revision, values: { channels: ['express', 'stable'] } })
  assert.equal((await api('GET', recordPath + '/cross-space-links?' + viewQuery, undefined, { role: 'memberA' })).items[0].id, latestLink.id)
  const detailForm = await api('GET', recordPath + '/detail-form', undefined, { role: 'memberA' })
  assert.equal(detailForm.detailLayout.tabs[0].relatedViews[0].sources[1].crossSpaceFilter, undefined)
  assert.ok(detailForm.detailLayout.tabs[0].relatedViews.every(({ columns }) => columns.every(({ kind }) => kind !== 'aggregate')))
  const guard = {
    fieldId: field.id, expectedConfigRevision: detailForm.configRevision,
    expectedCrossSpaceFieldBindingsRevision: detailForm.crossSpaceFieldBindingsRevision,
  }
  assert.equal(guard.expectedCrossSpaceFieldBindingsRevision, bindings.revision)

  const cleared = await api('PUT', bindingsPath, { expectedRevision: bindings.revision, bindings: [] })
  assert.ok(cleared.revision > bindings.revision)
  await api('POST', recordsPath, { typeId: 'request', title: '过期字段映射', crossSpaceFieldValues: values,
    expectedCrossSpaceFieldBindingsRevision: bindings.revision }, { role: 'memberA', status: 409 })
  const staleAdd = await api('POST', recordPath + '/cross-space-links', {
    relationId: relation.id, targetProjectId: targetProject.id, targetRecordId: batch.id, field: guard,
  }, { role: 'memberA', status: 409 })
  assert.equal(staleAdd.code, 'stale_cross_space_field_bindings_revision')
  const staleViewAdd = await api('POST', recordPath + '/cross-space-links', {
    targetProjectId: targetProject.id, targetRecordId: batch.id, view: viewCandidates.viewGuard,
  }, { role: 'memberA', status: 409 })
  assert.equal(staleViewAdd.code, 'stale_cross_space_field_bindings_revision')
  const staleRemove = await api('DELETE', recordPath + '/cross-space-links/' + latestLink.id + '?' + new URLSearchParams(guard),
    undefined, { role: 'memberA', status: 409 })
  assert.equal(staleRemove.code, 'stale_cross_space_field_bindings_revision')
  assert.equal((await api('GET', recordPath + '/cross-space-links')).items[0].record.id, alternate.id)
  await api('PUT', bindingsPath, { expectedRevision: cleared.revision, bindings: [selectedBinding] })

  async function publishTargetType(disabled) {
    const draft = await api('GET', targetDraftPath)
    const saved = await api('PUT', targetDraftPath, {
      ...draft, types: draft.types.map(type => type.id === 'batch' ? { ...type, disabled } : type),
    })
    return api('POST', '/spaces/' + target.id + '/configuration:publish', { draftRevision: saved.revision })
  }
  async function adoptTargetType(release, key) {
    const preview = await api('GET', targetPath + '/configuration/space-releases/' + release.revision + '/preview')
    assert.deepEqual(preview.issues, [])
    assert.deepEqual(preview[key], ['batch'])
    await api('POST', targetPath + '/configuration:adopt-space-release', {
      expectedRevision: preview.projectRevision, releaseRevision: release.revision,
    })
  }

  const disabledTarget = await publishTargetType(true)
  assert.deepEqual((await api('GET', candidatesPath, undefined, { role: 'memberA' })).items.map(({ id }) => id).sort(), fixedCandidates,
    'Publication does not change the configuration adopted by the target project')
  await adoptTargetType(disabledTarget, 'disabledTypeIds')
  assert.deepEqual((await api('GET', candidatesPath, undefined, { role: 'memberA' })).items, [])
  const rejected = await api('POST', recordsPath, {
    typeId: 'request', title: '停用批次不可用于创建', crossSpaceFieldValues: values,
  }, { role: 'memberA', status: 404 })
  assert.equal(rejected.code, 'cross_space_link_not_found')
  assert.equal((await api('GET', recordsPath)).items.some(({ title }) => title === '停用批次不可用于创建'), false)

  await editor.click(fieldSection + ' button', '刷新 ' + fieldName)
  await editor.buttonByName(secondUnlink, fieldSection)
  await editor.hasText('已解除与「' + alternate.title + '」的跨空间关联。')
  assert.deepEqual((await api('GET', recordPath + '/cross-space-links')).items, [])

  const reenabledTarget = await publishTargetType(false)
  await adoptTargetType(reenabledTarget, 'reenabledTypeIds')
  await editor.click(fieldSection + ' button', '刷新 ' + fieldName)
  const destination = targetProject.name + ' · 发布批次'
  const createdTitle = '稳定发布 R7 · 从关联视图新建'
  const prepareRelatedCreate = async (title) => {
    await editor.pick('操作来源', crossSourceName, false, widget)
    await editor.click(widget + ' button', '新建并关联')
    await editor.pick('目标项目与工作项类型', destination, false, layoutDialog)
    await editor.click(layoutDialog + ' button', '填写工作项')
    await editor.field('名称', title, layoutDialog)
    await editor.pick(availability.name, '允许关联', false, layoutDialog)
    await editor.pick(channels.name, '稳定轨道', false, layoutDialog)
  }
  const rejectedCreate = '稳定发布 R7 · 过期绑定'
  await prepareRelatedCreate(rejectedCreate)
  const beforeRebind = await api('GET', bindingsPath)
  const unboundAgain = await api('PUT', bindingsPath, { expectedRevision: beforeRebind.revision, bindings: [] })
  await api('PUT', bindingsPath, { expectedRevision: unboundAgain.revision, bindings: [selectedBinding] })
  await editor.click(layoutDialog + ' button', '创建')
  await editor.hasText('跨空间关联字段绑定已变更')
  assert.ok(await editor.evaluate((scope) => [...(document.querySelector(scope)?.querySelectorAll('button') ?? [])]
    .find((button) => button.innerText.trim() === '创建')?.disabled, layoutDialog))
  assert.ok(!(await api('GET', targetPath + '/records')).items.some(({ title }) => title === rejectedCreate))
  await editor.click(layoutDialog + ' button', '刷新关联视图')
  await prepareRelatedCreate(createdTitle)
  await editor.click(layoutDialog + ' button', '创建')
  await editor.waitFor((scope, title) => document.querySelector(scope)?.innerText.includes(title), widget, createdTitle)
  const freshLink = (await api('GET', recordPath + '/cross-space-links?' + viewQuery, undefined, { role: 'memberA' })).items[0]
  assert.equal(freshLink.record.title, createdTitle)
  assert.equal(freshLink.record.projectId, targetProject.id)
  assert.equal((await api('GET', targetPath + '/records/' + freshLink.record.id + '/cross-space-links', undefined, { role: 'memberA' })).items[0].record.id, record.id)
  await editor.buttonByName('解除与 ' + createdTitle + ' 的跨空间关联', fieldSection)
  await editor.hasText('已解除与「' + createdTitle + '」的跨空间关联。')
  await editor.pick('跨空间工作项', alternate.title + ' · ' + targetProject.name, false, fieldSection)
  await editor.click(fieldSection + ' button', '添加跨空间关联')
  await editor.hasText('已添加跨空间关联。')
  assert.equal((await api('GET', recordPath + '/cross-space-links')).items[0]?.record.id, alternate.id)

  const createdLocalTitle = '在混合视图新建本地需求'
  await editor.pick('操作来源', localSourceName, false, widget)
  await editor.click(widget + ' button', '新建并关联')
  await editor.field('名称', createdLocalTitle, layoutDialog)
  await editor.pick('工作流', '研究验证', false, layoutDialog)
  await editor.click(layoutDialog + ' button', '创建')
  await editor.waitFor((scope, title) => document.querySelector(scope)?.innerText.includes(title), widget, createdLocalTitle)
  const createdLocally = (await api('GET', aggregatePath, undefined, { role: 'memberA' })).items.find(({ title }) => title === createdLocalTitle)
  assert.equal(createdLocally.projectId, requestProject.id)
  assert.deepEqual(createdLocally.sourceIds, [localSource.id])
  await editor.buttonByName('解除与 ' + sameProjectPeer.title + ' 的关联', 'section[aria-label="相关需求"]')
  await editor.waitFor((scope, removed, retained) => {
    const contents = document.querySelector(scope)?.innerText
    return contents?.includes(retained) && !contents.includes(removed)
  }, widget, sameProjectPeer.title, createdLocalTitle)

  let sameClassificationLocal
  for (let index = 1; index <= 29; index += 1) {
    const local = await api('POST', recordsPath, { typeId: 'request', workflowId: 'investigation', title: '本地分页需求 ' + index,
      ...(index === 29 ? { values: { [platform.id]: 'z-local-approved' } } : {}) })
    await api('POST', requestPath + '/links', { relationId: 'requests', sourceId: record.id, targetId: local.id })
    if (index === 29) sameClassificationLocal = local
  }

  const capabilities = await api('POST', aggregatePath + ':query', { limit: 1 }, { role: 'memberA' })
  assert.deepEqual(capabilities.items.map(({ recordId }) => recordId), [sameClassificationLocal.id])
  assert.ok(!capabilities.columns.some(({ id }) => id === crossOnly.id))
  assert.ok(capabilities.operationColumns.some(({ id }) => id === crossOnly.id))
  const sourceCapabilities = await api('POST', aggregatePath + ':query', { limit: 1 }, { role: 'memberB' })
  assert.ok(sourceCapabilities.operationColumns.some(({ id }) => id === mapped.id))
  assert.ok(!sourceCapabilities.operationColumns.some(({ id }) => id === crossOnly.id))

  const queryOperations = {
    filter: { fieldId: mapped.id, operator: 'eq', value: '允许关联' },
    sortColumnId: mapped.id, sortDirection: 'desc', groupColumnId: mapped.id,
  }
  const queryOne = (input) => api('POST', aggregatePath + ':query', { ...queryOperations, limit: 1, ...input }, { role: 'memberA' })
  const firstMatchingPage = await queryOne()
  assert.deepEqual(firstMatchingPage.items.map(({ recordId }) => recordId), [sameClassificationLocal.id])
  assert.ok(firstMatchingPage.nextCursor)
  const secondMatchingPage = await queryOne({ cursor: firstMatchingPage.nextCursor })
  assert.deepEqual(secondMatchingPage.items.map(({ recordId }) => recordId), [alternate.id])
  assert.equal(secondMatchingPage.nextCursor, undefined)
  for (const { items: [item] } of [firstMatchingPage, secondMatchingPage]) {
    assert.equal(item.displayValues?.[mapped.id], '允许关联')
    assert.ok(item.groupKey)
    assert.equal(item.groupLabel, '允许关联')
  }
  assert.equal(firstMatchingPage.items[0].groupKey, secondMatchingPage.items[0].groupKey)
  assert.equal(firstMatchingPage.items[0].values[mapped.id], 'z-local-approved')
  assert.equal(secondMatchingPage.items[0].values[mapped.id], approved)
  const ownProjectMatches = await api('POST', aggregatePath + ':query', queryOperations, { role: 'memberB' })
  assert.deepEqual(ownProjectMatches.items.map(({ recordId }) => recordId), [sameClassificationLocal.id])
  assert.equal(ownProjectMatches.nextCursor, undefined)
  const changedQuery = await api('POST', aggregatePath + ':query', {
    ...queryOperations, limit: 1, cursor: firstMatchingPage.nextCursor, sortDirection: 'asc',
  }, { role: 'memberA', status: 400 })
  assert.equal(changedQuery.code, 'invalid_cursor')

  await editor.navigate()
  await editor.pick('当前项目', requestProject.name)
  await editor.buttonByName('打开 ' + title)
  const firstRows = await editor.waitFor((scope) => {
    const section = document.querySelector(scope)
    return section?.querySelectorAll('tbody tr').length === 30 ? section.innerText : false
  }, widget)
  assert.ok(!firstRows.includes('跨空间渠道'))

  const openQuery = () => editor.click(widget + ' button', '筛选、排序与分组')
  const applyQuery = () => editor.click(layoutDialog + ' button', '应用')
  await openQuery()
  await editor.waitFor((scope) => {
    const focus = document.activeElement
    return focus instanceof HTMLInputElement && document.querySelector(scope)?.contains(focus) &&
      [...(focus.labels ?? [])].some((label) => label.textContent.trim() === '排序字段')
  }, layoutDialog)
  await editor.click(layoutDialog + ' button', '添加筛选条件')
  await editor.pick('筛选字段', mapped.name, false, layoutDialog)
  await editor.pick('运算符', '有值', false, layoutDialog)
  await editor.pick('排序字段', mapped.name, false, layoutDialog)
  await editor.pick('排序方向', '降序', false, layoutDialog)
  await applyQuery()
  await editor.waitFor((scope, lastLocalTitle) => {
    const section = document.querySelector(scope)
    const rows = [...(section?.querySelectorAll('tbody tr') ?? [])]
    return rows.length === 30 && rows[0].innerText.includes('网页端') && rows.at(-1).innerText.includes(lastLocalTitle) &&
      !section.innerText.includes('跨空间渠道')
  }, widget, sameClassificationLocal.title)

  await editor.click(widget + ' button', '加载更多关联')
  const allRows = await editor.waitFor((scope, olderCrossTitle) => {
    const section = document.querySelector(scope)
    const rows = [...(section?.querySelectorAll('tbody tr') ?? [])]
    return rows.length === 31 && rows.at(-1).innerText.includes(olderCrossTitle) ? section.innerText : false
  }, widget, alternate.title)
  assert.ok(allRows.includes('跨空间渠道') && allRows.includes(alternate.title) && allRows.includes('稳定轨道'))

  // The second page keeps the applied filter and sort. Grouping the same logical
  // column joins records with matching labels even when their source options differ.
  await openQuery()
  await editor.waitFor((scope, columnName) => {
    const values = [...(document.querySelector(scope)?.querySelectorAll('input') ?? [])].map(input => input.value)
    return values.filter((value) => value === columnName).length === 2 && values.includes('有值') && values.includes('降序')
  }, layoutDialog, mapped.name)
  await editor.pick('分组字段', mapped.name, false, layoutDialog)
  await applyQuery()
  await editor.waitFor((scope, localTitle, crossTitle) => {
    const section = document.querySelector(scope)
    let group
    const matched = []
    for (const row of section?.querySelectorAll('tbody tr') ?? []) {
      const heading = row.querySelector('th[scope="rowgroup"]')
      if (heading) group = heading.innerText.trim()
      const title = row.querySelector('button')?.innerText.trim()
      if (title === localTitle || title === crossTitle) matched.push(group)
    }
    return matched.length === 2 && matched.every((label) => label === '允许关联')
  }, widget, sameClassificationLocal.title, alternate.title)
  await editor.click(widget + ' button', '加载更多关联')
  await editor.waitFor((scope) => {
    const section = document.querySelector(scope)
    const groupHeadings = [...(section?.querySelectorAll('tbody th[scope="rowgroup"]') ?? [])].map((heading) => heading.innerText.trim())
    return section?.querySelectorAll('tbody tr button').length === 31 &&
      groupHeadings.length === 2 && groupHeadings[0] === '允许关联' && groupHeadings[1] === '网页端'
  }, widget)

  await openQuery()
  await editor.waitFor((scope, columnName) => {
    const values = [...(document.querySelector(scope)?.querySelectorAll('input') ?? [])].map(input => input.value)
    return values.filter((value) => value === columnName).length === 3 && values.includes('有值') && values.includes('降序')
  }, layoutDialog, mapped.name)
  await editor.pick('运算符', '等于', false, layoutDialog)
  await editor.field('比较值', '允许关联', layoutDialog)
  await applyQuery()
  await editor.waitFor((scope, localTitle, crossTitle) => {
    const section = document.querySelector(scope)
    const titles = [...(section?.querySelectorAll('tbody tr button') ?? [])].map((button) => button.innerText.trim())
    return titles.length === 2 && titles.includes(localTitle) && titles.includes(crossTitle)
  }, widget, sameClassificationLocal.title, alternate.title)

  await editor.click(widget + ' button', '重置查询')
  await editor.waitFor((scope, lastCreatedLocal) => {
    const section = document.querySelector(scope)
    const rows = [...(section?.querySelectorAll('tbody tr') ?? [])]
    return rows.length === 30 && rows[0].innerText.includes(lastCreatedLocal) &&
      !section.querySelector('th[scope="rowgroup"]') && !section.innerText.includes('跨空间渠道')
  }, widget, sameClassificationLocal.title)

  const siblingProject = await makeProject('跨项目交付复核', { spaceId: target.id, spaceReleaseRevision: reenabledTarget.revision })
  await api('PUT', '/projects/' + siblingProject.id + '/members/' + actors.memberA, { role: 'editor' })
  const peerBatch = await api('POST', '/projects/' + siblingProject.id + '/records', { typeId: 'batch',
    title: '稳定发布 R9 · 独立项目复核', values: { availability: approved, channels: ['stable'] } })
  const batchAttachmentPath = aggregatePath + '/sources/' + crossSource.id + ':attach'
  const { viewGuard: batchViewGuard } = await api('GET', viewCandidatesPath, undefined, { role: 'memberA' })
  const { snapshot, expectedConfigRevision, expectedCrossSpaceFieldBindingsRevision, expectedRelationRevision } = batchViewGuard
  const crossSpaceGuard = { snapshot, expectedConfigRevision, expectedCrossSpaceFieldBindingsRevision, expectedRelationRevision }
  const selectedItems = [{ projectId: targetProject.id, recordId: batch.id }, { projectId: siblingProject.id, recordId: peerBatch.id }]
  const rejectedBatch = await api('POST', batchAttachmentPath, { items: selectedItems, crossSpaceGuard }, { role: 'memberA', status: 409 })
  assert.equal(rejectedBatch.code, 'relation_limit')
  assert.deepEqual((await api('GET', recordPath + '/cross-space-links')).items.map(({ record }) => record.id), [alternate.id])
  await editor.buttonByName('解除与 ' + alternate.title + ' 的跨空间关联', fieldSection)
  await editor.hasText('已解除与「' + alternate.title + '」的跨空间关联。')

  await editor.pick('操作来源', crossSourceName, false, widget)
  await editor.click(widget + ' button', '关联已有工作项')
  await editor.field('搜索跨空间工作项', batch.title, widget)
  await editor.pick('跨空间工作项', batch.title + ' · ' + targetProject.name, false, widget)
  await editor.field('搜索跨空间工作项', peerBatch.title, widget)
  await editor.pick('跨空间工作项', peerBatch.title + ' · ' + siblingProject.name, false, widget)
  await editor.hasText('已选 2 项')
  await editor.click(widget + ' button', '添加跨空间关联')
  await editor.buttonByName('解除与 ' + peerBatch.title + ' 的跨空间关联', fieldSection)
  assert.deepEqual(new Set((await api('GET', recordPath + '/cross-space-links')).items.map(({ record }) => record.id)), new Set([batch.id, peerBatch.id]))
  const repeatedBatch = await api('POST', batchAttachmentPath, { items: selectedItems, crossSpaceGuard }, { role: 'memberA' })
  assert.deepEqual(repeatedBatch.items.map(({ projectId, recordId }) => ({ projectId, recordId })), selectedItems)

  await editor.buttonByName('解除与 ' + batch.title + ' 的跨空间关联', fieldSection)
  await editor.hasText('已解除与「' + batch.title + '」的跨空间关联。')
  const adjustmentWidget = `section[aria-label="${secondaryViewName}"]`
  await editor.pick('操作来源', secondaryCrossSource, false, adjustmentWidget)
  await editor.click(adjustmentWidget + ' button', '关联已有工作项')
  await editor.click(adjustmentWidget + ' button', '按 ID 添加')
  await editor.field('目标项目 ID', targetProject.id, adjustmentWidget)
  await editor.field('工作项 ID', batch.id, adjustmentWidget)
  await editor.click(adjustmentWidget + ' button', '加入已选')
  await editor.click(adjustmentWidget + ' button', '预览关联变更')
  await editor.waitFor((scope, title) => {
    const contents = document.querySelector(scope + ' [aria-label="字段变更预览"]')?.innerText
    return contents?.includes(title) && contents.includes('稳定轨道') && contents.includes('加急轨道')
  }, adjustmentWidget, batch.title)
  assert.deepEqual((await api('GET', batchPath)).values.channels, ['stable'])
  assert.deepEqual((await api('GET', recordPath + '/cross-space-links')).items.map(({ record }) => record.id), [peerBatch.id])
  await editor.click(adjustmentWidget + ' button', '确认变更并关联')
  await editor.buttonByName('解除与 ' + batch.title + ' 的跨空间关联', fieldSection)
  assert.deepEqual((await api('GET', batchPath)).values.channels, ['stable', 'express'])

  await api('POST', grantPath + ':revoke', { expectedRevision: relation.revision }, { role: 'memberA' })
  assert.deepEqual((await api('GET', recordPath + '/cross-space-links')).items, [])
  assert.equal((await api('GET', formPath, undefined, { role: 'memberA' })).crossSpaceFields[0].relationId, undefined)
  admin.assertHealthy()
  editor.assertHealthy()
  console.log('cross-space fields: reusable aggregates, multi-project batch attach, and previewed peer field adjustment')
}
