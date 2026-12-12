import assert from 'node:assert/strict'
import { publishTemplate, startPilot, submitNode } from './harness.mjs'
import { createFromTemplate } from './business-helpers.mjs'

await run(await startPilot('business-line-management'))

async function run({ suffix, api, actors }) {
  const space = await api('POST', '/spaces', { name: '节点委派空间 ' + suffix })
  const spacePath = '/spaces/' + space.id
  const directoryPath = spacePath + '/business-lines'
  assert.deepEqual((await api('GET', directoryPath)).items, [])
  await api('PUT', spacePath + '/members/' + actors.viewer, { role: 'member' })

  const entries = [
    { id: 'service', name: '服务交付', position: 0, active: true },
    { id: 'review', name: '复审业务', position: 0, active: true, parentId: 'service', routingKey: 'review-lane' },
  ]
  await api('PUT', directoryPath, { revision: 0, items: entries })
  const { items: lines, revision: directoryRevision } = await api('GET', directoryPath)
  const parent = lines.find(({ name }) => name === '服务交付')
  const child = lines.find(({ name }) => name === '复审业务')
  assert.ok(parent?.id && child?.id)
  assert.equal(child.parentId, parent.id)
  assert.equal(child.routingKey, 'review-lane')
  assert.equal(child.effectiveActive, true)

  const rosterPath = line => directoryPath + '/' + encodeURIComponent(line.id) + '/node-grants'
  const { candidates } = await api('GET', rosterPath(parent))
  const memberA = candidates.find(({ id }) => id === actors.memberA)
  const memberB = candidates.find(({ id }) => id === actors.memberB)
  const spaceMembers = await api('GET', spacePath + '/members')
  assert.ok(memberA && memberB)
  assert.ok(!spaceMembers.items.some(({ id }) => id === memberA.id || id === memberB.id))
  const parentGrant = { memberId: memberA.id, role: 'admin', includeDescendants: true }
  const outsideGrant = { memberId: actors.viewer, role: 'admin', includeDescendants: false }
  await api('PUT', rosterPath(parent), { revision: 0, grants: [outsideGrant] })
  const stale = await api('PUT', rosterPath(parent), { revision: 0, grants: [parentGrant] }, { status: 409 })
  assert.equal(stale.code, 'stale_business_line_node_grants_revision')
  const refreshed = await api('GET', rosterPath(parent))
  assert.deepEqual(refreshed.grants, [outsideGrant])
  const inherited = await api('PUT', rosterPath(parent), { revision: refreshed.revision, grants: [parentGrant] })
  assert.deepEqual((await api('GET', rosterPath(parent))).grants, [parentGrant])
  const childGrant = { memberId: memberB.id, role: 'super_admin', includeDescendants: false }
  await api('PUT', rosterPath(child), { revision: 0, grants: [childGrant] })
  assert.deepEqual((await api('GET', rosterPath(child))).grants, [childGrant])
  const viewerLines = await api('GET', directoryPath, undefined, { role: 'viewer' })
  assert.equal(viewerLines.revision, directoryRevision)
  assert.deepEqual(viewerLines.items, lines)
  await api('GET', rosterPath(child), undefined, { role: 'viewer', status: 403 })
  await api('PUT', directoryPath, { revision: directoryRevision, items: entries }, { role: 'viewer', status: 403 })

  const name = '节点委派模板 ' + suffix
  const template = await api('POST', '/templates', { spaceId: space.id, name, draftOnly: true })
  const draftPath = '/templates/' + template.id + '/draft'
  const blank = await api('GET', draftPath)
  await api('PUT', draftPath, {
    draftRevision: blank.draftRevision, name,
    definition: {
      ...blank.definition,
      fields: [{ id: 'evidence', key: 'evidence', name: '复审凭据', kind: 'text' }],
      forms: [{ id: 'review-form', key: 'review-form', name: '复审登记', typeId: 'issue', context: 'transition',
        fields: [{ fieldId: 'evidence', required: true }] }],
      types: [{ id: 'issue', key: 'issue', name: '事项', fieldBindings: [{ fieldId: 'evidence' }],
        roleIds: ['lead'], workflowIds: ['review-flow'], defaultWorkflowId: 'review-flow' }],
      roles: [{ id: 'lead', key: 'lead', name: '负责人', multiple: true }],
      workflows: [{
        id: 'review-flow', key: 'review-flow', name: '评审流程', initialStatusId: 'draft', transitions: [],
        statuses: [{ id: 'draft', name: '待开始', category: 'todo' }, { id: 'active', name: '处理中', category: 'in_progress' },
          { id: 'done', name: '完成', category: 'done' }],
        nodeFlow: {
          startNodeId: 'prepare', inProgressStatusId: 'active', completedStatusId: 'done',
          nodes: [
            { id: 'prepare', name: '事项准备', completion: 'any', roleIds: ['lead'] },
            { id: 'review', name: '业务复审', completion: 'all', roleIds: ['lead'], formId: 'review-form', restricted: true, returnToNodeIds: ['prepare'] },
          ],
          edges: [{ from: 'prepare', to: 'review' }],
        },
      }],
    },
  })
  const draft = await api('GET', draftPath)
  assert.equal(draft.definition.workflows[0].nodeFlow.nodes.find(({ id }) => id === 'review').restricted, true)
  await publishTemplate(api, draftPath, draft.draftRevision)

  const configuration = { name: '节点委派项目 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: 1 }
  const project = await createFromTemplate(api, configuration)
  const projectPath = '/projects/' + project.id
  for (const memberId of [memberA.id, memberB.id, actors.viewer]) {
    await api('PUT', projectPath + '/members/' + memberId, { role: 'editor' })
  }
  const create = title => api('POST', projectPath + '/records', {
    typeId: 'issue', title, businessLineId: child.id, roleAssignments: { lead: [actors.admin, actors.viewer] },
  })
  const item = await create('交付复审项')
  const itemPath = projectPath + '/records/' + item.id
  const flowPath = itemPath + '/node-flow'
  const node = (flow, id) => flow.nodes.find(({ nodeId }) => nodeId === id)
  const state = async (role, id) => node(await api('GET', flowPath, undefined, { role }), id)
  const prepare = await state('memberA', 'prepare')
  assert.equal(prepare.canSubmitOverride, true)
  const advanced = await submitNode(api, itemPath, 'prepare', {
    role: 'memberA', action: 'override_confirm', reason: '替交付负责人完成准备',
  })
  assert.equal(node(advanced, 'review').state, 'active')
  assert.equal(node(advanced, 'review').canSubmitOverride, undefined)
  const blocked = await api('POST', flowPath + '/nodes/review:act', {
    revision: prepare.submissionRevision, attempt: node(advanced, 'review').attempt, action: 'override_confirm', reason: '普通管理员',
  }, { role: 'memberA', status: 403, headers: { 'Idempotency-Key': suffix + '-restricted' } })
  assert.equal(blocked.code, 'business_line_node_override_forbidden')

  // The first countersignature is private until completion.
  const firstVote = await submitNode(api, itemPath, 'review', {
    until: flow => node(flow, 'review').state === 'active',
  })
  assert.equal(node(firstVote, 'review').state, 'active')
  assert.deepEqual(node(firstVote, 'review').confirmedMemberIds, [])
  assert.deepEqual(firstVote.attempts.find(({ nodeId }) => nodeId === 'review').votes, [])

  const reviewFlow = await api('GET', flowPath, undefined, { role: 'memberB' })
  const delegate = node(reviewFlow, 'review')
  assert.equal(reviewFlow.forms['review-form'].fields.find(field => field.id === 'evidence').required, true)
  assert.equal(delegate.canSubmitOverride, true)
  assert.deepEqual(delegate.submitFieldIds, ['evidence'])
  const override = { action: 'override_confirm', reason: '替负责人完成受限复审' }
  // The admission receipt does not guarantee that the completion form is valid.
  const incomplete = await submitNode(api, itemPath, 'review', {
    ...override, role: 'memberB', until: flow => node(flow, 'review').state === 'active',
  })
  assert.equal(incomplete.status, 'active')
  const completed = await submitNode(api, itemPath, 'review', {
    ...override, role: 'memberB', values: { evidence: '复审通过，登记凭据' },
  })
  assert.equal(completed.status, 'done')
  assert.deepEqual(completed.attempts.find(({ nodeId }) => nodeId === 'review').votes, [])
  assert.equal((await api('GET', itemPath)).values.evidence, '复审通过，登记凭据')
  const privateReason = '替负责人完成受限复审'
  const delegateHistory = await api('GET', itemPath + '/history', undefined, { role: 'memberB' })
  assert.ok(delegateHistory.items.some(entry => entry.type === 'work_item.node_confirmation_overridden' &&
    entry.actor.id === memberB.id && entry.changes.some(change => change.after === privateReason)))
  const otherHistory = await api('GET', itemPath + '/history', undefined, { role: 'memberA' })
  assert.ok(!JSON.stringify(otherHistory).includes(privateReason))

  await api('PUT', rosterPath(parent), { revision: inherited.revision, grants: [] })
  assert.deepEqual((await api('GET', rosterPath(parent))).grants, [])
  const next = await create('撤权后交付项目')
  const after = await api('GET', projectPath + '/records/' + next.id + '/node-flow', undefined, { role: 'memberA' })
  assert.equal(node(after, 'prepare').canSubmitOverride, undefined)
  const rejected = await api('POST', projectPath + '/records/' + next.id + '/node-flow/nodes/prepare:act', {
    revision: prepare.submissionRevision, attempt: 1, action: 'override_confirm', reason: '委派已撤销',
  }, { role: 'memberA', status: 403, headers: { 'Idempotency-Key': suffix + '-revoked' } })
  assert.equal(rejected.code, 'business_line_node_override_forbidden')

  console.log('business line management: directory, roster conflict, inherited grants, restricted nodes, required fields, private countersignatures, audit privacy and revocation verified')
}
