import assert from 'node:assert/strict'
import { createProjectWithDefinition, startPilot } from './harness.mjs'

const tabs = '[aria-label="空间配置栏目"] [role="tab"]'
const pilot = await startPilot('space-settings')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ suffix, actors, api, page }) {
  const name = '交付空间 ' + suffix
  const updatedName = '交付协作 ' + suffix
  const admin = await page()
  await admin.navigate()
  await admin.click('aside button', '空间配置')
  await admin.waitFor(() => document.querySelector('[aria-label="选择空间"]') &&
    !document.body.innerText.includes('正在读取空间'))
  await holdNextSpaceList(admin)
  await admin.click('button', '新建空间')
  const dialog = '.mantine-Modal-content[role="dialog"]'
  await admin.field('空间名称', name, dialog)
  await admin.click(dialog + ' button', '创建空间')
  await admin.waitFor(() => Boolean(window.heldSpaceList?.release))
  const space = (await api('GET', '/spaces')).items.find((item) => item.name === name)
  assert.ok(space)
  const spacePath = '/spaces/' + space.id
  const settingsPath = spacePath + '/settings'
  const read = (role = 'admin') => api('GET', settingsPath, undefined, { role })
  const update = ({ spaceId, revision, ...settings }, changes, options) =>
    api('PUT', settingsPath, { ...settings, ...changes, expectedRevision: revision }, options)

  await api('PUT', spacePath + '/members/' + actors.viewer, { role: 'member' })
  const initial = { spaceId: space.id, name, iconKey: '', baseTimeZone: 'UTC', showLateNodes: false, revision: 1 }
  assert.deepEqual(await read(), initial)
  assert.deepEqual(await read('viewer'), initial)
  await api('GET', settingsPath, undefined, { role: 'memberA', status: 404 })
  await update(initial, { name: '越权改名' }, { role: 'viewer', status: 403 })

  await admin.click(tabs, '空间信息')
  await admin.field('空间名称', updatedName)
  await admin.pick('空间图标', '代码')
  await admin.field('基准时区', 'Asia/Shanghai')
  await admin.pick('基准时区', 'Asia/Shanghai')
  await admin.click('label', '节点延期标识')
  await admin.click('button', '保存空间信息')
  await admin.hasText('已保存空间信息')
  assert.equal(await admin.evaluate(() => window.heldSpaceList.signal.aborted), true)
  await admin.evaluate(() => window.heldSpaceList.release())
  await admin.waitFor(name => document.querySelector('[aria-label="选择空间"] input')?.value === name, updatedName)
  const saved = { ...initial, name: updatedName, iconKey: 'code', baseTimeZone: 'Asia/Shanghai', showLateNodes: true, revision: 2 }
  assert.deepEqual(await read(), saved)
  const listed = (await api('GET', '/spaces')).items.find(({ id }) => id === space.id)
  assert.equal(listed.name, updatedName)
  assert.equal(listed.iconKey, 'code')
  assert.deepEqual(await update(saved, {}), saved)

  const viewer = await page('viewer')
  await openInformation(viewer, updatedName)
  await viewer.waitFor(() => [...document.querySelectorAll('input')].some(input =>
    input.getClientRects().length > 0 && input.value === 'Asia/Shanghai' && input.readOnly))
  assert.equal(await viewer.evaluate(() => [...document.querySelectorAll('button')].some(button =>
    button.getClientRects().length > 0 && button.textContent.trim() === '保存空间信息')), false)

  const project = await createProject(api, space.id, suffix)
  const projectPath = '/projects/' + project.id
  const item = await api('POST', projectPath + '/records', {
    typeId: 'delivery', title: '核对计划与完成日期', roleAssignments: { owner: [actors.admin] },
  })
  const itemPath = projectPath + '/records/' + item.id
  const overview = await api('GET', itemPath + '/plan')
  await api('PUT', itemPath + '/plan', {
    recordRevision: overview.recordRevision, revision: overview.settings.revision,
    nodeSchedules: [{ nodeId: 'verify', schedule: { dueDate: '2000-01-01' } }], milestones: [],
  })
  const flowPath = itemPath + '/node-flow'
  const flow = await api('GET', flowPath)
  const active = flow.nodes.find(({ nodeId }) => nodeId === 'verify')
  assert.equal(active.state, 'active')
  assert.equal(Boolean(active.finishedLate), false)
  await api('POST', flowPath + '/nodes/verify:act', { revision: flow.revision, attempt: active.attempt, action: 'confirm' })
  assert.equal((await api('GET', flowPath)).nodes.find(({ nodeId }) => nodeId === 'verify').finishedLate, true)

  const records = await page()
  const openNodes = async () => {
    await records.navigate()
    await records.pick('当前项目', project.name)
    await records.buttonByName('打开 ' + item.title)
    await records.click('label', '节点流程')
    await records.hasText('节点处理记录')
  }
  await openNodes()
  await records.hasText('延期完成')

  const concurrent = await update(saved, { showLateNodes: false })
  assert.equal(concurrent.revision, 3)
  await admin.field('空间名称', '需要重新加载的改名')
  await admin.click('button', '保存空间信息')
  await admin.click('button', '放弃未保存更改并加载最新空间信息')
  await admin.waitFor(name => [...document.querySelectorAll('input')].some(input =>
    input.labels?.[0]?.textContent.startsWith('空间名称') && input.value === name && !input.readOnly), updatedName)
  assert.deepEqual(await read(), concurrent)
  await openNodes()
  await records.waitFor(() => !document.body.innerText.includes('延期完成'))
  assert.equal(Boolean((await api('GET', flowPath)).nodes.find(({ nodeId }) => nodeId === 'verify').finishedLate), false)

  await viewer.navigate()
  await viewer.click('aside button', '空间配置')
  await viewer.pick('当前空间', updatedName)
  const externalName = '跨会话更新 ' + suffix
  await update(concurrent, { name: externalName })
  await viewer.click(tabs, '空间信息')
  await viewer.waitFor(name => document.querySelector('[aria-label="选择空间"] input')?.value === name, externalName)
  admin.assertHealthy()
  viewer.assertHealthy()
  records.assertHealthy()
  console.log('PASS space-settings: administrator, read-only member, stale settings, persisted node completion marker')
}

