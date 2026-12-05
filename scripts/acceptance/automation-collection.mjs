import assert from 'node:assert/strict'
import { startPilot } from './harness.mjs'

const pilot = await startPilot('automation-collection')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ suffix, api, page }) {
  const space = await api('POST', '/spaces', { name: '周期任务空间 ' + suffix })
  const templateName = '周期任务模板 ' + suffix
  const template = await api('POST', '/templates', {
    spaceId: space.id, name: templateName, draftOnly: true,
  })
  const draftPath = '/templates/' + template.id + '/draft'
  const blank = await api('GET', draftPath)
  await api('PUT', draftPath, {
    name: templateName, draftRevision: blank.draftRevision,
    definition: {
      ...blank.definition,
      types: [{ id: 'issue', key: 'issue', name: '事项', workflowIds: ['issue-flow'], defaultWorkflowId: 'issue-flow',
        fieldBindings: [{ fieldId: 'queue' }, { fieldId: 'marker' }, { fieldId: 'target_date' }] }],
      fields: [
        { id: 'queue', key: 'queue', name: '跟进状态', kind: 'text' },
        { id: 'marker', key: 'marker', name: '周期处理结果', kind: 'text' },
        { id: 'target_date', key: 'target_date', name: '目标日期', kind: 'date' },
      ],
      workflows: [{ id: 'issue-flow', key: 'issue-flow', name: '事项状态流', initialStatusId: 'todo', statuses: [
        { id: 'todo', name: '待处理', category: 'todo' }, { id: 'done', name: '已结束', category: 'done' },
      ], transitions: [{ from: 'todo', to: 'done' }] }],
    },
  })

  const admin = await page('admin')
  await admin.navigate()
  await admin.click('main button', '配置项目模板')
  await admin.pick('当前空间', space.name)
  await admin.buttonByName('编辑草稿 ' + templateName)
  await admin.click('[aria-label="模板配置"] [role="tab"]', '项目配置')
  await admin.click('[aria-label="模板项目配置"] [role="tab"]', '自动化规则', true)
  await admin.click('button', '添加自动化规则')
  const presetName = '隔周跟进待处理事项'
  await admin.field('规则名称', presetName)
  const start = new Date(Date.now() + 5 * 86_400_000)
  const startDate = start.toISOString().slice(0, 10)
  const endDate = new Date(start.getTime() + 30 * 86_400_000).toISOString().slice(0, 10)
  const weekday = start.getUTCDay() || 7
  await admin.pick('触发事件', '按周期检索工作项')
  await admin.pick('执行频率', '每周')
  await admin.field('执行间隔', '2')
  await admin.field('开始日期', startDate)
  await admin.field('结束日期', endDate)
  await admin.pick('星期', ['星期一', '星期二', '星期三', '星期四', '星期五', '星期六', '星期日'][weekday - 1])
  await admin.field('触发时间', '09:10')
  await admin.pick('触发时区', 'UTC')
  await addFilterAndAction(admin, '已按模板跟进')
  await admin.click('button', '添加结构化筛选')
  await admin.pick('筛选类型', '状态')
  await admin.pick('筛选工作流', '事项状态流')
  await admin.pick('筛选状态', '待处理')
  await addDateWindow(admin, '自定义日期字段', '目标日期')
  await admin.click('button', '保存草稿')
  await admin.hasText('已保存草稿修订')
  const saved = await api('GET', draftPath)
  const preset = saved.configuration.automationTemplates[0]
  assert.equal(preset.name, presetName)
  const { filters, ...calendar } = preset.trigger.collection
  assert.deepEqual({ ...preset.trigger, collection: calendar }, {
    eventType: 'automation.collection_scheduled', typeId: 'issue',
    collection: { frequency: 'week', every: 2, startDate, endDate, localTime: '09:10', timeZone: 'UTC', weekday },
  })
  assert.deepEqual(filters.find(({ kind }) => kind === 'status'), {
    kind: 'status', operator: 'in', workflowId: 'issue-flow', statusIds: ['todo'],
  })
  assert.deepEqual(filters.find(({ kind }) => kind === 'date_window'), {
    kind: 'date_window', source: 'date_field', fieldId: 'target_date', fromDays: 0, toDays: 0,
  })
  assert.deepEqual(preset.conditions, [{ fieldId: 'queue', equals: '待跟进' }])
  await admin.click('button', '发布预检')
  await admin.hasText('发布预检通过')
  await admin.click('button', '发布模板')
  await admin.click('button', '确认发布')
  await admin.hasText('已发布「' + templateName + '」版本 1')

  const input = { name: '周期任务项目 ' + suffix, spaceId: space.id, templateId: template.id,
    templateRevision: 1, templateParts: ['automationTemplates'] }
  const proposed = await api('POST', '/projects:preview', input)
  const project = await api('POST', '/projects', { ...input, previewHash: proposed.previewHash })
  const projectPath = '/projects/' + project.id
  const rulesPath = projectPath + '/automation-rules'
  const appName = '周期任务执行应用 ' + suffix
  const scopes = ['events:read', 'work_items:read', 'work_items:write']
  const app = await api('POST', '/applications', { name: appName, visibility: 'private', scopes })
  const { installation } = await api('POST', '/application-installations', { applicationId: app.id, scopes })
  await api('PUT', '/application-installations/' + installation.id + '/projects/' + project.id, { role: 'editor' })
  const match = await api('POST', projectPath + '/records', {
    typeId: 'issue', title: '符合周期条件的事项', values: { queue: '待跟进', target_date: startDate },
  })
  const other = await api('POST', projectPath + '/records', {
    typeId: 'issue', title: '已办结的事项', values: { queue: '待跟进', target_date: startDate },
  })
  await api('PATCH', projectPath + '/records/' + other.id, { revision: other.revision, status: 'done' })
  const wrongDate = await api('POST', projectPath + '/records', {
    typeId: 'issue', title: '不在日期窗口的事项', values: { queue: '待跟进', target_date: endDate },
  })

  const workbench = await page('admin')
  await workbench.navigate()
  await workbench.pick('当前项目', input.name)
  await workbench.click('aside button', '项目设置')
  await workbench.click('button.config-type', '自动化')
  const presetCard = '[role="group"][aria-label="模板规则 ' + presetName + '"]'
  await workbench.pick('执行应用', appName, false, presetCard)
  await workbench.click(presetCard + ' button', '启用规则')
  await workbench.hasText('已启用规则 ' + presetName)
  const presetRule = (await api('GET', rulesPath)).items.find(({ name }) => name === presetName)
  assert.deepEqual(presetRule.trigger, preset.trigger)
  const configured = await api('GET', rulesPath + '/' + presetRule.id + '/collection-preview')
  assert.equal(Date.parse(configured.nextScheduledFor), Date.parse(startDate + 'T09:10:00Z'))
  assert.equal(configured.filterDate, startDate)
  assert.deepEqual(configured.samples.map(({ recordId }) => recordId), [match.id])
  const savedCard = '[role="group"][aria-label="项目规则 ' + presetName + '"]'
  await workbench.click(savedCard + ' button', '运行记录')
  await workbench.click('button', '试算匹配范围')
  await workbench.hasText('匹配样本')
  await workbench.hasText('下次运行时间')
  await workbench.hasText('筛选基准日期 ' + startDate)
  await workbench.hasText(match.title)
  assert.equal(await workbench.evaluate((title) => document.querySelector('.mantine-Drawer-content')?.innerText.includes(title), other.title), false)
  assert.equal((await api('GET', projectPath + '/records/' + match.id)).revision, match.revision)
  await workbench.buttonByName('关闭运行记录')

  const deadline = new Date(Math.ceil((Date.now() + 40_000) / 60_000) * 60_000)
  const [day, clock] = deadline.toISOString().split('T')
  await api('PATCH', projectPath + '/records/' + match.id, { revision: match.revision, schedule: { dueDate: day } })
  const name = '到点运行的日周期'
  await workbench.click('button', '新建规则')
  await workbench.field('规则名称', name)
  await workbench.pick('触发事件', '按周期检索工作项')
  await workbench.field('开始日期', day)
  await workbench.field('触发时间', clock.slice(0, 5))
  await workbench.pick('触发时区', 'UTC')
  await addFilterAndAction(workbench, '周期执行成功')
  await addDateWindow(workbench, '计划截止日')
  await workbench.click('button', '保存规则')
  await workbench.hasText('已保存规则 ' + name)
  const rule = (await api('GET', rulesPath)).items.find(item => item.name === name)
  assert.equal(rule.trigger.collection.frequency, 'day')
  assert.equal(rule.trigger.collection.localTime, clock.slice(0, 5))
  assert.deepEqual(rule.trigger.collection.filters, [{ kind: 'date_window', source: 'planned_due_date', fromDays: 0, toDays: 0 }])
  assert.ok(Date.now() < deadline.valueOf() - 5000, 'rule must be configured before its first occurrence')
  const rulePath = rulesPath + '/' + rule.id
  assert.deepEqual((await api('GET', rulePath + '/collection-batches')).items, [])
  console.log('automation collection: enabled browser rule before ' + deadline.toISOString())
  let batches = []
  while (Date.now() < deadline.valueOf() + 25_000) {
    batches = (await api('GET', rulePath + '/collection-batches')).items
    if (batches[0]?.status === 'completed') break
    await new Promise(resolve => setTimeout(resolve, 1000))
  }
  assert.equal(batches.length, 1)
  const [batch] = batches
  assert.equal(batch.status, 'completed')
  assert.equal(batch.occurrenceDate, day)
  assert.equal(Date.parse(batch.scheduledFor), deadline.valueOf())
  assert.equal(batch.matchedCount, 1)
  assert.equal(batch.succeededCount, 1)
  const { items: receipts } = await api('GET', rulePath + '/runs')
  assert.deepEqual(receipts.map(({ collectionBatchId, sourceRecordId }) => [collectionBatchId, sourceRecordId]), [[batch.id, match.id]])
  assert.equal((await api('GET', projectPath + '/records/' + match.id)).values.marker, '周期执行成功')
  assert.equal((await api('GET', projectPath + '/records/' + other.id)).values.marker, undefined)
  assert.equal((await api('GET', projectPath + '/records/' + wrongDate.id)).values.marker, undefined)
  const liveCard = '[role="group"][aria-label="项目规则 ' + name + '"]'
  await workbench.click(liveCard + ' button', '运行记录')
  await workbench.waitFor((date) => document.querySelector('table[aria-label="自动化批次回执"]')?.innerText.includes(date), day)
  admin.assertHealthy()
  workbench.assertHealthy()
  console.log('automation collection: template calendar, status and date filters, read-only preview, live batch and per-item audit verified')
}

async function addFilterAndAction(page, value) {
  await page.click('button', '添加条件')
  await page.pick('条件字段', '跟进状态')
  await page.field('等于', '待跟进')
  await page.pick('添加动作字段', '周期处理结果')
  await page.field('周期处理结果', value)
}

async function addDateWindow(page, source, fieldName) {
  await page.click('button', '添加结构化筛选')
  await page.pick('筛选类型', '日期窗口')
  await page.pick('窗口日期来源', source)
  if (fieldName) await page.pick('窗口日期字段', fieldName)
  await page.field('窗口起点（天）', '0')
  await page.field('窗口终点（天）', '0')
}
