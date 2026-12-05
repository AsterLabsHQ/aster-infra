import assert from 'node:assert/strict'
import { startPilot } from './harness.mjs'

const pilot = await startPilot('automation-deadlines')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ suffix, api, actors, page }) {
  const space = await api('POST', '/spaces', { name: '期限规则空间 ' + suffix })
  const templateName = '期限规则模板 ' + suffix
  const template = await api('POST', '/templates', { spaceId: space.id, name: templateName, draftOnly: true })
  const draftPath = '/templates/' + template.id + '/draft'
  const blank = await api('GET', draftPath)
  await api('PUT', draftPath, {
    name: templateName, draftRevision: blank.draftRevision,
    definition: {
      ...blank.definition,
      types: [
        { id: 'issue', key: 'issue', name: '事项', roleIds: ['reviewer'],
          fieldBindings: [{ fieldId: 'launch' }, { fieldId: 'private_date', readRoleIds: ['reviewer'] }, { fieldId: 'marker' }] },
        { id: 'pipeline', key: 'pipeline', name: '流程交付', roleIds: ['reviewer'],
          workflowIds: ['pipeline-flow'], defaultWorkflowId: 'pipeline-flow', fieldBindings: [{ fieldId: 'marker' }] },
      ],
      roles: [{ id: 'reviewer', key: 'reviewer', name: '复核人' }],
      fields: [
        { id: 'launch', key: 'launch', name: '计划上线日', kind: 'date' },
        { id: 'private_date', key: 'private_date', name: '内部日期', kind: 'date' },
        { id: 'marker', key: 'marker', name: '期限标记', kind: 'text' },
      ],
      workflows: [{
        id: 'pipeline-flow', key: 'pipeline-flow', name: '交付审批流',
        initialStatusId: 'todo', statuses: [
          { id: 'todo', name: '待开始', category: 'todo' },
          { id: 'doing', name: '处理中', category: 'in_progress' },
          { id: 'done', name: '已结束', category: 'done' },
        ],
        nodeFlow: {
          startNodeId: 'accept', inProgressStatusId: 'doing', completedStatusId: 'done',
          nodes: [
            { id: 'accept', name: '受理节点', roleIds: ['reviewer'], completion: 'any' },
            { id: 'verify', name: '复核节点', roleIds: ['reviewer'], completion: 'any' },
            { id: 'archive', name: '归档节点', roleIds: ['reviewer'], completion: 'any' },
          ],
          edges: [{ from: 'accept', to: 'verify' }, { from: 'accept', to: 'archive' }],
        },
      }],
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
  const templateRuleName = '上线前一天标记'
  await admin.field('规则名称', templateRuleName)
  await admin.pick('触发事件', '到达预定日期')
  await admin.pick('日期来源', '自定义日期字段')
  const datePickerId = await admin.waitFor(() => {
    const picker = [...document.querySelectorAll('input')].find(input =>
      [...(input.labels ?? [])].some(label => label.textContent.trim().startsWith('日期字段')))
    if (!picker?.getClientRects().length) return false
    picker.focus()
    picker.click()
    if (!picker.getAttribute('aria-controls')) {
      picker.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    }
    return picker.id
  })
  const dateOptions = await admin.waitFor((id) => {
    const picker = document.getElementById(id)
    const menu = document.getElementById(picker?.getAttribute('aria-controls'))
    const options = [...(menu?.querySelectorAll('[role="option"]') ?? [])].filter(option => option.getClientRects().length)
    const date = options.find(option => option.textContent.trim() === '计划上线日')
    if (!date) return false
    date.click()
    return options.map(option => option.textContent.trim())
  }, datePickerId)
  assert.deepEqual(dateOptions, ['计划上线日'])
  await admin.field('日期偏移（天）', '-1')
  await admin.field('触发时间', '10:15')
  await admin.pick('触发时区', 'Asia/Shanghai')
  await admin.pick('规则运行方式', '循环执行')
  await admin.field('循环间隔（天）', '2')
  await admin.click('button', '添加停止条件')
  await admin.pick('停止条件字段', '期限标记')
  await admin.field('停止条件值', '停止提醒')
  await admin.pick('添加动作字段', '期限标记')
  await admin.field('期限标记', '即将上线')
  await admin.click('button', '添加自动化规则')
  const nodePresetName = '模板指定节点停留提醒'
  await admin.field('规则名称', nodePresetName)
  const templateEditor = '[role="group"][aria-label="自动化规则 ' + nodePresetName + '"]'
  await admin.pick('触发工作项类型', '流程交付', false, templateEditor)
  await admin.pick('触发事件', '停留达到指定时长', false, templateEditor)
  await admin.pick('停留来源', '工作流节点', false, templateEditor)
  await admin.pick('触发工作流', '交付审批流', false, templateEditor)
  await admin.pick('触发节点', '复核节点', false, templateEditor)
  await admin.pick('触发节点', '受理节点', false, templateEditor)
  await admin.pick('添加动作字段', '期限标记', false, templateEditor)
  await admin.field('期限标记', '模板规则达到停留时长', templateEditor)
  await admin.click('button', '保存草稿')
  await admin.hasText('已保存草稿修订')
  const saved = await api('GET', draftPath)
  const preset = saved.configuration.automationTemplates.find(({ name }) => name === templateRuleName)
  const nodePreset = saved.configuration.automationTemplates.find(({ name }) => name === nodePresetName)
  assert.equal(preset.name, templateRuleName)
  assert.deepEqual(preset.trigger, {
    eventType: 'work_item.date_reached', typeId: 'issue', fieldId: 'launch',
    deadline: { source: 'date_field', offsetDays: -1, localTime: '10:15', timeZone: 'Asia/Shanghai',
      recurrence: { everyDays: 2, stopWhen: [{ fieldId: 'marker', equals: '停止提醒' }] } },
  })
  assert.deepEqual(preset.action, { kind: 'set_fields', values: { marker: '即将上线' } })
  assert.deepEqual(nodePreset.trigger, { eventType: 'work_item.dwell_elapsed', typeId: 'pipeline', workflowId: 'pipeline-flow',
    nodeIds: ['accept', 'verify'], dwell: { source: 'node', durationMinutes: 60 } })
  await admin.click('button', '发布预检')
  await admin.hasText('发布预检通过')
  await admin.click('button', '发布模板')
  await admin.click('button', '确认发布')
  await admin.hasText('已发布「' + templateName + '」版本 1')

  const input = { name: '期限规则项目 ' + suffix, spaceId: space.id, templateId: template.id,
    templateRevision: 1, templateParts: ['automationTemplates'] }
  const proposed = await api('POST', '/projects:preview', input)
  const project = await api('POST', '/projects', { ...input, previewHash: proposed.previewHash })
  const projectPath = '/projects/' + project.id
  const rulesPath = projectPath + '/automation-rules'
  const appName = '期限规则执行应用 ' + suffix
  const scopes = ['events:read', 'work_items:read', 'work_items:write']
  const app = await api('POST', '/applications', { name: appName, visibility: 'private', scopes })
  const { installation } = await api('POST', '/application-installations', { applicationId: app.id, scopes })
  await api('PUT', '/application-installations/' + installation.id + '/projects/' + project.id, { role: 'editor' })

  const workbench = await page('admin')
  await workbench.navigate()
  await workbench.pick('当前项目', input.name)
  await workbench.click('aside button', '项目设置')
  await workbench.click('button.config-type', '自动化')
  for (const definition of [preset, nodePreset]) {
    const card = '[role="group"][aria-label="模板规则 ' + definition.name + '"]'
    await workbench.pick('执行应用', appName, false, card)
    await workbench.click(card + ' button', '启用规则')
    await workbench.hasText('已启用规则 ' + definition.name)
    const activated = (await api('GET', rulesPath)).items.find(item => item.name === definition.name)
    assert.deepEqual(activated.trigger, definition.trigger)
    assert.equal(activated.enabled, true)
    assert.equal(activated.installationId, installation.id)
  }

  const future = new Date(Date.now() + 5 * 86_400_000)
  const launchDate = future.toISOString().slice(0, 10)
  const launchDeadline = new Date(launchDate + 'T02:15:00Z')
  launchDeadline.setUTCDate(launchDeadline.getUTCDate() - 1)
  const title = '浏览器试算事项'
  const item = await api('POST', projectPath + '/records', {
    typeId: 'issue', title, values: { launch: launchDate },
  })
  const undated = await api('POST', projectPath + '/records', { typeId: 'issue', title: '尚无上线日期的事项' })
  await workbench.click('[role="group"][aria-label="项目规则 ' + templateRuleName + '"] button', '运行记录')
  await workbench.pick('试算工作项', title)
  await workbench.click('button', '试算')
  await workbench.hasText('符合执行条件')
  await workbench.waitFor((instant) => [...document.querySelectorAll('.mantine-Drawer-content [role="status"] time')]
    .some(time => Date.parse(time.dateTime) === instant), launchDeadline.valueOf())
  await workbench.hasText('计划日期 ' + launchDeadline.toISOString().slice(0, 10) + ' · 提前')
  assert.equal((await api('GET', projectPath + '/records/' + item.id)).revision, item.revision)
  const stopped = await api('PATCH', projectPath + '/records/' + item.id, { revision: item.revision, values: { marker: '停止提醒' } })
  await workbench.click('button', '试算')
  await workbench.hasText('已满足循环停止条件')
  await workbench.buttonByName('清除试算工作项')
  await workbench.pick('试算工作项', undated.title)
  await workbench.click('button', '试算')
  await workbench.hasText('工作项未填写有效的触发日期')
  await workbench.buttonByName('关闭运行记录')

  await authorProjectRule(workbench, api, { rulesPath, projectPath, item: stopped, installationId: installation.id, title })
  const eventRuleName = '保留事件试算'
  await api('PUT', rulesPath + '/legacy-event-preview', {
    expectedRevision: 0, name: eventRuleName, installationId: installation.id, enabled: false,
    trigger: { eventType: 'work_item.created', typeId: 'issue' }, action: preset.action,
  })
  const history = await api('GET', projectPath + '/records/' + undated.id + '/history')
  const createdEvent = history.items.find(event => event.type === 'work_item.created')
  assert.ok(createdEvent)
  await workbench.click('button', '刷新规则')
  await workbench.click('[role="group"][aria-label="项目规则 ' + eventRuleName + '"] button', '运行记录')
  await workbench.field('项目事件 ID', createdEvent.id)
  await workbench.click('button', '试算')
  await workbench.hasText('符合执行条件')
  await workbench.buttonByName('关闭运行记录')
  await authorNodeRule(workbench, api, { rulesPath, projectPath, memberId: actors.admin, date: launchDate })
  await authorDwellRules(workbench, api, { rulesPath, projectPath, memberId: actors.admin })
  admin.assertHealthy()
  workbench.assertHealthy()
  console.log('automation deadlines: template activation, repeated dates and selected nodes, live worker receipts, and previews verified')
}

async function authorNodeRule(workbench, api, { rulesPath, projectPath, memberId, date }) {
  const name = '复核节点开始日期'
  const title = '按节点日期试算的交付'
  const record = await api('POST', projectPath + '/records', {
    typeId: 'pipeline', title, roleAssignments: { reviewer: [memberId] },
  })
  await api('PUT', projectPath + '/records/' + record.id + '/plan', {
    recordRevision: record.revision, revision: 0,
    nodeSchedules: [
      { nodeId: 'archive', schedule: { startDate: new Date(Date.parse(date) - 86_400_000).toISOString().slice(0, 10) } },
      { nodeId: 'verify', schedule: { startDate: date } },
      { nodeId: 'accept', schedule: { startDate: new Date(Date.parse(date) + 86_400_000).toISOString().slice(0, 10) } },
    ],
    milestones: [],
  })
  await workbench.click('button', '新建规则')
  await workbench.field('规则名称', name)
  await workbench.pick('触发工作项类型', '流程交付')
  await workbench.pick('触发事件', '到达预定日期')
  await workbench.pick('日期来源', '节点计划开始日')
  await workbench.pick('触发工作流', '交付审批流')
  await workbench.pick('触发节点', '复核节点')
  await workbench.pick('触发节点', '受理节点')
  // Switching the schedule boundary preserves the already chosen workflow and node subset.
  await workbench.pick('日期来源', '节点计划截止日')
  await workbench.pick('日期来源', '节点计划开始日')
  await workbench.pick('添加动作字段', '期限标记')
  await workbench.field('期限标记', '节点计划时间已到')
  await workbench.click('button', '保存规则')
  await workbench.hasText('已保存规则 ' + name)
  const rule = (await api('GET', rulesPath)).items.find(item => item.name === name)
  assert.deepEqual(rule.trigger, { eventType: 'work_item.date_reached', typeId: 'pipeline', workflowId: 'pipeline-flow',
    nodeIds: ['accept', 'verify'], deadline: { source: 'node_planned_start', offsetDays: 0, localTime: '09:00', timeZone: 'UTC' } })
  const card = '[role="group"][aria-label="项目规则 ' + name + '"]'
  await workbench.click(card + ' button', '运行记录')
  await workbench.pick('试算工作项', title)
  await workbench.click('button', '试算')
  await workbench.hasText('符合执行条件')
  await workbench.hasText('触发节点 verify')
  await workbench.hasText('第 1 轮')
  await workbench.waitFor((instant) => [...document.querySelectorAll('.mantine-Drawer-content [role="status"] time')]
    .some(time => Date.parse(time.dateTime) === instant), Date.parse(date + 'T09:00:00Z'))
  await workbench.buttonByName('关闭运行记录')
  await workbench.click(card + ' button', '编辑规则')
  await workbench.buttonByName('清除触发节点')
  await workbench.waitFor(() => [...document.querySelectorAll('input')].some(input =>
    input.getClientRects().length && input.placeholder === '全部已排期节点'))
  await workbench.click('button', '保存规则')
  await workbench.hasText('已保存规则 ' + name)
  const cleared = (await api('GET', rulesPath)).items.find(item => item.id === rule.id)
  assert.equal(cleared.revision, rule.revision + 1)
  assert.equal(cleared.trigger.nodeId, undefined)
  assert.equal(cleared.trigger.nodeIds, undefined)
}

async function authorDwellRules(workbench, api, { rulesPath, projectPath, memberId }) {
  const statusItem = await api('POST', projectPath + '/records', { typeId: 'issue', title: '状态停留试算事项' })
  await api('PATCH', projectPath + '/records/' + statusItem.id, { revision: statusItem.revision, status: 'in_progress' })
  const nodeItem = await api('POST', projectPath + '/records', {
    typeId: 'pipeline', title: '节点停留试算事项', roleAssignments: { reviewer: [memberId] },
  })
  const cases = [
    { source: 'status', sourceLabel: '工作项状态', type: '事项', title: '状态停留十五分钟',
      itemTitle: statusItem.title, selector: { statusId: 'in_progress' }, receipt: '触发状态 in_progress' },
    { source: 'node', sourceLabel: '工作流节点', type: '流程交付', title: '节点停留十五分钟',
      itemTitle: nodeItem.title, selector: { workflowId: 'pipeline-flow', nodeIds: ['accept', 'verify'] }, receipt: '第 1 轮' },
  ]
  for (const testCase of cases) {
    await workbench.click('button', '新建规则')
    await workbench.field('规则名称', testCase.title)
    await workbench.pick('触发工作项类型', testCase.type)
    await workbench.pick('触发事件', '停留达到指定时长')
    await workbench.pick('停留来源', testCase.sourceLabel)
    await workbench.field('停留时长（分钟）', '15')
    if (testCase.source === 'status') {
      await workbench.pick('停留状态', '进行中')
    } else {
      await workbench.pick('触发工作流', '交付审批流')
      await workbench.pick('触发节点', '复核节点')
      await workbench.pick('触发节点', '受理节点')
    }
    await workbench.pick('添加动作字段', '期限标记')
    await workbench.field('期限标记', '达到停留时长')
    await workbench.click('button', '保存规则')
    await workbench.hasText('已保存规则 ' + testCase.title)
    const rule = (await api('GET', rulesPath)).items.find(item => item.name === testCase.title)
    assert.deepEqual(rule.trigger, { eventType: 'work_item.dwell_elapsed', typeId: testCase.source === 'status' ? 'issue' : 'pipeline',
      ...testCase.selector, dwell: { source: testCase.source, durationMinutes: 15 } })
    const card = '[role="group"][aria-label="项目规则 ' + testCase.title + '"]'
    await workbench.click(card + ' button', '运行记录')
    await workbench.pick('试算工作项', testCase.itemTitle)
    await workbench.click('button', '试算')
    await workbench.hasText('符合执行条件')
    await workbench.hasText(testCase.receipt)
    await workbench.hasText('进入时间')
    await workbench.waitFor(() => {
      const dates = [...document.querySelectorAll('.mantine-Drawer-content [role="status"] time')]
        .map(time => Date.parse(time.dateTime))
      return dates.length === 2 && Math.max(...dates) - Math.min(...dates) === 15 * 60 * 1000
    })
    await workbench.buttonByName('关闭运行记录')
  }
}

async function authorProjectRule(workbench, api, { rulesPath, projectPath, item, installationId, title }) {
  const deadline = new Date(Math.ceil((Date.now() + 40_000) / 60_000) * 60_000)
  const [day, clock] = deadline.toISOString().split('T')
  const name = '项目到期自动标记'
  await workbench.click('button', '新建规则')
  await workbench.field('规则名称', name)
  await workbench.pick('触发事件', '到达预定日期')
  await workbench.field('触发时间', clock.slice(0, 5))
  await workbench.pick('添加动作字段', '期限标记')
  await workbench.field('期限标记', '到期执行成功')
  await workbench.click('button', '保存规则')
  await workbench.hasText('已保存规则 ' + name)
  const findRule = async () => (await api('GET', rulesPath)).items.find(rule => rule.name === name)
  const rule = await findRule()
  assert.ok(rule)
  assert.equal(rule.enabled, true)
  assert.equal(rule.installationId, installationId)
  assert.deepEqual(rule.trigger.deadline, { source: 'planned_due_date', offsetDays: 0, localTime: clock.slice(0, 5), timeZone: 'UTC' })
  assert.ok(Date.parse(rule.updatedAt) <= deadline.valueOf(), 'rule must be enabled before its first scheduled instant')
  const itemPath = projectPath + '/records/' + item.id
  await api('PATCH', itemPath, { revision: item.revision, schedule: { dueDate: day } })
  const rulePath = rulesPath + '/' + rule.id
  const recurringName = '项目日期循环执行'
  const recurringPath = rulesPath + '/recurring-live'
  const recurring = await api('PUT', recurringPath, {
    name: recurringName, installationId, enabled: true,
    trigger: { eventType: 'work_item.date_reached', typeId: 'issue', fieldId: 'launch',
      deadline: { source: 'date_field', offsetDays: 0, localTime: clock.slice(0, 5), timeZone: 'UTC', recurrence: { everyDays: 2 } } },
    action: { kind: 'set_fields', values: { marker: '循环执行成功' } },
  })
  const repeatingItem = await api('POST', projectPath + '/records', {
    typeId: 'issue', title: '循环规则首次到期', values: { launch: day },
  })
  assert.ok(Date.now() < deadline.valueOf() - 5000, 'work item must be scheduled before the minute boundary')
  assert.ok(Date.parse(recurring.updatedAt) <= deadline.valueOf(), 'recurring rule must be enabled before its first slot')
  assert.deepEqual((await api('GET', rulePath + '/runs')).items, [])
  console.log('automation deadlines: project rule enabled before ' + deadline.toISOString())
  const timeout = deadline.valueOf() + 20_000
  let runs = [], recurringRuns = []
  while (Date.now() < timeout) {
    const [pointPage, recurringPage] = await Promise.all([api('GET', rulePath + '/runs'), api('GET', recurringPath + '/runs')])
    runs = pointPage.items
    recurringRuns = recurringPage.items
    if (runs.length && recurringRuns.length) break
    await new Promise(resolve => setTimeout(resolve, 1000))
  }
  assert.equal(runs.length, 1)
  assert.equal(runs[0].sourceRecordId, item.id)
  assert.equal(Date.parse(runs[0].scheduledFor), deadline.valueOf())
  assert.ok(Date.parse(runs[0].processedAt) >= deadline.valueOf(), 'worker receipt must follow the trigger time')
  assert.equal(runs[0].status, 'succeeded')
  assert.equal((await api('GET', itemPath)).values.marker, '到期执行成功')
  assert.equal(recurringRuns.length, 1)
  assert.equal(recurringRuns[0].sourceRecordId, repeatingItem.id)
  assert.equal(recurringRuns[0].occurrenceDate, day)
  assert.equal(recurringRuns[0].datePhase, 'due')
  assert.equal(recurringRuns[0].status, 'succeeded')
  assert.equal(Date.parse(recurringRuns[0].scheduledFor), deadline.valueOf())
  assert.equal((await api('GET', projectPath + '/records/' + repeatingItem.id)).values.marker, '循环执行成功')

  const card = '[role="group"][aria-label="项目规则 ' + name + '"]'
  await workbench.click(card + ' button', '运行记录')
  await workbench.hasText('计划触发')
  await workbench.hasText('已完成')
  await workbench.pick('试算工作项', title)
  await workbench.click('button', '试算')
  await workbench.hasText('符合执行条件')
  await workbench.buttonByName('关闭运行记录')
  await workbench.click(card + ' button', '编辑规则')
  await workbench.field('日期偏移（天）', '1')
  await workbench.click('button', '保存规则')
  await workbench.hasText('已保存规则 ' + name)
  const revised = await findRule()
  assert.equal(revised.revision, rule.revision + 1)
  assert.deepEqual(revised.action, rule.action)
  assert.deepEqual(revised.trigger.deadline, { ...rule.trigger.deadline, offsetDays: 1 })
  assert.equal((await api('GET', rulePath + '/runs')).items.length, 1)

  await workbench.click(card + ' button', '编辑规则')
  await workbench.field('日期偏移（天）', '2')
  const { enabled, trigger, conditions, action } = revised
  const latest = await api('PUT', rulePath, { expectedRevision: revised.revision, name, installationId, enabled, conditions, action,
    trigger: { ...trigger, deadline: { ...trigger.deadline, offsetDays: 3 } } })
  await workbench.click('button', '保存规则')
  await workbench.hasText('规则已更新')
  await waitForOffset(workbench, '2')
  await workbench.click('button', '放弃草稿并加载最新版本')
  await waitForOffset(workbench, '3')
  await workbench.click('button', '取消编辑')
  assert.equal((await findRule()).revision, latest.revision)
}

async function waitForOffset(workbench, expected) {
  await workbench.waitFor((value) => [...document.querySelectorAll('input')].some(input => input.value === value &&
    [...(input.labels ?? [])].some(label => label.textContent.trim().startsWith('日期偏移（天）'))), expected)
}
