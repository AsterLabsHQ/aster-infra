import assert from 'node:assert/strict'
import { publishTemplate, startPilot, submitNode } from './harness.mjs'
import { createFromTemplate } from './business-helpers.mjs'

await run(await startPilot('business-line-node-grants'))

async function run({ suffix, api, actors }) {
  const space = await api('POST', '/spaces', { name: '审批协作空间 ' + suffix })
  const directoryPath = '/spaces/' + space.id + '/business-lines'
  await api('PUT', directoryPath, { revision: 0, items: [
    { id: 'service', name: '服务交付', position: 0, active: true },
    { id: 'review', parentId: 'service', name: '评审', position: 0, active: true },
  ] })
  const grantsPath = (lineId) => directoryPath + '/' + lineId + '/node-grants'
  const grants = [{ memberId: actors.memberA, role: 'admin', includeDescendants: true }]
  const parentGrant = await api('PUT', grantsPath('service'), { revision: 0, grants })
  await api('PUT', grantsPath('review'), { revision: 0, grants: [{ memberId: actors.memberB, role: 'super_admin' }] })
  assert.equal(parentGrant.grants[0].includeDescendants, true)
  const stale = await api('PUT', grantsPath('service'), { revision: 0, grants: [] }, { status: 409 })
  assert.equal(stale.code, 'stale_business_line_node_grants_revision')

  const name = '评审授权模板 ' + suffix
  const template = await api('POST', '/templates', { spaceId: space.id, name, draftOnly: true })
  const draftPath = '/templates/' + template.id + '/draft'
  const blank = await api('GET', draftPath)
  const draft = await api('PUT', draftPath, {
    draftRevision: blank.draftRevision, name,
    definition: {
      ...blank.definition,
      types: [{ id: 'issue', key: 'issue', name: '事项', fieldBindings: [], roleIds: ['lead'], workflowIds: ['review-flow'], defaultWorkflowId: 'review-flow' }],
      roles: [{ id: 'lead', key: 'lead', name: '负责人' }],
      workflows: [{
        id: 'review-flow', key: 'review-flow', name: '评审流程', initialStatusId: 'draft', transitions: [],
        statuses: [{ id: 'draft', name: '待开始', category: 'todo' }, { id: 'active', name: '处理中', category: 'in_progress' },
          { id: 'done', name: '完成', category: 'done' }],
        nodeFlow: {
          startNodeId: 'prepare', inProgressStatusId: 'active', completedStatusId: 'done',
          nodes: [
            { id: 'prepare', name: '准备', completion: 'any', roleIds: ['lead'] },
            { id: 'review', name: '会签', completion: 'all', roleIds: ['lead'], restricted: true, returnToNodeIds: ['prepare'] },
          ],
          edges: [{ from: 'prepare', to: 'review' }],
        },
      }],
    },
  })
  const release = await publishTemplate(api, draftPath, draft.draftRevision)
  const config = { name: '业务线评审 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: release.revision }
  const project = await createFromTemplate(api, config)
  const projectPath = '/projects/' + project.id
  const parentAdmin = { role: 'memberA' }
  const restrictedAdmin = { role: 'memberB' }
  await api('PUT', projectPath + '/members/' + actors.memberA, { role: 'editor' })
  await api('PUT', projectPath + '/members/' + actors.memberB, { role: 'editor' })
  await api('GET', grantsPath('review'), undefined, { ...restrictedAdmin, status: 404 })
  const create = () => api('POST', projectPath + '/records', {
    typeId: 'issue', title: '复审事项', businessLineId: 'review', roleAssignments: { lead: [actors.admin] },
  })
  const item = await create()
  const flowPath = (id) => projectPath + '/records/' + id + '/node-flow'
  const node = (flow, id) => flow.nodes.find(({ nodeId }) => nodeId === id)
  const hint = node(await api('GET', flowPath(item.id), undefined, parentAdmin), 'prepare')
  assert.equal(hint.canSubmitOverride, true)
  assert.equal(hint.canSubmit, undefined)
  const action = 'override_confirm'
  const reason = '代办原因仅写入审计'
  const recordPath = projectPath + '/records/' + item.id
  const advanced = await submitNode(api, recordPath, 'prepare', { ...parentAdmin, action, reason })
  assert.equal(node(advanced, 'review').state, 'active')
  const forbidden = await api('POST', flowPath(item.id) + '/nodes/review:act', {
    revision: hint.submissionRevision, attempt: 1, action, reason,
  }, { ...parentAdmin, status: 403, headers: { 'Idempotency-Key': suffix + '-forbidden' } })
  assert.equal(forbidden.code, 'business_line_node_override_forbidden')
  const restrictedHint = node(await api('GET', flowPath(item.id), undefined, restrictedAdmin), 'review')
  assert.equal(restrictedHint.canSubmitOverride, true)
  assert.deepEqual(restrictedHint.returnTargetNodeIds, ['prepare'])
  const completed = await submitNode(api, recordPath, 'review', { ...restrictedAdmin, action, reason })
  assert.equal(completed.status, 'done')
  assert.deepEqual(completed.attempts.find(({ nodeId }) => nodeId === 'review').votes, [])

  await api('PUT', grantsPath('service'), { revision: parentGrant.revision, grants: [] })
  const next = await create()
  const after = node(await api('GET', flowPath(next.id), undefined, parentAdmin), 'prepare')
  assert.equal(after.canSubmitOverride, undefined)
  console.log('business line node grants: verified inherited authority, restricted actions, truthful voting and revocation')
}
