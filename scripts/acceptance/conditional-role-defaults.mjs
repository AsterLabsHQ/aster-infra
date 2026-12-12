import assert from 'node:assert/strict'
import { publishTemplate, startPilot } from './harness.mjs'
import { createAndRead, createFromTemplate } from './business-helpers.mjs'

await run(await startPilot('conditional-role-defaults'))

async function run({ suffix, actors, api }) {
  const spaceName = '人员规则空间 ' + suffix
  const templateName = '跨团队需求受理 ' + suffix
  const projectName = '第一团队 ' + suffix
  const space = await api('POST', '/spaces', { name: spaceName })
  const template = await api('POST', '/templates', { name: templateName, spaceId: space.id, draftOnly: true })
  assert.ok(space.id && template.id)
  assert.equal(template.spaceId, space.id)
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
        roleDefaultRules: [
          { id: 'payments', roleId: 'reviewer', bindingKey: 'payments-review', conditions: [{ fieldId: 'category', equals: 'payments' }] },
          { id: 'general', roleId: 'reviewer', bindingKey: 'general-review' },
        ],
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

  const authored = await api('GET', draftPath)
  assert.deepEqual(authored.definition.types[0].roleDefaultRules.map(({ id, ...rule }) => rule), [
    { roleId: 'reviewer', bindingKey: 'payments-review', conditions: [{ fieldId: 'category', equals: 'payments' }] },
    { roleId: 'reviewer', bindingKey: 'general-review' },
  ])
  const release = await publishTemplate(api, draftPath, authored.draftRevision)
  assert.equal(release.revision, 1)
  const project = await createFromTemplate(api, { name: projectName, spaceId: space.id, templateId: template.id, templateRevision: 1 })
  assert.equal(project.templateRevision, 1)
  const projectPath = '/projects/' + project.id
  const bindingPath = projectPath + '/role-default-bindings'
  const snapshot = ({ revision, keys, bindings }) => ({ revision, keys, bindings })
  assert.deepEqual(snapshot(await api('GET', bindingPath)), {
    revision: 0, keys: ['general-review', 'payments-review'], bindings: [],
  })
  await api('PUT', projectPath + '/members/' + actors.memberA, { role: 'editor' })
  await api('PUT', projectPath + '/members/' + actors.memberB, { role: 'editor' })
  await api('GET', bindingPath, undefined, { role: 'memberA', status: 403 })
  await api('PUT', bindingPath, {
    expectedRevision: 0,
    bindings: [{ key: 'payments-review', memberIds: [actors.memberB] }, { key: 'general-review', memberIds: [actors.memberA] }],
  })
  assert.deepEqual(snapshot(await api('GET', bindingPath)), {
    revision: 1, keys: ['general-review', 'payments-review'],
    bindings: [{ key: 'general-review', memberIds: [actors.memberA] }, { key: 'payments-review', memberIds: [actors.memberB] }],
  })

  const create = (title, values) => createAndRead(api, projectPath + '/records', {
    typeId: 'request', title, values, expectedRoleDefaultsRevision: 1,
  }, { role: 'memberA' })
  const payments = await create('支付评审', { category: 'payments' })
  assert.deepEqual(payments.roleAssignments, { reviewer: [actors.memberB] })
  const general = await create('通用评审')
  assert.deepEqual(general.roleAssignments, { reviewer: [actors.memberA] })

  const next = { name: '第二团队 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: 1 }
  const second = await createFromTemplate(api, next)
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
  console.log('conditional role defaults: portable rules, project-local mapping, required roles and stale preview verified')
}
