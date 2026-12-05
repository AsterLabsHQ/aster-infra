import assert from 'node:assert/strict'
import { createProjectWithDefinition, startPilot } from './harness.mjs'

const pilot = await startPilot('detail-relation-views')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ api, actors, page, suffix }) {
  const spaceName = '关联视图空间 ' + suffix
  const templateName = '关联视图独立模板 ' + suffix
  const projectWidgetName = '项目回归事项'
  const templateWidgetName = '模板缺陷列表'
  const visibleTitle = '协作人可见的缺陷'
  const hiddenTitle = '协作人无权读取的缺陷'
  const unmatchedTitle = '关联但不需要跟踪的缺陷'
  const privateValue = '仅审核人可见的隐私列值'
  const formId = 'issue-detail'
  const dialog = '.mantine-Modal-content[role="dialog"]'
  const outbound = { relationId: 'defects', direction: 'outbound', option: '关联缺陷（正向） · 缺陷' }
  const inbound = { relationId: 'origin', direction: 'inbound', option: '报告缺陷（反向） · 缺陷' }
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
  const admin = await page()
  const addView = async (tabs, name, relation, otherRelation) => {
    await admin.click(tabs, '表单管理')
    await admin.click('button.config-type', '需求详情表单')
    await admin.click('button', '配置详情布局')
    await admin.click(dialog + ' button', '添加关联视图')
    await admin.field('关联视图名称', name, dialog)
    await admin.pick('关系与方向', otherRelation.option, false, dialog)
    await admin.pick('关系与方向', relation.option, false, dialog)
    await admin.field('来源名称', sourceName, dialog)
    await admin.pick('展示列', '工作项类型', false, dialog)
    for (const columnName of ['严重程度', '审核意见']) {
      await admin.click(dialog + ' button', '添加自定义列')
      await admin.field('列名', columnName, dialog)
      await admin.pick(sourceName + ' · 字段', columnName, false, dialog)
    }
    await admin.click(dialog + ' button', '添加筛选条件')
    await admin.pick('筛选字段', '严重程度', false, dialog)
    await admin.pick('运算符', '包含', false, dialog)
    await admin.field('比较值', tracked, dialog)
    await admin.click(dialog + ' button', '应用布局')
    await admin.click('button', '保存草稿')
    await admin.hasText('已保存草稿修订')
    await admin.click('button', '编辑详情布局')
    await admin.waitFor((selector, name, relationName, columnNames, condition) => {
      const widget = [...(document.querySelector(selector)?.querySelectorAll('[role="group"]') ?? [])]
        .find(group => group.getAttribute('aria-label') === name)
      const inputValues = [...(widget?.querySelectorAll('input') ?? [])].map(input => input.value)
      return Boolean(widget && [relationName, '严重程度', '包含', condition].every(value => inputValues.includes(value)) &&
        columnNames.every(column => widget.innerText.includes(column) || inputValues.includes(column)))
    }, dialog, name, relation.option, ['工作项类型', '严重程度', '审核意见'], tracked)
    await admin.buttonByName('关闭详情布局编辑', dialog)
    await admin.assertHealthy()
  }
  const assertView = (configuration, name, { relationId, direction }) => {
    const views = configuration.forms.find(form => form.id === formId).detailLayout.tabs.flatMap(tab => tab.relatedViews ?? [])
    assert.equal(views.length, 1)
    const [view] = views
    assert.ok(view.id, 'The layout editor creates a stable view identifier')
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
    name: templateName, draftRevision: initial.draftRevision, definition: { ...initial.definition, ...definition },
  })
  await admin.navigate()
  await admin.click('aside button', '项目模板')
  await admin.pick('当前空间', space.name)
  await admin.buttonByName('编辑草稿 ' + templateName)
  await addView('[aria-label="模板业务定义"] [role="tab"]', templateWidgetName, inbound, outbound)
  const templateDraft = await api('GET', templatePath)
  const templateViewId = assertView(templateDraft.definition, templateWidgetName, inbound)
  await api('POST', templatePath + ':publish', { draftRevision: templateDraft.draftRevision })

  const verifyView = async (project, widgetName, view, { relationId, direction }) => {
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
    assert.equal(JSON.stringify(linked).includes('紧急'), true)
    const firstPage = await api('GET', linksPath + '&limit=1', undefined, viewer)
    assert.equal(firstPage.items.length, 1)
    assert.ok(firstPage.nextCursor)
    const secondPage = await api('GET', linksPath + '&limit=1&cursor=' + encodeURIComponent(firstPage.nextCursor), undefined, viewer)
    assert.deepEqual(new Set([...firstPage.items, ...secondPage.items].map(item => item.record.id)), new Set([visible.id, otherVisible.id]))
    assert.equal(secondPage.nextCursor, undefined)

    const browser = await page('viewer')
    await browser.navigate()
    await browser.pick('当前项目', project.name)
    await browser.buttonByName('打开 ' + anchor.title)
    const rendered = await browser.waitFor((name, expected) => {
      const widget = document.querySelector(`section[aria-label="${name}"]`)
      return widget?.innerText.includes(expected) ? widget.innerText : false
    }, widgetName, visibleTitle)
    assert.match(rendered, /紧急/)
    assert.match(rendered, /工作项类型/)
    assert.match(rendered, /严重程度/)
    assert.equal(rendered.includes('审核意见'), false)
    assert.equal(rendered.includes(hiddenTitle), false)
    assert.equal(rendered.includes(unmatchedTitle), false)
    assert.equal(rendered.includes(privateValue), false)
    await browser.close()
  }
  const sourceId = 'primary'
  const viewId = 'related-defects'
  const project = await createProjectWithDefinition(api, { name: '项目关联视图 ' + suffix, spaceId: space.id }, {
    ...definition,
    forms: [{ ...definition.forms[0], detailLayout: { tabs: [{
      id: 'related-tab', name: '关联', groups: [{ id: 'overview', name: '摘要', fieldIds: ['summary'] }],
      relatedViews: [{
        id: viewId, name: projectWidgetName,
        columns: [...builtInColumns,
          { id: 'severity', kind: 'field', name: '严重程度', fieldKind: 'text', mappings: [{ sourceId, fieldId: 'severity' }] },
          { id: 'secret', kind: 'field', name: '审核意见', fieldKind: 'text', mappings: [{ sourceId, fieldId: 'secret' }] }],
        sources: [{ id: sourceId, name: sourceName, relationId: outbound.relationId, direction: outbound.direction, filter }],
      }],
    }] } }],
  })
  await verifyView(project, projectWidgetName, { viewId, sourceId }, outbound)
  const templatedProject = await api('POST', '/projects', {
    name: '模板关联视图 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: 1,
  })
  await verifyView(templatedProject, templateWidgetName, templateViewId, inbound)
  console.log('detail-relation-views: project definition publication, template browser authoring, both directions, configured filters before pagination, and protected rows and columns')
}
