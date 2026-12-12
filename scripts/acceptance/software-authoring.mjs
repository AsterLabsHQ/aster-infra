import assert from 'node:assert/strict'
import { publishTemplate } from './harness.mjs'

function statusWorkflow(id, name, start, done) {
  return {
    id, key: id, name, initialStatusId: 'open',
    statuses: [{ id: 'open', name: start, category: 'todo' }, { id: 'done', name: done, category: 'done' }],
    transitions: [{ from: 'open', to: 'done' }],
  }
}

function deliveryWorkflow(reviewName) {
  return {
    id: 'delivery', key: 'delivery', name: '研发交付流程', initialStatusId: 'ready', transitions: [],
    statuses: [
      { id: 'ready', name: '待评审', category: 'todo' },
      { id: 'active', name: '交付中', category: 'in_progress' },
      { id: 'released', name: '已上线', category: 'done' },
    ],
    nodeFlow: {
      startNodeId: 'intake', inProgressStatusId: 'active', completedStatusId: 'released',
      nodes: [
        { id: 'intake', name: '受理需求', completion: 'any', roleIds: ['lead'] },
        { id: 'implementation', name: '实现确认', completion: 'any', roleIds: ['lead'] },
        { id: 'quality', name: reviewName, completion: 'all', roleIds: ['reviewers'], formId: 'review-form' },
        { id: 'ship', name: '发布确认', completion: 'any', roleIds: ['publisher'], returnToNodeIds: ['intake'] },
      ],
      edges: [
        { from: 'intake', to: 'implementation' }, { from: 'intake', to: 'quality' },
        { from: 'implementation', to: 'ship' }, { from: 'quality', to: 'ship' },
      ],
    },
  }
}

export async function publishSoftwareTemplate(api, template, reviewName) {
  const draftPath = '/templates/' + template.id + '/draft'
  const draft = await api('GET', draftPath)
  const type = (id, name, workflow, extras) => ({
    id, key: id, name, workflowIds: [workflow], defaultWorkflowId: workflow,
    fieldBindings: [], roleIds: [], ...extras,
  })
  const saved = await api('PUT', draftPath, {
    name: template.name, description: '配置化研发交付、双人会签与迭代追踪', draftRevision: draft.draftRevision,
    definition: {
      ...draft.definition,
      types: [
        type('story', '需求', 'delivery', {
          roleIds: ['lead', 'reviewers', 'publisher'], fieldBindings: [{ fieldId: 'proof' }],
        }),
        type('defect', '缺陷', 'repair', { visibility: 'participants' }),
        type('iteration', '迭代', 'execution'),
      ],
      fields: [{ id: 'proof', key: 'proof', name: '验收记录', kind: 'text' }],
      roles: [
        { id: 'lead', key: 'lead', name: '研发负责人' },
        { id: 'reviewers', key: 'reviewers', name: '联合评审人', multiple: true },
        { id: 'publisher', key: 'publisher', name: '发布责任人' },
      ],
      forms: [{
        id: 'review-form', key: 'review-form', name: '会签验收表单', typeId: 'story', context: 'transition',
        fields: [{ fieldId: 'proof', required: true }],
      }],
      workflows: [
        deliveryWorkflow(reviewName),
        statusWorkflow('repair', '缺陷修复', '待修复', '已修复'),
        statusWorkflow('execution', '迭代执行', '已排期', '已完成迭代'),
      ],
      relations: [
        { id: 'defects', name: '关联缺陷', reverseName: '归属需求', sourceTypeId: 'story', targetTypeId: 'defect' },
        { id: 'stories', name: '迭代需求', reverseName: '所属迭代', sourceTypeId: 'iteration', targetTypeId: 'story' },
      ],
    },
    sharedViews: [
      { sourceId: 'pending', name: '待评审需求清单', visibility: 'shared', mode: 'list', typeId: 'story', statusId: 'ready' },
      { sourceId: 'live', name: '已上线需求清单', visibility: 'shared', mode: 'list', typeId: 'story', statusId: 'released' },
    ],
    modules: [
      { id: 'ready', name: '需求待评审', typeId: 'story', defaultViewId: 'pending' },
      { id: 'released', name: '已上线需求', typeId: 'story', defaultViewId: 'live' },
      { id: 'defects', name: '缺陷跟进', typeId: 'defect' },
      { id: 'iterations', name: '迭代计划', typeId: 'iteration' },
    ],
  })
  const release = await publishTemplate(api, draftPath, saved.draftRevision)
  const names = items => Object.fromEntries(items.map(item => [item.id, item.name]))
  assert.deepEqual(names(release.definition.types), { story: '需求', defect: '缺陷', iteration: '迭代' })
  assert.deepEqual(names(release.definition.roles), { lead: '研发负责人', reviewers: '联合评审人', publisher: '发布责任人' })
  assert.deepEqual(names(release.definition.relations), { defects: '关联缺陷', stories: '迭代需求' })
  assert.deepEqual(names(release.definition.fields), { proof: '验收记录' })
  assert.deepEqual(names(release.definition.workflows), { delivery: '研发交付流程', repair: '缺陷修复', execution: '迭代执行' })
  const delivery = release.definition.workflows.find(flow => flow.id === 'delivery')
  assert.deepEqual(names(delivery.nodeFlow.nodes), { intake: '受理需求', implementation: '实现确认', quality: reviewName, ship: '发布确认' })
  assert.deepEqual(names(delivery.statuses), { ready: '待评审', active: '交付中', released: '已上线' })
  const repair = release.definition.workflows.find(flow => flow.id === 'repair')
  assert.deepEqual(names(repair.statuses), { open: '待修复', done: '已修复' })
  return release.revision
}
