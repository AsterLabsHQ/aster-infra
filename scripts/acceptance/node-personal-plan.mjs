import assert from 'node:assert/strict'
import { createProject, startPilot } from './harness.mjs'
import { updatePersonalPlan } from './planning-helpers.mjs'

await run(await startPilot('node-personal-plan'))

async function run({ api, actors, suffix }) {
  const space = await api('POST', '/spaces', { name: '多人排期空间 ' + suffix })
  const name = '交付排期模板 ' + suffix
  const template = await api('POST', '/templates', {
    spaceId: space.id, name, draftOnly: true,
  })
  const draftPath = `/templates/${template.id}/draft`
  const blank = await api('GET', draftPath)
  await api('PUT', draftPath, { draftRevision: blank.draftRevision, name, definition: {
    ...blank.definition,
    types: [{ id: 'delivery', key: 'delivery', name: '交付', fieldBindings: [], roleIds: ['reviewer'],
      workflowIds: ['delivery-flow'], defaultWorkflowId: 'delivery-flow' }],
    roles: [{ id: 'reviewer', key: 'reviewer', name: '交付负责人', multiple: true }],
    workflows: [{ id: 'delivery-flow', key: 'delivery-flow', name: '交付流程', initialStatusId: 'todo', transitions: [], statuses: [
      { id: 'todo', name: '待处理', category: 'todo' }, { id: 'active', name: '进行中', category: 'in_progress' },
      { id: 'done', name: '已完成', category: 'done' },
    ], nodeFlow: { startNodeId: 'review', inProgressStatusId: 'active', completedStatusId: 'done',
      nodes: [{ id: 'review', name: '交付评审', defaultScheduleMode: 'per_person', completion: 'all', roleIds: ['reviewer'] }], edges: [] } }],
  } })
  const authored = await api('GET', draftPath)
  assert.equal(authored.definition.workflows[0].nodeFlow.nodes[0].defaultScheduleMode, 'per_person')
  const release = await api('POST', draftPath + ':publish', { draftRevision: authored.draftRevision })
  const input = { name: '交付排期 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: release.revision }
  const project = await createProject(api, input)
  const projectPath = `/projects/${project.id}`
  for (const role of ['memberA', 'memberB', 'viewer']) {
    await api('PUT', `${projectPath}/members/${actors[role]}`, { role: role === 'viewer' ? 'viewer' : 'editor' })
  }
  const item = await api('POST', `${projectPath}/records`, { typeId: 'delivery', title: '多人排期交付',
    roleAssignments: { reviewer: [actors.memberA, actors.memberB] } })
  const itemPath = `${projectPath}/records/${item.id}`
  const personalPath = `${itemPath}/nodes/review/personal-plan`
  const personal = role => api('GET', personalPath, undefined, { role })
  const save = (role, snapshot, changes, status) => updatePersonalPlan(api, personalPath, role, snapshot, changes, status)
  const stale = await personal('memberB')
  const first = await personal('memberA')
  assert.equal(first.mode, 'per_person')
  assert.equal(first.configuredMode, 'per_person')
  assert.match(first.revision, /^[0-9a-f]{64}$/)
  assert.equal(first.canEditOwn, true)
  await save('memberA', first, { schedule: { startDate: '2026-12-03', dueDate: '2026-12-04', estimateMinutes: 90 } })
  const afterA = await personal('memberA')
  assert.deepEqual(afterA.ownSchedule, { startDate: '2026-12-03', dueDate: '2026-12-04', estimateMinutes: 90 })
  assert.deepEqual(afterA.summary, afterA.ownSchedule)
  assert.equal(afterA.contributorCount, 1)

  const change = { schedule: { startDate: '2026-12-02', dueDate: '2026-12-08', estimateMinutes: 150 } }
  assert.equal((await save('memberB', stale, change, 409)).code, 'stale_node_personal_plan_revision')
  await save('memberB', await personal('memberB'), change)
  const afterB = await personal('memberB')
  assert.deepEqual(afterB.ownSchedule, { startDate: '2026-12-02', dueDate: '2026-12-08', estimateMinutes: 150 })
  assert.deepEqual(afterB.summary, { startDate: '2026-12-02', dueDate: '2026-12-08', estimateMinutes: 240 })
  assert.equal(afterB.contributorCount, 2)
  const readOnly = await personal('viewer')
  assert.deepEqual(readOnly.summary, afterB.summary)
  assert.equal(readOnly.ownSchedule, undefined)
  assert.equal(readOnly.canEditOwn, false)
  assert.equal(readOnly.canChangeMode, false)
  assert.equal((await save('viewer', readOnly, change, 403)).code, 'project_read_only')
  await save('memberB', afterB, { schedule: null })
  const afterClear = await personal('memberB')
  assert.equal(afterClear.ownSchedule, undefined)
  assert.deepEqual(afterClear.summary, afterA.summary)

  await save('memberB', afterClear, { mode: 'node_total' })
  assert.equal((await personal('memberA')).ownSchedule, undefined)
  await save('memberB', await personal('memberB'), { mode: 'per_person' })
  assert.deepEqual((await personal('memberA')).ownSchedule, afterA.ownSchedule)
  console.log('node personal planning: published template default, two editors, stale refresh, read-only summary, clear and mode preservation')
}
