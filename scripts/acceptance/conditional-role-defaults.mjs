import assert from 'node:assert/strict'
import { startPilot } from './harness.mjs'

const dialog = '[role="dialog"]'
const businessTabs = '[aria-label="模板业务定义"] [role="tab"]'
const pilot = await startPilot('conditional-role-defaults')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ suffix, actors, api, page }) {
  const admin = await page('admin')
  const spaceName = '人员规则空间 ' + suffix
  const templateName = '跨团队需求受理 ' + suffix
  const projectName = '第一团队 ' + suffix
  await admin.navigate()
  await admin.click('aside button', '项目模板')
  await admin.click('button', '新建空间')
  await admin.field('空间名称', spaceName)
  await admin.click('button', '创建空间')
  await admin.hasText(spaceName + '的项目模板')
  await admin.click('button', '新建模板')
  await admin.field('模板名称', templateName)
  await admin.click('button', '创建模板草稿')
  await admin.hasText('编辑模板草稿 · ' + templateName)
  const space = (await api('GET', '/spaces')).items.find(({ name }) => name === spaceName)
  const template = (await api('GET', '/templates/drafts')).items.find(({ name }) => name === templateName)
  assert.ok(space && template?.id)
  const draftPath = '/templates/' + template.id + '/draft'
  const blank = await api('GET', draftPath)
  assert.deepEqual(blank.definition.types, [])
  assert.deepEqual(blank.definition.roles, [])
  await api('PUT', draftPath, {
    name: templateName, draftRevision: blank.draftRevision,
    definition: {
      ...blank.definition,
      fields: [{
        id: 'category', key: 'category', name: '业务类别', kind: 'select',
        options: [{ id: 'payments', label: '支付' }, { id: 'general', label: '通用' }],
      }],
      roles: [{ id: 'reviewer', key: 'reviewer', name: '业务评审人' }],
      types: [{
        id: 'request', key: 'request', name: '需求', workflowIds: ['intake'], defaultWorkflowId: 'intake',
        fieldBindings: [{ fieldId: 'category', defaultValue: 'general' }], roleIds: ['reviewer'], createFormId: 'request-create',
      }],
      workflows: [{
        id: 'intake', key: 'intake', name: '需求受理', initialStatusId: 'triage',
        statuses: [{ id: 'triage', name: '待确认', category: 'todo' }], transitions: [],
      }],
      forms: [{
        id: 'request-create', key: 'request-create', name: '创建需求', typeId: 'request', context: 'create',
        fields: [{ fieldId: 'category' }], requiredRoleIds: ['reviewer'],
      }],
    },
  })

  await admin.navigate()
  await admin.click('aside button', '项目模板')
  await admin.pick('当前空间', spaceName)
  await admin.buttonByName('编辑草稿 ' + templateName)
  await admin.click(businessTabs, '工作项类型')
  await admin.click('button.config-type', '需求')
  await addRule(admin, 1, 'payments-review', '支付')
  await addRule(admin, 2, 'general-review')
  await admin.click('button', '保存草稿')
  await admin.hasText('已保存草稿修订')
  const authored = await api('GET', draftPath)
  assert.deepEqual(authored.definition.types[0].roleDefaultRules.map(({ id, ...rule }) => rule), [
    { roleId: 'reviewer', bindingKey: 'payments-review', conditions: [{ fieldId: 'category', equals: 'payments' }] },
    { roleId: 'reviewer', bindingKey: 'general-review' },
  ])
  await admin.click('button', '发布预检')
  await admin.hasText('发布预检通过')
  await admin.click('button', '发布模板')
  await admin.click('button', '确认发布')
  await admin.hasText('已发布「' + templateName + '」版本 1')
  await admin.click('button', '按此版本新建项目')
  await admin.field('项目名称', projectName)
  await admin.click('button', '建项预检')
  await admin.hasText('预检通过，可以创建项目。')
  await admin.hasText('general-review、payments-review')
  await admin.click('button', '创建项目')
  await admin.waitFor(name => [...document.querySelectorAll('input')].some(input => input.value === name &&
    [...(input.labels ?? [])].some(label => label.innerText.trim() === '当前项目')), projectName)
  const project = (await api('GET', '/projects')).items.find(({ name }) => name === projectName)
  assert.equal(project?.templateRevision, 1)
  const projectPath = '/projects/' + project.id
  const bindingPath = projectPath + '/role-default-bindings'
  const snapshot = ({ revision, keys, bindings }) => ({ revision, keys, bindings })
  assert.deepEqual(snapshot(await api('GET', bindingPath)), {
    revision: 0, keys: ['general-review', 'payments-review'], bindings: [],
  })
  await api('PUT', projectPath + '/members/' + actors.memberA, { role: 'editor' })
  await api('PUT', projectPath + '/members/' + actors.memberB, { role: 'editor' })
  await api('GET', bindingPath, undefined, { role: 'memberA', status: 403 })
  await admin.navigate()
  await admin.pick('当前项目', projectName)
  await admin.click('aside button', '项目设置')
  await admin.click('button.config-type', '角色默认人员')
  await admin.pick('映射 payments-review', '评审成员乙')
  await admin.pick('映射 general-review', '评审成员甲')
  await admin.click('button', '保存人员映射')
  await admin.hasText('已保存角色默认人员。')
  assert.deepEqual(snapshot(await api('GET', bindingPath)), {
    revision: 1, keys: ['general-review', 'payments-review'],
    bindings: [{ key: 'general-review', memberIds: [actors.memberA] }, { key: 'payments-review', memberIds: [actors.memberB] }],
  })

  const editor = await page('memberA')
  await editor.navigate()
  await editor.pick('当前项目', projectName)
  async function createByForm(title, category, memberName) {
    await editor.click('button', '新建工作项')
    await editor.pick('工作项类型', '需求', false, dialog)
    await editor.field('名称', title, dialog)
    if (category) await editor.pick('业务类别', category, false, dialog)
    await editor.waitFor((scope, name) => document.querySelector(scope)?.innerText.includes(name), dialog, memberName)
    await editor.click(dialog + ' button', '创建')
    await editor.buttonByName('关闭工作项详情')
    const item = (await api('GET', projectPath + '/records')).items.find(record => record.title === title)
    assert.ok(item)
    return api('GET', projectPath + '/records/' + item.id)
  }
  const payments = await createByForm('支付评审', '支付', '评审成员乙')
  assert.deepEqual(payments.roleAssignments, { reviewer: [actors.memberB] })
  const general = await createByForm('通用评审', undefined, '评审成员甲')
  assert.deepEqual(general.roleAssignments, { reviewer: [actors.memberA] })

  const next = { name: '第二团队 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: 1 }
  const preview = await api('POST', '/projects:preview', next)
  const second = await api('POST', '/projects', { ...next, previewHash: preview.previewHash })
  const secondPath = '/projects/' + second.id
  const secondBindings = secondPath + '/role-default-bindings'
  assert.deepEqual((await api('GET', secondBindings)).bindings, [])
  await api('PUT', secondPath + '/members/' + actors.memberA, { role: 'editor' })
  await api('PUT', secondBindings, { expectedRevision: 0, bindings: [{ key: 'payments-review', memberIds: [actors.memberA] }] })
  const other = await api('POST', secondPath + '/records', {
    typeId: 'request', title: '同规则另一负责人', values: { category: 'payments' }, expectedRoleDefaultsRevision: 1,
  })
  assert.deepEqual(other.roleAssignments, { reviewer: [actors.memberA] })
  await api('PUT', bindingPath, { expectedRevision: 1, bindings: [{ key: 'payments-review', memberIds: [actors.memberA] }] })
  const stale = await api('POST', projectPath + '/records', {
    typeId: 'request', title: '过期人员预览', values: { category: 'payments' }, expectedRoleDefaultsRevision: 1,
  }, { role: 'memberA', status: 409 })
  assert.equal(stale.code, 'stale_role_defaults_revision')
  assert.deepEqual((await api('GET', projectPath + '/records/' + payments.id)).roleAssignments, { reviewer: [actors.memberB] })
  assert.ok(!(await api('GET', projectPath + '/records')).items.some(({ title }) => title === '过期人员预览'))
  admin.assertHealthy()
  editor.assertHealthy()
  console.log('conditional role defaults: authored a portable rule in the browser, mapped project members, and checked required roles, project isolation and stale preview')
}

async function addRule(admin, index, key, category) {
  await admin.click('button', '添加人员规则')
  const group = '[aria-label="人员规则 ' + index + '"]'
  await admin.pick('流程角色', '业务评审人', false, group)
  await admin.field('项目人员映射键', key, group)
  if (!category) return
  await admin.click(group + ' button', '添加人员条件')
  await admin.pick('条件字段 1', '业务类别', false, group)
  await admin.pick('匹配值 1', category, false, group)
}
