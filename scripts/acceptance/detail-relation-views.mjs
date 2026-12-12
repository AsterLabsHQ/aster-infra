import assert from 'node:assert/strict'
import { createProject, createProjectWithDefinition, startPilot } from './harness.mjs'

await run(await startPilot('detail-relation-views'))

async function run({ suffix, actors, api }) {
  const spaceName = '关联视图空间 ' + suffix
  const templateName = '关联视图独立模板 ' + suffix
  const projectWidgetName = '项目回归事项'
  const templateWidgetName = '模板缺陷列表'
  const visibleTitle = '协作人可见的缺陷'
  const hiddenTitle = '协作人无权读取的缺陷'
  const unmatchedTitle = '关联但不需要跟踪的缺陷'
  const privateValue = '仅审核人可见的隐私列值'
  const formId = 'issue-detail'
  const outbound = { relationId: 'defects', direction: 'outbound' }
  const inbound = { relationId: 'origin', direction: 'inbound' }
  const builtInColumns = [{ kind: 'title' }, { kind: 'status' }, { kind: 'type' }]
  const sourceName = '缺陷来源'
  const tracked = '需跟踪'
  const filter = { all: [{ fieldId: 'severity', operator: 'contains', value: tracked }] }
  const space = await api('POST', '/spaces', { name: spaceName })
  const definition = {
    types: [
      { id: 'issue', key: 'issue', name: '需求', fieldBindings: [{ fieldId: 'summary' }],
        roleIds: [], workflowIds: [], detailFormId: formId },
      { id: 'defect', key: 'defect', name: '缺陷', visibility: 'participants', roleIds: ['reviewer'], workflowIds: [],
        fieldBindings: [{ fieldId: 'severity' }, { fieldId: 'secret', readRoleIds: ['reviewer'] }] },
    ],
    roles: [{ id: 'reviewer', key: 'reviewer', name: '审核人' }],
    fields: [
      { id: 'summary', key: 'summary', name: '需求摘要', kind: 'text' },
      { id: 'severity', key: 'severity', name: '严重程度', kind: 'text' },
      { id: 'secret', key: 'secret', name: '审核意见', kind: 'text' },
    ],
    relations: [
      { id: 'defects', name: '关联缺陷', reverseName: '来源需求', sourceTypeId: 'issue', targetTypeId: 'defect' },
      { id: 'origin', name: '复现需求', reverseName: '报告缺陷', sourceTypeId: 'defect', targetTypeId: 'issue' },
    ],
    forms: [{
      id: formId, key: formId, name: '需求详情表单', typeId: 'issue', context: 'detail',
      fields: [{ fieldId: 'summary' }],
    }],
  }
  const sourceId = 'primary'
  const viewId = 'related-defects'
  const withView = (name, { relationId, direction }) => ({
    ...definition,
    forms: [{ ...definition.forms[0], detailLayout: { tabs: [{
      id: 'related-tab', name: '关联', groups: [{ id: 'overview', name: '摘要', fieldIds: ['summary'] }],
      relatedViews: [{
        id: viewId, name,
        columns: [...builtInColumns,
          { id: 'severity', kind: 'field', name: '严重程度', fieldKind: 'text', mappings: [{ sourceId, fieldId: 'severity' }] },
          { id: 'secret', kind: 'field', name: '审核意见', fieldKind: 'text', mappings: [{ sourceId, fieldId: 'secret' }] }],
        sources: [{ id: sourceId, name: sourceName, relationId, direction, filter }],
      }],
    }] } }],
  })
  const assertView = (configuration, name, { relationId, direction }) => {
    const views = configuration.forms.find(form => form.id === formId).detailLayout.tabs.flatMap(tab => tab.relatedViews ?? [])
    assert.equal(views.length, 1)
    const [view] = views
    assert.equal(view.id, viewId)
    assert.equal(view.name, name)
    assert.equal(view.sources.length, 1)
    const [{ id: sourceId, ...source }] = view.sources
    assert.deepEqual(source, { name: sourceName, relationId, direction, filter })
    assert.deepEqual(view.columns.slice(0, 3), builtInColumns)
    assert.deepEqual(view.columns.slice(3).map(({ id, ...column }) => {
      assert.ok(id)
      return column
    }), [
      { kind: 'field', name: '严重程度', fieldKind: 'text', mappings: [{ sourceId, fieldId: 'severity' }] },
      { kind: 'field', name: '审核意见', fieldKind: 'text', mappings: [{ sourceId, fieldId: 'secret' }] },
    ])
    return { viewId: view.id, sourceId }
  }
  const template = await api('POST', '/templates', { name: templateName, spaceId: space.id, draftOnly: true })
  const templatePath = '/templates/' + template.id + '/draft'
  const initial = await api('GET', templatePath)
  await api('PUT', templatePath, {
    name: templateName, draftRevision: initial.draftRevision, definition: { ...initial.definition, ...withView(templateWidgetName, inbound) },
  })
  const templateDraft = await api('GET', templatePath)
  const templateViewId = assertView(templateDraft.definition, templateWidgetName, inbound)
  const release = await api('POST', templatePath + ':publish', { draftRevision: templateDraft.draftRevision })

  const verifyView = async (project, view, { relationId, direction }) => {
    const projectPath = '/projects/' + project.id
    await api('PUT', projectPath + '/members/' + actors.viewer, { role: 'viewer' })
    const anchor = await api('POST', projectPath + '/records', { typeId: 'issue', title: '关联视图需求', values: { summary: '示例' } })
    const unmatched = await api('POST', projectPath + '/records', {
      typeId: 'defect', title: unmatchedTitle, assigneeIds: [actors.viewer], values: { severity: '无需处理' },
    })
    const visible = await api('POST', projectPath + '/records', {
      typeId: 'defect', title: visibleTitle, assigneeIds: [actors.viewer],
      values: { severity: tracked + ' · 紧急', secret: privateValue },
    })
    const otherVisible = await api('POST', projectPath + '/records', {
      typeId: 'defect', title: '协作人可见的复验缺陷', assigneeIds: [actors.viewer], values: { severity: tracked + ' · 待确认' },
    })
    const hidden = await api('POST', projectPath + '/records', { typeId: 'defect', title: hiddenTitle, values: { severity: tracked } })
    for (const target of [unmatched, visible, otherVisible, hidden]) {
      const [sourceId, targetId] = direction === 'outbound' ? [anchor.id, target.id] : [target.id, anchor.id]
      await api('POST', projectPath + '/links', { relationId, sourceId, targetId })
    }
    const linksPath = projectPath + '/records/' + anchor.id + '/links?' + new URLSearchParams(view)
    const viewer = { role: 'viewer' }
    const linked = await api('GET', linksPath, undefined, viewer)
    assert.deepEqual(new Set(linked.items.map(item => item.record.id)), new Set([visible.id, otherVisible.id]))
    assert.ok(linked.items.every(item => item.relationId === relationId && item.direction === direction))
    assert.equal(JSON.stringify(linked).includes(privateValue), false)
    assert.equal(JSON.stringify(linked).includes('审核意见'), false)
    assert.equal(JSON.stringify(linked).includes(hiddenTitle), false)
    assert.equal(JSON.stringify(linked).includes(unmatchedTitle), false)
    assert.equal(JSON.stringify(linked).includes('紧急'), true)
    const firstPage = await api('GET', linksPath + '&limit=1', undefined, viewer)
    assert.equal(firstPage.items.length, 1)
    assert.ok(firstPage.nextCursor)
    const secondPage = await api('GET', linksPath + '&limit=1&cursor=' + encodeURIComponent(firstPage.nextCursor), undefined, viewer)
    assert.deepEqual(new Set([...firstPage.items, ...secondPage.items].map(item => item.record.id)), new Set([visible.id, otherVisible.id]))
    assert.equal(secondPage.nextCursor, undefined)

    const columns = linked.viewColumns
    assert.ok(columns.some(column => column.kind === 'type'))
    assert.ok(columns.some(column => column.field?.name === '严重程度'))
    assert.equal(columns.some(column => column.field?.name === '审核意见'), false)
    const admin = await api('GET', linksPath)
    assert.equal(admin.items.length, 3)
    assert.equal(admin.items.some(item => item.record.title === unmatchedTitle), false)
    assert.ok(admin.items.some(item => item.record.title === hiddenTitle))
    assert.ok(admin.items.some(item => item.record.values?.secret === privateValue))
  }
  const project = await createProjectWithDefinition(api, { name: '项目关联视图 ' + suffix, spaceId: space.id },
    withView(projectWidgetName, outbound))
  await verifyView(project, { viewId, sourceId }, outbound)
  const templatedProject = await createProject(api, {
    name: '模板关联视图 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: release.revision,
  })
  await verifyView(templatedProject, templateViewId, inbound)
  console.log('detail-relation-views: project definition publication, template publication, both directions, configured filters before pagination, and protected rows and columns')
}
