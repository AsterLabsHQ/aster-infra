import assert from 'node:assert/strict'
import { startPilot } from './harness.mjs'

const pilot = await startPilot('business-line-views')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ suffix, api, actors, page }) {
  const space = await api('POST', '/spaces', { name: '视图空间 ' + suffix })
  const directoryPath = '/spaces/' + space.id + '/business-lines'
  const lines = [
    { id: 'delivery', name: '交付', routingKey: 'customer-delivery', position: 0, active: true },
    { id: 'verification', name: '验收', parentId: 'delivery', position: 0, active: true },
    { id: 'internal', name: '内部', position: 1, active: true },
  ]
  const directory = await api('PUT', directoryPath, { revision: 0, items: lines })
  const name = '视图模板 ' + suffix
  const template = await api('POST', '/templates', { spaceId: space.id, name, draftOnly: true })
  const draftPath = '/templates/' + template.id + '/draft'
  const blank = await api('GET', draftPath)
  const draft = await api('PUT', draftPath, {
    draftRevision: blank.draftRevision, name,
    definition: {
      ...blank.definition,
      types: [{ id: 'issue', key: 'issue', name: '事项', roleIds: [], workflowIds: [], fieldBindings: [] }],
    },
  })
  const release = await api('POST', draftPath + ':publish', { draftRevision: draft.draftRevision })
  const input = { name: '使用业务线视图 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: release.revision }
  const preview = await api('POST', '/projects:preview', input)
  const project = await api('POST', '/projects', { ...input, previewHash: preview.previewHash })
  const base = '/projects/' + project.id
  await api('PUT', base + '/members/' + actors.viewer, { role: 'viewer' })
  const create = (title, businessLineId) => api('POST', base + '/records', { typeId: 'issue', title, businessLineId })
  const parent = await create('客户交付记录', 'delivery')
  const historical = await create('历史子线记录', 'verification')
  const other = await create('内部工作记录', 'internal')
  const unassigned = await create('待分配工作记录', undefined)
  await api('PUT', directoryPath, {
    revision: directory.revision,
    items: lines.map(line => line.id === 'verification' ? { ...line, active: false } : line),
  })

  async function selectProject(tab) {
    await tab.navigate()
    await tab.pick('当前项目', input.name)
    await tab.hasText('客户交付记录')
  }
  async function visible(tab, included, excluded) {
    await tab.waitFor((included, excluded) => {
      const table = document.querySelector('.records-panel table')
      return table && included.every(title => table.innerText.includes(title)) &&
        excluded.every(title => !table.innerText.includes(title))
    }, included, excluded)
  }
  const admin = await page()
  await selectProject(admin)
  await visible(admin, [parent.title, historical.title, other.title, unassigned.title], [])
  await admin.buttonByName('筛选业务线')
  await admin.pick('业务线筛选方式', '按可复用路由键')
  await admin.pick('选择路由键', 'customer-delivery')
  await admin.click('label', '包含下级业务线')
  await admin.click('label', '包含未分配业务线')
  await admin.buttonByName('筛选业务线')
  await visible(admin, [parent.title, historical.title, unassigned.title], [other.title])
  await admin.click('button', '保存为视图')
  const scope = '[role="dialog"]'
  const nameOfView = '交付及历史子线'
  await admin.field('视图名称', nameOfView, scope)
  await admin.pick('可见范围', '共享视图', false, scope)
  await admin.click(scope + ' button', '保存视图')
  await admin.hasText('已保存视图「' + nameOfView + '」')
  const { items } = await api('GET', base + '/views')
  const saved = items.find(view => view.name === nameOfView)
  assert.ok(saved)
  assert.deepEqual(saved.businessLineFilter, { routingKeys: ['customer-delivery'], includeDescendants: true, includeUnassigned: true })
  const queried = await api('POST', base + '/records:query', { viewId: saved.id }, { role: 'viewer' })
  assert.deepEqual(new Set(queried.items.map(({ id }) => id)), new Set([parent.id, historical.id, unassigned.id]))

  const viewer = await page('viewer')
  await selectProject(viewer)
  await viewer.pick('已保存视图', nameOfView)
  await visible(viewer, [parent.title, historical.title, unassigned.title], [other.title])
  admin.assertHealthy()
  viewer.assertHealthy()
  console.log('business line views: verified browser save and reopen, descendants, archived assignments, unassigned records and server query agreement')
}