async function holdNextSpaceList(browser) {
  await browser.evaluate(() => {
    const original = window.fetch.bind(window)
    window.fetch = async (input, init) => {
      const response = await original(input, init)
      if (input === '/open/v1/spaces' && (!init.method || init.method === 'GET') && !window.heldSpaceList) {
        await new Promise(resolve => { window.heldSpaceList = { signal: init.signal, release: resolve } })
      }
      return response
    }
  })
}

async function openInformation(browser, name) {
  await browser.navigate()
  await browser.click('aside button', '空间配置')
  await browser.pick('当前空间', name)
  await browser.click(tabs, '空间信息')
}

async function createProject(api, spaceId, suffix) {
  return createProjectWithDefinition(api, { name: '交付项目 ' + suffix, spaceId }, {
    types: [{ id: 'delivery', key: 'delivery', name: '交付', fieldBindings: [],
      roleIds: ['owner'], workflowIds: ['delivery-flow'], defaultWorkflowId: 'delivery-flow' }],
    roles: [{ id: 'owner', key: 'owner', name: '负责人', multiple: false }],
    workflows: [{
      id: 'delivery-flow', key: 'delivery-flow', name: '交付流程', initialStatusId: 'ready', transitions: [],
      statuses: [{ id: 'ready', name: '待开始', category: 'todo' },
        { id: 'active', name: '办理中', category: 'in_progress' }, { id: 'done', name: '已完成', category: 'done' }],
      nodeFlow: { startNodeId: 'verify', inProgressStatusId: 'active', completedStatusId: 'done',
        nodes: [{ id: 'verify', name: '验收', completion: 'any', roleIds: ['owner'] }], edges: [] },
    }],
  })
}
