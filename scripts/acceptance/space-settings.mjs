import assert from 'node:assert/strict'
import { createProjectWithDefinition, startPilot, submitNode } from './harness.mjs'

await run(await startPilot('space-settings'))

async function run({ suffix, actors, api }) {
  const name = '交付空间 ' + suffix
  const updatedName = '交付协作 ' + suffix
  const space = await api('POST', '/spaces', { name })
  const initialList = await api('GET', '/spaces')
  assert.equal(initialList.items.find(item => item.name === name)?.id, space.id)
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

  await update(initial, { name: updatedName, iconKey: 'code', baseTimeZone: 'Asia/Shanghai', showLateNodes: true })
  const saved = { ...initial, name: updatedName, iconKey: 'code', baseTimeZone: 'Asia/Shanghai', showLateNodes: true, revision: 2 }
  assert.deepEqual(await read(), saved)
  const listed = (await api('GET', '/spaces')).items.find(({ id }) => id === space.id)
  assert.equal(listed.name, updatedName)
  assert.equal(listed.iconKey, 'code')
  assert.deepEqual(await update(saved, {}), saved)

  assert.deepEqual(await read('viewer'), saved)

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
  await submitNode(api, itemPath, 'verify')
  assert.equal((await api('GET', flowPath)).nodes.find(({ nodeId }) => nodeId === 'verify').finishedLate, true)

  const concurrent = await update(saved, { showLateNodes: false })
  assert.equal(concurrent.revision, 3)
  await update(saved, { name: '过期改名' }, { status: 409 })
  assert.deepEqual(await read(), concurrent)
  assert.equal(Boolean((await api('GET', flowPath)).nodes.find(({ nodeId }) => nodeId === 'verify').finishedLate), false)

  const externalName = '跨会话更新 ' + suffix
  await update(concurrent, { name: externalName })
  assert.equal((await read('viewer')).name, externalName)
  console.log('PASS space-settings: administrator, read-only member, stale settings, persisted node completion marker')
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
