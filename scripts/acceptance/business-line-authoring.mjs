import assert from 'node:assert/strict'
import { publishTemplate, startPilot } from './harness.mjs'
import { createFromTemplate } from './business-helpers.mjs'

await run(await startPilot('business-line-authoring'))

async function run({ suffix, api }) {
  const space = await api('POST', '/spaces', { name: '业务线配置空间 ' + suffix })
  await api('PUT', '/spaces/' + space.id + '/business-lines', {
    revision: 0, items: [
      { id: 'delivery', name: '交付', position: 0, active: true, routingKey: 'delivery' },
      { id: 'support', name: '维护', parentId: 'delivery', position: 0, active: true, routingKey: 'support' },
    ],
  })
  const request = {
    id: 'request', key: 'request', name: '需求', workflowIds: ['normal', 'review'], defaultWorkflowId: 'normal',
    roleIds: ['owner'], fieldBindings: [{ fieldId: 'priority' }, { fieldId: 'private', readRoleIds: ['owner'] }],
    businessLineForm: { createMode: 'optional', defaultRoutingKey: 'delivery', requiredWhen: { fieldId: 'priority', equals: 'high' } },
    workflowSelectionRules: [{ id: 'delivery-flow', workflowId: 'review', businessLineKey: 'delivery', conditions: [] }],
    roleDefaultRules: [{ id: 'delivery-role', roleId: 'owner', bindingKey: 'delivery-owner', businessLineKey: 'delivery' }],
  }
  const workflow = (id, name) => ({
    id, key: id, name, initialStatusId: 'open',
    statuses: [{ id: 'open', name: '待处理', category: 'todo' }], transitions: [],
  })
  const definition = {
    types: [request],
    fields: [
      { id: 'priority', key: 'priority', name: '优先级', kind: 'select',
        options: [{ id: 'normal', label: '常规' }, { id: 'high', label: '高优' }] },
      { id: 'private', key: 'private', name: '内部审核开关', kind: 'boolean' },
    ],
    roles: [{ id: 'owner', key: 'owner', name: '负责人' }],
    workflows: [workflow('normal', '常规受理'), workflow('review', '交付复核')],
  }
  const filter = { routingKeys: ['delivery'], includeDescendants: true, includeUnassigned: true }

  const templateName = '业务线配置模板 ' + suffix
  const template = await api('POST', '/templates', {
    name: templateName, spaceId: space.id, draftOnly: true,
  })
  const draftPath = '/templates/' + template.id + '/draft'
  const emptyTemplate = await api('GET', draftPath)
  const draftDefinition = { ...emptyTemplate.definition, ...definition }
  const privateCondition = { ...request.businessLineForm, requiredWhen: { fieldId: 'private', equals: true } }
  const invalid = await api('PUT', draftPath, {
    name: templateName, draftRevision: emptyTemplate.draftRevision,
    definition: { ...draftDefinition, types: [{ ...request, businessLineForm: privateCondition }] },
  })
  const validation = await api('POST', draftPath + ':validate', { draftRevision: invalid.draftRevision })
  assert.equal(validation.canPublish, false)
  assert.ok(validation.issues.some(issue => issue.code === 'invalid_business_line_form_condition'))

  await api('PUT', draftPath, {
    name: templateName, draftRevision: invalid.draftRevision, definition: draftDefinition,
    sharedViews: [{ sourceId: 'delivery-view', name: '交付覆盖', visibility: 'shared', mode: 'list', businessLineFilter: filter }],
  })
  const authored = await api('GET', draftPath)
  const type = authored.definition.types[0]
  assert.deepEqual(type.businessLineForm, { createMode: 'optional', defaultRoutingKey: 'delivery', requiredWhen: { fieldId: 'priority', equals: 'high' } })
  assert.deepEqual(type.workflowSelectionRules.map(({ workflowId, businessLineKey, conditions }) =>
    [workflowId, businessLineKey, conditions]), [['review', 'delivery', []]])
  assert.deepEqual(type.roleDefaultRules.map(({ roleId, bindingKey, businessLineKey }) =>
    [roleId, bindingKey, businessLineKey]), [['owner', 'delivery-owner', 'delivery']])
  assert.deepEqual(authored.sharedViews[0].businessLineFilter, filter)

  const release = await publishTemplate(api, draftPath, authored.draftRevision)
  assert.equal(release.revision, 1)
  const configuration = { name: '从配置模板建项 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: 1 }
  const project = await createFromTemplate(api, configuration)
  const savedViews = await api('GET', '/projects/' + project.id + '/views')
  assert.deepEqual(savedViews.items.find(({ name }) => name === '交付覆盖')?.businessLineFilter, filter)
  console.log('business line authoring: verified private field rejection, routing conditions, role defaults and portable shared views')
}
