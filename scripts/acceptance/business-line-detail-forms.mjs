import assert from 'node:assert/strict'
import { publishTemplate, startPilot } from './harness.mjs'

await run(await startPilot('business-line-detail-forms'))

async function run({ suffix, api, actors }) {
  const space = await api('POST', '/spaces', { name: '详情布局空间 ' + suffix })
  const directory = await api('PUT', '/spaces/' + space.id + '/business-lines', {
    revision: 0,
    items: [
      { id: 'delivery', name: '交付', routingKey: 'delivery', position: 0, active: true },
      { id: 'review', name: '复核', parentId: 'delivery', routingKey: 'review', position: 0, active: true },
    ],
  })
  const name = '详情布局模板 ' + suffix
  const template = await api('POST', '/templates', { spaceId: space.id, name, draftOnly: true })
  const draftPath = '/templates/' + template.id + '/draft'
  const blank = await api('GET', draftPath)
  const evidenceTab = { id: 'evidence-tab', name: '复核', groups: [{ id: 'evidence-group', name: '材料', fieldIds: ['evidence'] }] }
  const privateTab = { id: 'private-tab', name: '内部区', groups: [{ id: 'private-group', name: '内部备注', fieldIds: ['private'] }] }
  const layout = { tabs: [evidenceTab, privateTab] }
  await api('PUT', draftPath, {
    name, draftRevision: blank.draftRevision,
    definition: {
      ...blank.definition,
      types: [{ id: 'issue', key: 'issue', name: '事项', roleIds: ['reviewer'], detailFormId: 'base-detail', workflowIds: [],
        detailFormVariants: [
          { formId: 'reviewer-detail', businessLineKey: 'review', roleIds: ['reviewer'] },
          { formId: 'line-detail', businessLineKey: 'review' },
        ],
        fieldBindings: [{ fieldId: 'summary' }, { fieldId: 'evidence' }, { fieldId: 'private', readRoleIds: ['reviewer'] }] }],
      fields: [
        { id: 'summary', key: 'summary', name: '基础说明', kind: 'text' },
        { id: 'evidence', key: 'evidence', name: '复核材料', kind: 'text' },
        { id: 'private', key: 'private', name: '复核内部备注', kind: 'text' },
      ],
      roles: [{ id: 'reviewer', key: 'reviewer', name: '复核人' }],
      forms: [
        { id: 'base-detail', key: 'base-detail', name: '基础详情', typeId: 'issue', context: 'detail',
          fields: [{ fieldId: 'summary' }] },
        { id: 'line-detail', key: 'line-detail', name: '业务线详情', typeId: 'issue', context: 'detail', detailLayout: layout,
          fields: [{ fieldId: 'evidence', required: true }, { fieldId: 'private' }] },
        { id: 'reviewer-detail', key: 'reviewer-detail', name: '复核人详情', typeId: 'issue', context: 'detail',
          fields: [{ fieldId: 'private' }, { fieldId: 'evidence' }], detailLayout: layout },
      ],
    },
  })

  const saved = await api('GET', draftPath)
  const savedDraft = saved.definition
  const authored = savedDraft.types[0].detailFormVariants
  assert.deepEqual(authored.map(({ formId, businessLineKey, roleIds = [] }) => [formId, businessLineKey, roleIds]), [
    ['reviewer-detail', 'review', ['reviewer']], ['line-detail', 'review', []],
  ])
  const authoredLayout = savedDraft.forms.find(item => item.id === 'line-detail').detailLayout
  const layoutNames = ({ tabs }) => tabs.map(({ name, groups }) => [name, groups.map(({ name, fieldIds }) => [name, fieldIds])])
  assert.deepEqual(layoutNames(authoredLayout), layoutNames(layout))
  await publishTemplate(api, draftPath, saved.draftRevision)
  const config = { name: '详情布局项目 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: 1 }
  const preview = await api('POST', '/projects:preview', config)
  assert.deepEqual(preview.dependencies.businessLineRouting, {
    directoryRevision: directory.revision, bindings: [{ key: 'review', businessLineIds: ['review'] }],
  })
  const project = await api('POST', '/projects', { ...config, previewHash: preview.previewHash })
  const projectPath = '/projects/' + project.id
  await api('PUT', projectPath + '/members/' + actors.memberA, { role: 'editor' })
  await api('PUT', projectPath + '/members/' + actors.memberB, { role: 'editor' })
  await api('PUT', projectPath + '/members/' + actors.viewer, { role: 'viewer' })
  const values = { summary: '跨线路公共内容', evidence: '工单复核资料', private: '仅复核人可见内容' }
  const subject = await api('POST', projectPath + '/records', {
    typeId: 'issue', title: '详情布局试单', businessLineId: 'review', values, roleAssignments: { reviewer: [actors.memberB] },
  })
  const itemPath = projectPath + '/records/' + subject.id
  const form = role => api('GET', itemPath + '/detail-form', undefined, { role })
  const ids = detail => detail.fields.map(({ id }) => id)
  const editorForm = await form('memberA')
  assert.equal(editorForm.id, 'line-detail')
  assert.deepEqual(ids(editorForm), ['evidence'])
  assert.deepEqual(editorForm.detailLayout, { tabs: [authoredLayout.tabs[0]] })
  assert.equal(editorForm.fields[0].required, true)
  const readOnly = await api('GET', itemPath, undefined, { role: 'viewer' })
  assert.equal(readOnly.values.evidence, values.evidence)
  assert.equal(readOnly.values.private, undefined)
  assert.deepEqual((await form('viewer')).detailLayout, { tabs: [evidenceTab] })
  await api('PATCH', itemPath, { revision: readOnly.revision, values: { evidence: '只读' } }, { role: 'viewer', status: 403 })
  const reviewer = await api('GET', itemPath, undefined, { role: 'memberB' })
  await api('PATCH', itemPath, {
    revision: reviewer.revision, values: { evidence: '复核资料在标签间保留', private: '复核人更新的内部备注' },
  }, { role: 'memberB' })
  const reviewerForm = await form('memberB')
  assert.equal(reviewerForm.id, 'reviewer-detail')
  assert.deepEqual(ids(reviewerForm), ['private', 'evidence'])
  assert.deepEqual(reviewerForm.detailLayout, layout)
  const updated = await api('GET', itemPath, undefined, { role: 'memberB' })
  assert.equal(updated.values.evidence, '复核资料在标签间保留')
  assert.equal(updated.values.private, '复核人更新的内部备注')

  const current = await api('GET', itemPath, undefined, { role: 'memberA' })
  const rejected = await api('PATCH', itemPath, {
    revision: current.revision, values: { evidence: '' },
  }, { role: 'memberA', status: 400 })
  assert.equal(rejected.code, 'detail_form_required_field')
  const moved = await api('PATCH', itemPath, { revision: current.revision, businessLineId: 'delivery' }, { role: 'memberA' })
  assert.equal(moved.businessLineId, 'delivery')
  const movedForm = await form('memberB')
  assert.equal(movedForm.id, 'base-detail')
  assert.equal(movedForm.detailLayout, undefined)
  assert.deepEqual(ids(await form('memberA')), ['summary'])

  await api('PUT', draftPath, {
    name, draftRevision: saved.draftRevision,
    definition: {
      ...savedDraft,
      forms: savedDraft.forms.map(form => form.id === 'line-detail' ? { ...form, detailLayout: undefined } : form),
    },
  })
  const flatDraft = (await api('GET', draftPath)).definition.forms.find(item => item.id === 'line-detail')
  assert.equal(flatDraft.detailLayout, undefined)
  assert.deepEqual(flatDraft.fields, [{ fieldId: 'evidence', required: true }, { fieldId: 'private' }])
  console.log('business line detail forms: template layout editing, permission-filtered tabs, field updates and flat forms verified')
}
