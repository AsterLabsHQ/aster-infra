import assert from 'node:assert/strict'
import { publishProjectDefinition, startPilot } from './harness.mjs'

const businessTabs = '[aria-label="模板业务定义"] [role="tab"]'
const fieldName = '报价明细'
const typeName = '采购报价'
const groupScope = index => `[aria-label="${fieldName} 第 ${index} 组"]`

const pilot = await startPilot('compound-fields')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ suffix, actors, api, page }) {
  const spaceName = `采购空间 ${suffix}`
  const templateName = `采购报价模板 ${suffix}`
  const projectName = `采购项目 ${suffix}`
  const groupName = `报价组 ${suffix}`
  const title = `机房设备报价 ${suffix}`
  const permitted = actors.memberA
  const observer = actors.memberB
  const group = await api('POST', '/tenant/permission-groups', { name: groupName, memberIds: [permitted] })

  const admin = await page('admin')
  await admin.navigate()
  await admin.click('aside button', '项目模板')
  await admin.click('button', '新建空间')
  await admin.field('空间名称', spaceName)
  await admin.click('button', '创建空间')
  await admin.hasText(`${spaceName}的项目模板`)
  const space = (await api('GET', '/spaces')).items.find(item => item.name === spaceName)
  assert.ok(space)
  for (const memberId of [permitted, observer]) {
    await api('PUT', `/spaces/${space.id}/members/${memberId}`, { role: 'member' })
  }

  await admin.click('button', '新建模板')
  await admin.field('模板名称', templateName)
  await admin.click('button', '创建模板草稿')
  await admin.hasText(`编辑模板草稿 · ${templateName}`)
  await admin.click('button', '添加工作项类型')
  await admin.field('工作项类型名称', typeName)
  await admin.click(businessTabs, '字段管理')
  await admin.click('button', '添加字段')
  await admin.field('字段名称', fieldName)
  await admin.pick('字段类型', '复合字段')
  await admin.pick('显示样式', '表单')

  for (const [index, [name, childType, required]] of [
    ['报价项目', '文本', true], ['数量', '数字', true], ['已核验', '开关', false], ['记录人', '人员（单选）', false],
    ['备注', '文本', false], ['分组标签', '标签', false],
  ].entries()) {
    await admin.click('button', '添加子字段')
    await admin.field('子字段名称', name)
    if (childType !== '文本') await admin.pick('子字段类型', childType)
    if (required) {
      await admin.waitFor(index => {
        const controls = [...document.querySelectorAll('input[type="checkbox"]')].filter(input =>
          input.getClientRects().length && [...(input.labels ?? [])].some(label => label.innerText.trim() === '必填子字段'))
        const input = controls[index]
        if (!input) return false
        if (!input.checked) input.click()
        return input.checked
      }, index)
    }
  }

  await admin.click(businessTabs, '工作项类型')
  await admin.click('button.config-type', typeName)
  await admin.pick('使用的空间字段', fieldName)
  await admin.click('label', `${fieldName}必填`)
  await admin.pick(`${fieldName}的读取权限组`, groupName)
  await admin.pick(`${fieldName}的写入权限组`, groupName)
  await admin.click(businessTabs, '角色管理')
  await admin.click('button', '添加工作项角色')
  await admin.field('工作项角色名称', '报价审核人')
  await admin.click(businessTabs, '工作项类型')
  await admin.click('button.config-type', typeName)
  await admin.pick('可用角色', '报价审核人')
  await admin.click(businessTabs, '表单管理')
  await admin.click('button', '添加表单')
  await admin.field('表单名称', '报价验收表单')
  await admin.pick('使用场景', '流转')
  await admin.pick('表单字段', fieldName)
  await admin.click('label', `${fieldName}必填`)
  await admin.click(businessTabs, '工作流管理')
  await admin.click('button', '添加工作流')
  await admin.field('工作流名称', '报价验收流程')
  await admin.pick('流程类型', '节点流程')
  await admin.field('节点名称', '验收报价')
  await admin.pick('负责人角色', '报价审核人')
  await admin.pick('节点表单', '报价验收表单')
  await admin.click(businessTabs, '工作项类型')
  await admin.click('button.config-type', typeName)
  await admin.pick('可用工作流', '报价验收流程')
  await admin.click('button', '保存草稿')
  await admin.hasText('已保存草稿修订')
  const template = (await api('GET', '/templates/drafts')).items.find(item => item.name === templateName)
  assert.ok(template)
  const draftPath = `/templates/${template.id}/draft`
  const draft = await api('GET', draftPath)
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
  for (const memberKey of [permitted, observer]) {
    await api('PUT', `${projectPath}/members/${memberKey}`, { role: 'editor' })
  }

  const browser = await page('memberA')
  await browser.navigate()
  await browser.pick('当前项目', projectName)
  await browser.click('button', '新建工作项')
  await browser.pick('工作项类型', typeName, false, '[role="dialog"]')
  await browser.field('名称', title, '[role="dialog"]')

  for (const [index, [item, amount, checked]] of [['配线架', '0', '否'], ['交换机', '12', '是']].entries()) {
    const scope = groupScope(index + 1)
    await browser.click('[role="dialog"] button', '添加一组')
    await browser.field('报价项目', item, scope)
    await browser.field('数量', amount, scope)
    await browser.pick('已核验', checked, false, scope)
    if (index === 0) await browser.pick('记录人', '评审成员乙', false, scope)
  }
  await browser.click('[role="dialog"] button', '创建')
  await browser.buttonByName(`打开 ${title}`)
  const readAll = async role => (await api('GET', `${projectPath}/records`, undefined, { role })).items
  const initial = (await readAll('memberA')).find(record => record.title === title)
  assert.ok(initial)
  assert.deepEqual(initial.values[field.id], [
    { [itemId]: '配线架', [amountId]: 0, [checkedId]: false, [memberId]: observer },
    { [itemId]: '交换机', [amountId]: 12, [checkedId]: true },
  ])
  await browser.field('数量', '18', groupScope(2))
  await browser.click('button', '保存变更')
  const recordPath = `${projectPath}/records/${initial.id}`
  await browser.waitFor(() => [...document.querySelectorAll('button')].some(button =>
    button.getClientRects().length && button.innerText.trim() === '保存变更' && button.disabled && !button.hasAttribute('data-loading')))
  const updated = await api('GET', recordPath, undefined, { role: 'memberA' })
  assert.equal(updated.values[field.id][1][amountId], 18)

  await api('PATCH', recordPath, { revision: updated.revision, values: { [field.id]: [{ [itemId]: '只有文本' }] } }, { role: 'memberA', status: 400 })
  await api('PATCH', recordPath, { revision: updated.revision, values: { [field.id]: [{ [itemId]: '外部人员', [amountId]: 1, [memberId]: 'not-in-project' }] } }, { role: 'memberA', status: 400 })
  const duplicate = await browser.evaluate(async (path, revision, fieldId, itemId, amountId) => {
    const body = `{"revision":${revision},"values":{${JSON.stringify(fieldId)}:[{${JSON.stringify(itemId)}:"重复",${JSON.stringify(itemId)}:"重复二",${JSON.stringify(amountId)}:3}]}}`
    return (await fetch('/open/v1' + path, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body })).status
  }, recordPath, updated.revision, field.id, itemId, amountId)
  assert.equal(duplicate, 400)
  assert.deepEqual(await api('GET', recordPath, undefined, { role: 'memberA' }), updated)

  const schema = await api('GET', `${projectPath}/record-schema`, undefined, { role: 'memberA' })
  assert.deepEqual(schema.types.find(kind => kind.id === typeId).fields[0].children, field.children)
  const observerItem = await api('GET', recordPath, undefined, { role: 'memberB' })
  assert.equal(observerItem.title, title)
  assert.equal(observerItem.values?.[field.id], undefined)
  const observerSchema = await api('GET', `${projectPath}/record-schema`, undefined, { role: 'memberB' })
  assert.ok(!observerSchema.types.find(kind => kind.id === typeId).fields.some(candidate => candidate.id === field.id))
  await api('PATCH', recordPath, { revision: updated.revision, values: {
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
  await browser.navigate('/?precision=compound')
  await browser.pick('当前项目', projectName)
  await browser.buttonByName(`打开 ${title}`)
  await browser.field('报价项目', '配线架已复核', groupScope(1))
  await browser.click('button', '保存变更')
  await browser.waitFor(async (path, previous) => {
    const response = await fetch('/open/v1' + path)
    return response.ok && (await response.json()).revision > previous
  }, recordPath, highPrecision.revision)
  const rawRecord = await browser.evaluate(async path => (await fetch('/open/v1' + path)).text(), recordPath)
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
    revision: JSON.parse(rawRecord).revision, roleAssignments: { [definition.roles[0].id]: [permitted] },
    values: { [field.id]: [{ ...firstRow, [amountId]: JSON.rawJSON(exactAmount), [newerChild.id]: '待采购' }, secondRow] },
  })
  assert.equal(latest.values[field.id][0][newerChild.id], '待采购')
  await browser.navigate('/?precision=pinned')
  await browser.pick('当前项目', projectName)
  await browser.buttonByName(`打开 ${title}`)
  await browser.click('label', '节点流程')
  await browser.buttonByName('确认节点 验收报价')
  await browser.field('备注', '旧版审批意见', `.mantine-Modal-content[role="dialog"] ${groupScope(1)}`)
  await browser.click('button', '提交确认')
  await browser.waitFor(async path => {
    const response = await fetch('/open/v1' + path + '/node-flow')
    return response.ok && (await response.json()).state === 'completed'
  }, recordPath)
  const afterApproval = await api('GET', recordPath, undefined, { role: 'memberA' })
  assert.equal(afterApproval.values[field.id][0][newerChild.id], '待采购')
  assert.equal(afterApproval.values[field.id][0][noteId], '')
  const history = await api('GET', `${recordPath}/history`, undefined, { role: 'memberA' })
  assert.ok(history.items.some(entry => entry.changes?.some(change =>
    change.fieldId === field.id && change.after?.[0]?.[noteId] === '旧版审批意见')))

  admin.assertHealthy()
  browser.assertHealthy()
  console.log('compound fields: verified ordered edits, exact sibling decimals, false and zero, parent permissions, and historical-node submission preserving newer data')
}
