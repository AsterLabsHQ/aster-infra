import assert from 'node:assert/strict'
import { startPilot } from './harness.mjs'

const pilot = await startPilot('node-date-coverage')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ api, page, actors, suffix }) {
  const space = await api('POST', '/spaces', { name: '节点日期覆盖 ' + suffix })
  const name = '交付日期模板 ' + suffix
  const template = await api('POST', '/templates', { spaceId: space.id, name, draftOnly: true })
  const draftPath = `/templates/${template.id}/draft`
  const blank = await api('GET', draftPath)
  const kind = (id, name, extras = {}) => ({ id, key: id, name, roleIds: [], workflowIds: [], fieldBindings: [], ...extras })
  const draft = await api('PUT', draftPath, { draftRevision: blank.draftRevision, name, definition: {
    ...blank.definition,
    types: [kind('delivery', '交付', { roleIds: ['lead', 'verifier'], workflowIds: ['flow'], defaultWorkflowId: 'flow' }),
      kind('task', '只读边界任务', { isTask: true, actionPolicy: { update: { creator: true } } }),
      kind('private-task', '受限边界任务', { isTask: true, visibility: 'participants' })],
    roles: [{ id: 'lead', key: 'lead', name: '交付负责人' }, { id: 'verifier', key: 'verifier', name: '复核负责人' }],
    workflows: [{ id: 'flow', key: 'flow', name: '交付流程', initialStatusId: 'todo', transitions: [], statuses: [
      { id: 'todo', name: '待处理', category: 'todo' }, { id: 'active', name: '进行中', category: 'in_progress' },
      { id: 'done', name: '已完成', category: 'done' },
    ], nodeFlow: { startNodeId: 'review', inProgressStatusId: 'active', completedStatusId: 'done',
      nodes: [{ id: 'review', name: '交付评审', completion: 'any', roleIds: ['lead'] },
        { id: 'verify', name: '受限复核', completion: 'any', roleIds: ['verifier'], restricted: true }],
      edges: [{ from: 'review', to: 'verify' }] } }],
  } })
  const release = await api('POST', `${draftPath}:publish`, { draftRevision: draft.draftRevision })
  const config = { name: '日期覆盖交付 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: release.revision }
  const preview = await api('POST', '/projects:preview', config)
  const project = await api('POST', '/projects', { ...config, previewHash: preview.previewHash })
  const projectPath = `/projects/${project.id}`
  await api('PUT', `${projectPath}/members/${actors.memberA}`, { role: 'editor' })
  await api('PUT', `${projectPath}/members/${actors.viewer}`, { role: 'viewer' })
  const root = await api('POST', `${projectPath}/records`, { typeId: 'delivery', title: '节点覆盖计划',
    roleAssignments: { lead: [actors.memberA], verifier: [actors.admin] } })
  const rootPath = `${projectPath}/records/${root.id}`
  const planPath = `${rootPath}/plan`
  const before = { startDate: '2026-12-08', dueDate: '2026-12-10', estimateMinutes: 75 }
  await api('PUT', planPath, { recordRevision: root.revision, revision: 0, milestones: [],
    nodeSchedules: [{ nodeId: 'review', schedule: before }] })
  const task = (title, startDate, dueDate, node = 'review', typeId = 'task') => api('POST', `${projectPath}/records`, {
    typeId, ownerId: root.id, ...(node ? { ownerNodeId: node } : {}), title, schedule: { startDate, dueDate },
  })
  const first = await task('前段固定任务', '2026-12-07', '2026-12-09')
  const second = await task('后段固定任务', '2026-12-09', '2026-12-11')
  await task('普通子任务日期范围', '2026-12-01', '2026-12-30', '')
  const getSchedule = async () => (await api('GET', planPath)).settings.nodeSchedules.find(({ nodeId }) => nodeId === 'review').schedule

  const editor = await page('memberA')
  const viewer = await page('viewer')
  await openPlan(editor)
  await openPlan(viewer)
  assert.equal(await viewer.evaluate(() => Boolean(document.querySelector('button[aria-label="覆盖子任务日期 交付评审"]'))), false)
  assert.equal(await editor.evaluate(() => Boolean(document.querySelector('button[aria-label="覆盖子任务日期 受限复核"]'))), false)
  const form = 'form[aria-label="覆盖子任务日期"]'
  await editor.buttonByName('覆盖子任务日期 交付评审')
  await editor.click(`${form} button`, '预览排期')
  await expectProposal('2026-12-07', '2026-12-11')
  assert.deepEqual(await getSchedule(), before)

  const added = await task('预览后新增的固定任务', '2026-12-04', '2026-12-07')
  await editor.click(`${form} button`, '应用排期')
  await editor.hasText('请更新预览后再应用。')
  assert.deepEqual(await getSchedule(), before)
  await editor.click(`${form} button`, '更新预览')
  await expectProposal('2026-12-04', '2026-12-11')
  await editor.click(`${form} button`, '应用排期')
  await editor.hasText('已应用排期。')
  assert.deepEqual(await getSchedule(), { startDate: '2026-12-04', dueDate: '2026-12-11', estimateMinutes: 75 })
  for (const item of [first, second, added]) {
    const current = await api('GET', `${projectPath}/records/${item.id}`)
    assert.deepEqual(current.schedule, item.schedule)
    assert.equal(current.revision, item.revision)
  }

  await editor.click('button', '撤回排期')
  await editor.hasText('已撤回排期。')
  assert.deepEqual(await getSchedule(), before)

  await task('隐藏的日期边界名称', '2026-12-01', '2026-12-31', 'review', 'private-task')
  await editor.buttonByName('覆盖子任务日期 交付评审')
  await editor.click(`${form} button`, '预览排期')
  await editor.hasText('无法对当前计划表进行完整排期，请检查计划范围和依赖')
  assert.equal(await editor.evaluate(() => document.body.innerText.includes('隐藏的日期边界名称')), false)
  assert.deepEqual(await getSchedule(), before)
  editor.assertHealthy()
  viewer.assertHealthy()
  console.log('node date coverage: fixed children, permission hints, preview staleness, apply, undo, hidden scope')

  async function openPlan(browser) {
    await browser.navigate()
    await browser.pick('当前项目', project.name)
    await browser.click('button.record-name', root.title)
    await browser.click('label', '计划表')
    await browser.waitFor(() => Boolean(document.querySelector('[aria-label="工作项计划表"]')))
    await browser.hasText('交付评审')
  }

  async function expectProposal(start, due) {
    await editor.waitFor((start, due) => {
      const preview = document.querySelector('[aria-label="节点日期覆盖预览"]')
      return preview?.innerText.includes(start) && preview.innerText.includes(due)
    }, start, due)
  }
}
