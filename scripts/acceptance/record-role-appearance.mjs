import assert from 'node:assert/strict'
import { publishTemplate, startPilot, submitNode } from './harness.mjs'
import { createFromTemplate } from './business-helpers.mjs'

await run(await startPilot('record-role-appearance'))

async function run({ suffix, actors, api }) {
  const space = await api('POST', '/spaces', { name: '工单角色空间 ' + suffix })
  const template = await api('POST', '/templates', {
    spaceId: space.id, name: '工单角色模板 ' + suffix, draftOnly: true,
  })
  const draftPath = '/templates/' + template.id + '/draft'
  const blank = await api('GET', draftPath)
  const draft = await api('PUT', draftPath, {
    name: template.name, draftRevision: blank.draftRevision,
    definition: {
      ...blank.definition,
      roles: [
        { id: 'reviewer', key: 'reviewer', name: '评审人' },
        { id: 'owner', key: 'owner', name: '固定负责人' },
        { id: 'advisor', key: 'advisor', name: '协作顾问' },
      ],
      types: [{
        id: 'issue', key: 'issue', name: '评审工单', roleIds: ['reviewer', 'owner', 'advisor'],
        fieldBindings: [], workflowIds: ['review'], defaultWorkflowId: 'review',
        roleAppearancePolicies: { reviewer: { mode: 'always', allowOverride: true }, advisor: { mode: 'manual' } },
        roleDefaultRules: [
          { id: 'reviewer', roleId: 'reviewer', bindingKey: 'reviewer' },
          { id: 'owner', roleId: 'owner', bindingKey: 'owner' },
          { id: 'advisor', roleId: 'advisor', bindingKey: 'advisor' },
        ],
      }],
      workflows: [{
        id: 'review', key: 'review', name: '双人会签', initialStatusId: 'open', transitions: [],
        statuses: [{ id: 'open', name: '待处理', category: 'todo' }, { id: 'active', name: '进行中', category: 'in_progress' },
          { id: 'done', name: '已完成', category: 'done' }],
        nodeFlow: { startNodeId: 'check', inProgressStatusId: 'active', completedStatusId: 'done',
          nodes: [{ id: 'check', name: '评审确认', completion: 'all', roleIds: ['reviewer', 'owner'] }], edges: [] },
      }],
    },
  })
  await publishTemplate(api, draftPath, draft.draftRevision)
  const config = { name: '工单角色项目 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: 1 }
  const project = await createFromTemplate(api, config)
  const base = '/projects/' + project.id
  for (const id of [actors.memberA, actors.memberB, actors.viewer]) {
    await api('PUT', base + '/members/' + id, { role: id === actors.viewer ? 'viewer' : 'editor' })
  }
  await api('PUT', base + '/role-default-bindings', {
    expectedRevision: 0, bindings: [
      { key: 'reviewer', memberIds: [actors.memberB] },
      { key: 'owner', memberIds: [actors.memberA] },
      { key: 'advisor', memberIds: [actors.memberB] },
    ],
  })
  const item = await api('POST', base + '/records', { typeId: 'issue', title: '角色变更验收工单' })
  const itemPath = base + '/records/' + item.id
  const flowPath = itemPath + '/node-flow'
  const flow = role => api('GET', flowPath, undefined, { role })
  const node = ledger => ledger.nodes.find(({ nodeId }) => nodeId === 'check')
  const votes = ledger => ledger.attempts.find(({ nodeId }) => nodeId === 'check').votes
  const roles = record => (record.roleDefinitions ?? []).map(({ id }) => id).sort()
  assert.deepEqual(roles(item), ['owner', 'reviewer'])
  const form = await api('GET', itemPath + '/detail-form', undefined, { role: 'memberA' })
  assert.deepEqual(form.roleAppearanceOptions.map(({ roleId, active }) => [roleId, active]).sort(), [
    ['advisor', false], ['reviewer', true],
  ])
  const view = await api('GET', itemPath + '/detail-form', undefined, { role: 'viewer' })
  assert.equal(view.roleAppearanceOptions, undefined)

  const readAs = role => api('GET', itemPath, undefined, { role })
  const reviewer = node(await flow('memberB'))
  assert.equal(reviewer.canSubmit, true)
  // A single round-bound opinion is acknowledged but remains private.
  const pending = await submitNode(api, itemPath, 'check', { role: 'memberB', until: ledger => node(ledger).state === 'active' })
  assert.equal(node(pending).state, 'active')
  assert.deepEqual(node(pending).confirmedMemberIds, [])
  assert.deepEqual(votes(pending), [])

  await api('PATCH', itemPath, { revision: (await readAs('viewer')).revision, roleAppearanceOverrides: { reviewer: false } },
    { role: 'viewer', status: 403 })
  const editor = { role: 'memberA' }
  const before = await readAs('memberA')
  const removed = await api('PATCH', itemPath, {
    revision: before.revision, roleAppearanceOverrides: { reviewer: false, advisor: true },
  }, editor)
  assert.notEqual(removed.revision, before.revision)
  assert.deepEqual(roles(removed), ['advisor', 'owner'])
  assert.deepEqual(removed.roleAssignments, { owner: [actors.memberA] })
  const noVote = await flow('memberB')
  assert.equal(node(noVote).canSubmit, undefined)
  assert.deepEqual(node(noVote).confirmedMemberIds, [])
  assert.deepEqual(votes(noVote), [])
  await api('POST', flowPath + '/nodes/check:act', {
    revision: reviewer.submissionRevision, attempt: node(noVote).attempt, action: 'confirm',
  }, { role: 'memberB', status: 403, headers: { 'Idempotency-Key': suffix + '-removed' } })
  const history = await api('GET', itemPath + '/history')
  const appearance = history.items.find(row => row.type === 'work_item.role_appearance_changed')
  assert.deepEqual(appearance.data, { activatedRoleIds: ['advisor'], deactivatedRoleIds: ['reviewer'] })
  await api('PATCH', itemPath, { revision: (await readAs('admin')).revision, title: '并发修改后的评审工单' })
  const enable = revision => ({ revision, roleAppearanceOverrides: { reviewer: true } })
  const stale = await api('PATCH', itemPath, enable(removed.revision), { ...editor, status: 409 })
  assert.equal(stale.code, 'stale_revision')
  const newer = await readAs('memberA')
  assert.deepEqual(roles(newer), ['advisor', 'owner'])
  const enabled = await api('PATCH', itemPath, enable(newer.revision), editor)
  assert.deepEqual(roles(enabled), ['advisor', 'owner', 'reviewer'])
  assert.deepEqual(enabled.roleAssignments, { owner: [actors.memberA] })
  assert.equal(node(await flow('memberB')).canSubmit, undefined)
  const noOp = await api('PATCH', itemPath, {
    revision: enabled.revision, roleAppearanceOverrides: { reviewer: true },
  }, { role: 'memberA' })
  assert.equal(noOp.revision, enabled.revision)
  const admin = await readAs('admin')
  await api('PATCH', itemPath, { revision: admin.revision, roleAppearanceOverrides: { owner: false } }, { status: 400 })
  await api('PATCH', itemPath, {
    revision: admin.revision, roleAssignments: { owner: [actors.memberA], reviewer: [actors.memberB] },
  })
  assert.equal(node(await flow('memberB')).canSubmit, true)
  const waiting = await submitNode(api, itemPath, 'check', { role: 'memberA', until: ledger => node(ledger).state === 'active' })
  assert.deepEqual(votes(waiting), [])
  const complete = await submitNode(api, itemPath, 'check', { role: 'memberB' })
  assert.deepEqual(new Set(votes(complete).map(vote => vote.memberId)), new Set([actors.memberA, actors.memberB]))
  console.log('record role appearance: private countersignatures, entitlement loss and recovery, immutable policy, revision conflict and audit verified')
}
