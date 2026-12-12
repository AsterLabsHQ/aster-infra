import assert from 'node:assert/strict'
import { publishTemplate, startPilot } from './harness.mjs'
import { createFromTemplate } from './business-helpers.mjs'

await run(await startPilot('conditional-task-templates'))

async function run({ suffix, api, actors }) {
  const space = await api('POST', '/spaces', { name: `工序规则空间 ${suffix}` })
  const selectorGroup = await api('POST', '/tenant/permission-groups', { name: `工序条件读取组 ${suffix}`, memberIds: [actors.memberB] })
  const templateName = `资产分类工序 ${suffix}`
  const template = await api('POST', '/templates', {
    spaceId: space.id, name: templateName, draftOnly: true,
  })
  const templatePath = `/templates/${template.id}`
  const draftPath = `${templatePath}/draft`
  const blank = await api('GET', draftPath)
  const makeType = (id, name, extra = {}) => ({
    id, key: id, name, workflowIds: ['production'], defaultWorkflowId: 'production', fieldBindings: [], roleIds: [], ...extra,
  })
  const makePack = (id, name, items, extra = {}) => ({ id, name, parentTypeId: 'asset', items, ...extra })
  const makeItem = (id, title, typeId, extra = {}) => ({ id, title, typeId, ...extra })
  await api('PUT', draftPath, {
    draftRevision: blank.draftRevision, name: templateName,
    definition: {
      ...blank.definition,
      types: [
        makeType('asset', '资产', { fieldBindings: [{ fieldId: 'category', defaultValue: 'character' }], roleIds: ['maker'] }),
        makeType('limited-asset', '受限资产', { fieldBindings: [{ fieldId: 'category', defaultValue: 'prop', readGroupIds: [selectorGroup.id] }] }),
        makeType('model', '建模任务', { isTask: true }),
        makeType('rig', '绑定任务', { isTask: true }),
        makeType('finish', '道具任务', { isTask: true }),
      ],
      fields: [{ id: 'category', key: 'category', name: '资产分类', kind: 'select', options: [
        { id: 'character', label: '角色' }, { id: 'prop', label: '道具' }, { id: 'other', label: '其他' },
      ] }],
      roles: [{ id: 'maker', key: 'maker', name: '制作负责人' }],
      workflows: [{ id: 'production', key: 'production', name: '制作流程', initialStatusId: 'todo',
        statuses: [{ id: 'todo', name: '待开始', category: 'todo' }], transitions: [] }],
    },
    taskTemplates: [
      makePack('character-pack', '角色制作工序', [
        makeItem('model-step', '角色建模', 'model', { assigneeRoleId: 'maker' }),
        makeItem('rig-step', '角色绑定', 'rig', { dependsOn: ['model-step'] }),
      ], { createCondition: { fieldId: 'category', optionId: 'character', priority: 10 } }),
      makePack('prop-pack', '道具制作工序', [makeItem('finish-step', '道具交付', 'finish')], {
        createCondition: { fieldId: 'category', optionId: 'prop', priority: 20 },
      }),
      makePack('fallback', '通用工序', [makeItem('inspect-step', '通用质检', 'finish')], { defaultOnCreate: true }),
      makePack('limited-pack', '受限道具工序', [makeItem('limited-step', '受限道具交付', 'finish')], {
        parentTypeId: 'limited-asset', createCondition: { fieldId: 'category', optionId: 'prop', priority: 10 },
      }),
    ],
  })

  const authored = await api('GET', draftPath)
  assert.deepEqual(authored.configuration.taskTemplates.map(pack => pack.createCondition), [
    { fieldId: 'category', optionId: 'character', priority: 10 },
    { fieldId: 'category', optionId: 'prop', priority: 20 },
    undefined,
    { fieldId: 'category', optionId: 'prop', priority: 10 },
  ])
  const release = await publishTemplate(api, draftPath, authored.draftRevision)
  assert.equal(release.revision, 1)
  const project = await createFromTemplate(api, {
    name: '分类工序项目 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: release.revision,
  })
  const path = `/projects/${project.id}`
  assert.deepEqual((await api('GET', `${path}/configuration`)).taskTemplates.map(pack => pack.createCondition),
    authored.configuration.taskTemplates.map(pack => pack.createCondition))

  await api('PUT', `/spaces/${space.id}/members/${actors.memberA}`, { role: 'member' })
  await api('PUT', `${path}/members/${actors.memberA}`, { role: 'editor' })
  const editor = { role: 'memberA' }
  await api('POST', path + '/records', {
    typeId: 'asset', title: '道具 · 油灯', values: { category: 'prop' }, taskTemplate: { expectedTemplateId: 'prop-pack' },
  }, editor)
  const records = async () => (await api('POST', `${path}/records:query`, {})).items
  const afterProp = await records()
  const prop = afterProp.find(record => record.title === '道具 · 油灯')
  const propTask = afterProp.find(record => record.title === '道具交付')
  assert.ok(prop && propTask)
  assert.deepEqual(afterProp.map(item => item.title).sort(), ['道具 · 油灯', '道具交付'].sort())
  assert.equal((await api('GET', `${path}/records/${propTask.id}`)).ownerId, prop.id)

  const readLimited = async () => (await api('GET', path + '/task-templates', undefined, editor)).items.find(pack => pack.id === 'limited-pack')
  assert.equal((await readLimited()).createCondition, undefined)
  const limitedInput = { typeId: 'limited-asset', title: '权限变化的道具' }
  await api('PUT', `/tenant/permission-groups/${selectorGroup.id}`, {
    name: selectorGroup.name, revision: selectorGroup.revision, active: true, memberIds: [actors.memberA, actors.memberB],
  })
  const denied = await api('POST', path + '/records', {
    ...limitedInput, taskTemplate: { expectedTemplateId: '' },
  }, { ...editor, status: 409 })
  assert.equal(denied.code, 'stale_task_template_selection')
  assert.deepEqual(await records(), afterProp)
  assert.equal((await readLimited()).createCondition.optionId, 'prop')
  await api('POST', path + '/records', { ...limitedInput, taskTemplate: { expectedTemplateId: 'limited-pack' } }, editor)
  const afterGrant = await records()
  const limited = afterGrant.find(record => record.title === '权限变化的道具')
  const limitedTask = afterGrant.find(record => record.title === '受限道具交付')
  assert.ok(limited && limitedTask)
  assert.equal((await api('GET', `${path}/records/${limitedTask.id}`)).ownerId, limited.id)

  const parentInput = { typeId: 'asset', title: '角色 · 许墨', roleAssignments: { maker: [actors.memberA] } }
  const key = `classified-${suffix}`
  const makeCharacter = () => api('POST', `${path}/records`, parentInput, { headers: { 'Idempotency-Key': key } })
  const character = await makeCharacter()
  assert.equal(character.taskTemplateApplication.templateId, 'character-pack')
  assert.deepEqual((await makeCharacter()).taskTemplateApplication, character.taskTemplateApplication)
  const [model, rig] = await Promise.all(character.taskTemplateApplication.taskIds.map(id => api('GET', `${path}/records/${id}`)))
  assert.equal(model.ownerId, character.id)
  assert.deepEqual(model.assigneeIds, [actors.memberA])
  assert.deepEqual(rig.predecessorIds, [model.id])
  const fallback = await api('POST', `${path}/records`, { typeId: 'asset', title: '通用资产', values: { category: 'other' } })
  assert.equal(fallback.taskTemplateApplication.templateId, 'fallback')
  const explicit = await api('POST', `${path}/records`, {
    typeId: 'asset', title: '手动选通用', values: { category: 'prop' }, taskTemplate: { id: 'fallback' },
  })
  assert.equal(explicit.taskTemplateApplication.templateId, 'fallback')
  const skipped = await api('POST', `${path}/records`, {
    typeId: 'asset', title: '跳过工序', values: { category: 'prop' }, taskTemplate: { skip: true },
  })
  assert.equal(skipped.taskTemplateApplication, undefined)
  const beforeConflict = await records()
  const stale = await api('POST', `${path}/records`, {
    typeId: 'asset', title: '拒绝错误预览', values: { category: 'prop' }, taskTemplate: { expectedTemplateId: 'character-pack' },
  }, { status: 409 })
  assert.equal(stale.code, 'stale_task_template_selection')
  assert.deepEqual(await records(), beforeConflict)

  const edited = await api('PUT', draftPath, {
    draftRevision: authored.draftRevision, name: templateName,
    taskTemplates: authored.configuration.taskTemplates.map(pack => pack.id === 'prop-pack'
      ? { ...pack, createCondition: { ...pack.createCondition, optionId: 'other' } }
      : pack),
  })
  const updated = await publishTemplate(api, draftPath, edited.draftRevision)
  assert.equal(updated.revision, 2)
  const input = { name: `新版分类工序 ${suffix}`, spaceId: space.id, templateId: template.id, templateRevision: 2 }
  const newProject = await createFromTemplate(api, input)
  const sameAsset = { typeId: 'asset', title: '跨版本的道具', values: { category: 'prop' } }
  const [oldRule, newRule] = await Promise.all([
    api('POST', `${path}/records`, sameAsset),
    api('POST', `/projects/${newProject.id}/records`, sameAsset),
  ])
  assert.equal(oldRule.taskTemplateApplication.templateId, 'prop-pack')
  assert.equal(newRule.taskTemplateApplication.templateId, 'fallback')
  console.log('conditional task templates: authored and published field rules, checked rule selection, permission changes, inheritance, fallback, explicit selection, skip, rollback, idempotency and pinned releases')
}
