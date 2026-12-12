import assert from 'node:assert/strict'
import { publishTemplate } from './harness.mjs'

export async function publishProduction(api, spaceId, name) {
  const template = await api('POST', '/templates', { spaceId, name, draftOnly: true })
  assert.ok(template.id)
  assert.equal(template.spaceId, spaceId)
  const draftPath = '/templates/' + template.id + '/draft'
  const blank = await api('GET', draftPath)
  for (const section of ['types', 'fields', 'relations', 'rollups', 'workflows', 'roles', 'forms']) {
    assert.deepEqual(blank.definition[section] ?? [], [], 'Unexpected ' + section + ' in a new template')
  }
  for (const section of ['modules', 'taskTemplates', 'automationTemplates']) {
    assert.deepEqual(blank.configuration[section] ?? [], [], 'Unexpected ' + section + ' in a new template')
  }
  assert.deepEqual(blank.sharedViews, [])
  const type = (id, name, extra) => ({ id, key: id, name, fieldBindings: [], roleIds: [], workflowIds: [], ...extra })
  const task = (id, name) => type(id, name, {
    isTask: true,
    visibilityRules: [{ id: 'related', name: '资产工序角色可见', match: 'always', conditions: [],
      relatedParticipants: [{ relationId: id, direction: 'forward', roleIds: [id] }] }],
  })
  const role = (id, name, multiple = false) => ({ id, key: id, name, multiple })
  const node = (id, name, extra) => ({ id, name, roleIds: [id], completion: 'any', ...extra })
  const relation = (id, name, sourceTypeId, targetOptionId) =>
    ({ id, name, sourceTypeId, reverseName: '关联' + name, targetTypeId: 'asset', targetFieldId: 'category', targetOptionId })
  const rollup = (id, name, operation, fieldId) =>
    ({ id, name, sourceTypeId: 'shot', path: [{ relationId: 'cast', direction: 'forward' }], operation, fieldId })
  const work = (id, title) => ({ id, title, typeId: id, assigneeRoleId: id, initialLinks: [{ relationId: id, direction: 'forward' }] })
  const saved = await api('PUT', draftPath, {
    name, draftRevision: blank.draftRevision,
    definition: {
      ...blank.definition,
      types: [
        type('asset', '资产', {
          roleIds: ['model', 'rig', 'lead', 'qa'], workflowIds: ['production'], defaultWorkflowId: 'production',
          fieldBindings: [{ fieldId: 'category', required: true }, { fieldId: 'secret' }, { fieldId: 'cost' }, { fieldId: 'review' }],
          visibilityRules: [{ id: 'private', name: '限制保密资产', match: 'all', participants: true,
            conditions: [{ fieldId: 'secret', operator: 'equals', value: true }] }],
        }),
        type('shot', '镜头'), task('model', '建模任务'), task('rig', '绑定任务'),
      ],
      fields: [
        { id: 'category', key: 'category', name: '资产分类', kind: 'select',
          options: [{ id: 'character', label: '角色' }, { id: 'prop', label: '道具' }] },
        { id: 'secret', key: 'secret', name: '保密资产', kind: 'boolean' },
        { id: 'cost', key: 'cost', name: '制作报价', kind: 'number' },
        { id: 'review', key: 'review', name: '评审意见', kind: 'text' },
      ],
      roles: [role('model', '建模负责人', true), role('rig', '绑定负责人'), role('lead', '制作统筹'), role('qa', '终审人', true)],
      relations: [relation('cast', '出场角色', 'shot', 'character'), relation('props', '使用道具', 'shot', 'prop'),
        relation('model', '建模资产', 'model', 'character'), relation('rig', '绑定资产', 'rig', 'character')],
      rollups: [rollup('size', '出场角色数', 'count'), rollup('cost-sum', '出场角色报价合计', 'sum', 'cost')],
      forms: [{ id: 'signoff', key: 'signoff', name: '制作终审表单', typeId: 'asset', context: 'transition',
        fields: [{ fieldId: 'review', required: true }] }],
      workflows: [{ id: 'production', key: 'production', name: '资产制作评审', initialStatusId: 'new', transitions: [],
        statuses: [{ id: 'new', name: '新建', category: 'todo' }, { id: 'active', name: '制作中', category: 'in_progress' },
          { id: 'done', name: '已交付', category: 'done' }],
        nodeFlow: { startNodeId: 'lead', inProgressStatusId: 'active', completedStatusId: 'done',
          nodes: [node('lead', '启动制作'), node('model', '检查模型'), node('rig', '检查绑定'),
            node('qa', '连贯终审', { completion: 'all', formId: 'signoff' })],
          edges: [{ from: 'lead', to: 'model' }, { from: 'lead', to: 'rig' }, { from: 'model', to: 'qa' }, { from: 'rig', to: 'qa' }],
        },
      }],
    },
    modules: [{ id: 'tracking', name: '镜头跟踪', typeId: 'shot' }],
    taskTemplates: [{ id: 'pack', name: '角色制作工序', parentTypeId: 'asset', items: [work('model', '建模'), { ...work('rig', '绑定'), dependsOn: ['model'] }] }],
  })
  const authored = await api('GET', draftPath)
  const names = (items, key = 'name') => Object.fromEntries(items.map(item => [item.id, item[key]]))
  const definition = authored.definition
  assert.deepEqual(names(definition.types), { asset: '资产', shot: '镜头', model: '建模任务', rig: '绑定任务' })
  assert.deepEqual(names(definition.fields), { category: '资产分类', review: '评审意见', secret: '保密资产', cost: '制作报价' })
  assert.deepEqual(names(definition.fields.find(field => field.id === 'category').options, 'label'), { character: '角色', prop: '道具' })
  assert.deepEqual(names(definition.roles), { model: '建模负责人', rig: '绑定负责人', lead: '制作统筹', qa: '终审人' })
  assert.deepEqual(names(definition.relations), { cast: '出场角色', props: '使用道具', model: '建模资产', rig: '绑定资产' })
  assert.deepEqual(names(definition.rollups), { size: '出场角色数', 'cost-sum': '出场角色报价合计' })
  assert.deepEqual(names(definition.workflows[0].nodeFlow.nodes), { lead: '启动制作', model: '检查模型', rig: '检查绑定', qa: '连贯终审' })
  assert.equal(authored.configuration.modules[0].typeId, 'shot')
  assert.equal(authored.configuration.taskTemplates[0].parentTypeId, 'asset')
  const release = await publishTemplate(api, draftPath, saved.draftRevision)
  assert.equal(release.revision, 1)
  return { templateId: template.id, draftPath, saved }
}
