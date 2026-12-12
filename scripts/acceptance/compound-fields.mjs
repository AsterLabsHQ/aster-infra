import assert from 'node:assert/strict'
import { submitNode, createProject, publishProjectDefinition, publishTemplate, startPilot } from './harness.mjs'

await run(await startPilot('compound-fields'))

async function run({ suffix, actors, api }) {
  const spaceName = `采购空间 ${suffix}`
  const templateName = `采购报价模板 ${suffix}`
  const projectName = `采购项目 ${suffix}`
  const groupName = `报价组 ${suffix}`
  const title = `机房设备报价 ${suffix}`
  const permitted = actors.memberA
  const observer = actors.memberB
  const group = await api('POST', '/tenant/permission-groups', { name: groupName, memberIds: [permitted] })

  const space = await api('POST', '/spaces', { name: spaceName })
  const listedSpace = (await api('GET', '/spaces')).items.find(item => item.name === spaceName)
  assert.equal(listedSpace?.id, space.id)
  for (const memberId of [permitted, observer]) {
    await api('PUT', `/spaces/${space.id}/members/${memberId}`, { role: 'member' })
  }
  const template = await api('POST', '/templates', { spaceId: space.id, name: templateName, draftOnly: true })
  const listedTemplate = (await api('GET', '/templates/drafts')).items.find(item => item.name === templateName)
  assert.equal(listedTemplate?.id, template.id)
  const draftPath = '/templates/' + template.id + '/draft'
  const blank = await api('GET', draftPath)
  const draft = await api('PUT', draftPath, {
    draftRevision: blank.draftRevision, name: templateName,
    definition: {
      ...blank.definition,
      types: [{ id: 'quote', key: 'quote', name: '采购报价', roleIds: ['reviewer'], workflowIds: ['flow'],
        defaultWorkflowId: 'flow', fieldBindings: [
          { fieldId: 'lines', required: true, readGroupIds: [group.id], writeGroupIds: [group.id] },
        ] }],
      fields: [{ id: 'lines', key: 'lines', name: '报价明细', kind: 'compound', compoundLayout: 'form', children: [
        { id: 'item', name: '报价项目', kind: 'text', required: true },
        { id: 'amount', name: '数量', kind: 'number', required: true },
        { id: 'checked', name: '已核验', kind: 'boolean' }, { id: 'member', name: '记录人', kind: 'member' },
        { id: 'note', name: '备注', kind: 'text' }, { id: 'tags', name: '分组标签', kind: 'tags' },
      ] }],
      roles: [{ id: 'reviewer', key: 'reviewer', name: '报价审核人' }],
      forms: [{ id: 'approval', key: 'approval', name: '报价验收表单', typeId: 'quote', context: 'transition',
        fields: [{ fieldId: 'lines', required: true }] }],
      workflows: [{ id: 'flow', key: 'flow', name: '报价验收流程', initialStatusId: 'new', transitions: [],
        statuses: [{ id: 'new', name: '新建', category: 'todo' }, { id: 'active', name: '审核中', category: 'in_progress' },
          { id: 'done', name: '已完成', category: 'done' }],
        nodeFlow: { startNodeId: 'check', inProgressStatusId: 'active', completedStatusId: 'done', edges: [],
          nodes: [{ id: 'check', name: '验收报价', roleIds: ['reviewer'], completion: 'any', formId: 'approval' }] },
      }],
    },
  })
  const definition = draft.definition
  const [field] = definition.fields
  const [{ id: itemId }, { id: amountId }, { id: checkedId }, { id: memberId }, { id: noteId }, { id: tagsId }] = field.children
  const [{ id: typeId, fieldBindings: [binding] }] = definition.types
  assert.equal(field.kind, 'compound')
  assert.equal(field.compoundLayout, 'form')
  assert.deepEqual(field.children.map(child => [child.name, child.kind, !!child.required]), [
    ['报价项目', 'text', true], ['数量', 'number', true], ['已核验', 'boolean', false], ['记录人', 'member', false],
    ['备注', 'text', false], ['分组标签', 'tags', false],
  ])
  assert.equal(binding.required, true)
  assert.deepEqual(binding.readGroupIds, [group.id])
  assert.deepEqual(binding.writeGroupIds, [group.id])

  await publishTemplate(api, draftPath, draft.draftRevision)
  const project = await createProject(api, { name: projectName, spaceId: space.id, templateId: template.id, templateRevision: 1 })
  const projectPath = `/projects/${project.id}`
  for (const memberKey of [permitted, observer]) {
    await api('PUT', `${projectPath}/members/${memberKey}`, { role: 'editor' })
  }

  const editor = { role: 'memberA' }
  await api('POST', projectPath + '/records', { typeId, title, values: { lines: [
    { item: '配线架', amount: 0, checked: false, member: observer },
    { item: '交换机', amount: 12, checked: true },
  ] } }, editor)
  const readAll = async role => (await api('GET', `${projectPath}/records`, undefined, { role })).items
  const initial = (await readAll('memberA')).find(record => record.title === title)
  assert.ok(initial)
  assert.deepEqual(initial.values[field.id], [
    { [itemId]: '配线架', [amountId]: 0, [checkedId]: false, [memberId]: observer },
    { [itemId]: '交换机', [amountId]: 12, [checkedId]: true },
  ])
  const recordPath = `${projectPath}/records/${initial.id}`
  const [first, second] = initial.values[field.id]
  await api('PATCH', recordPath, { revision: initial.revision, values: { lines: [first, { ...second, amount: 18 }] } }, editor)
  const updated = await api('GET', recordPath, undefined, { role: 'memberA' })
  assert.equal(updated.values[field.id][1][amountId], 18)

  await api('PATCH', recordPath, { revision: updated.revision, values: { [field.id]: [{ [itemId]: '只有文本' }] } }, { role: 'memberA', status: 400 })
  await api('PATCH', recordPath, { revision: updated.revision, values: { [field.id]: [{ [itemId]: '外部人员', [amountId]: 1, [memberId]: 'not-in-project' }] } }, { role: 'memberA', status: 400 })
  const duplicate = `{"revision":${JSON.stringify(updated.revision)},"values":{"lines":[{"item":"重复","item":"重复二","amount":3}]}}`
  await api('PATCH', recordPath, duplicate, { ...editor, rawBody: true, status: 400 })
  assert.deepEqual(await api('GET', recordPath, undefined, { role: 'memberA' }), updated)

  const schema = await api('GET', `${projectPath}/record-schema`, undefined, { role: 'memberA' })
  assert.deepEqual(schema.types.find(kind => kind.id === typeId).fields[0].children, field.children)
  const observerItem = await api('GET', recordPath, undefined, { role: 'memberB' })
  assert.equal(observerItem.title, title)
  assert.equal(observerItem.values?.[field.id], undefined)
  const observerSchema = await api('GET', `${projectPath}/record-schema`, undefined, { role: 'memberB' })
  assert.ok(!observerSchema.types.find(kind => kind.id === typeId).fields.some(candidate => candidate.id === field.id))
  await api('PATCH', recordPath, { revision: observerItem.revision, values: {
    [field.id]: [{ [itemId]: '越权修改尝试', [amountId]: 999 }],
  } }, { role: 'memberB', status: 403 })
  const permittedHistory = await api('GET', `${recordPath}/history`, undefined, { role: 'memberA' })
  assert.ok(permittedHistory.items.some(entry => entry.changes?.some(change => change.fieldId === field.id &&
    change.after?.[1]?.[amountId] === 18)))
  const observerHistory = await api('GET', `${recordPath}/history`, undefined, { role: 'memberB' })
  assert.ok(observerHistory.items.every(entry => !entry.changes?.some(change => change.fieldId === field.id)))

  const exactAmount = '9007199254740991.00003'
  const highPrecision = await api('PATCH', recordPath, { revision: updated.revision, values: {
    [field.id]: [
      { ...updated.values[field.id][0], [amountId]: JSON.rawJSON(exactAmount), [noteId]: '', [tagsId]: [] },
      { ...updated.values[field.id][1], [noteId]: '  ' },
    ],
  } }, { role: 'memberA' })
  const [precise, sibling] = highPrecision.values[field.id]
  await api('PATCH', recordPath, { revision: highPrecision.revision, values: { lines: [
    { ...precise, amount: JSON.rawJSON(exactAmount), item: '配线架已复核' }, sibling,
  ] } }, editor)
  const rawRecord = await api('GET', recordPath, undefined, { ...editor, raw: true })
  assert.ok(rawRecord.includes(exactAmount), `Editing a sibling rounded the precise number: ${rawRecord}`)
  const [firstRow, secondRow] = JSON.parse(rawRecord).values[field.id]
  assert.equal(firstRow[itemId], '配线架已复核')
  assert.equal(firstRow[noteId], '')
  assert.deepEqual(firstRow[tagsId], [])
  assert.equal(secondRow[noteId], '  ')

  const newerChild = { id: 'procurement-stage', name: '采购阶段', kind: 'text' }
  const nextDraft = await api('PUT', draftPath, {
    draftRevision: draft.draftRevision, name: templateName,
    definition: { ...definition, fields: [{ ...field, children: [...field.children, newerChild] }] },
  })
  const nextRelease = await api('POST', draftPath + ':publish', { draftRevision: nextDraft.draftRevision })
  assert.equal(nextRelease.revision, 2)
  await publishProjectDefinition(api, projectPath, nextRelease.definition)
  const latest = await api('PATCH', recordPath, {
    revision: (await api('GET', recordPath)).revision, roleAssignments: { [definition.roles[0].id]: [permitted] },
    values: { [field.id]: [{ ...firstRow, [amountId]: JSON.rawJSON(exactAmount), [newerChild.id]: '待采购' }, secondRow] },
  })
  assert.equal(latest.values[field.id][0][newerChild.id], '待采购')
  const flow = await submitNode(api, recordPath, 'check', { ...editor,
    values: { lines: [{ ...firstRow, amount: JSON.rawJSON(exactAmount), note: '旧版审批意见' }, secondRow] },
  })
  assert.equal(flow.state, 'completed')
  const afterApproval = await api('GET', recordPath, undefined, { role: 'memberA' })
  assert.equal(afterApproval.values[field.id][0][newerChild.id], '待采购')
  assert.equal(afterApproval.values[field.id][0][noteId], '')
  const history = await api('GET', `${recordPath}/history`, undefined, { role: 'memberA' })
  assert.ok(history.items.some(entry => entry.changes?.some(change =>
    change.fieldId === field.id && change.after?.[0]?.[noteId] === '旧版审批意见')))

  console.log('compound fields: verified ordered edits, exact sibling decimals, false and zero, parent permissions, and historical-node submission preserving newer data')
}
