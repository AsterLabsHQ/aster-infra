import assert from 'node:assert/strict'
import { startPilot } from './harness.mjs'

const pilot = await startPilot('business-line-node-grants')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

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
  const release = await api('POST', draftPath + ':publish', { draftRevision: draft.draftRevision })
  const config = { name: '业务线评审 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: release.revision }
  const preview = await api('POST', '/projects:preview', config)
  const project = await api('POST', '/projects', { ...config, previewHash: preview.previewHash })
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
  const act = (nodeId, command, options) => api('POST', flowPath(item.id) + '/nodes/' + nodeId + ':act', command, options)
  const hint = node(await api('GET', flowPath(item.id), undefined, parentAdmin), 'prepare')
  assert.equal(hint.canOverrideConfirmation, true)
  assert.equal(hint.canConfirm, undefined)
  const command = { revision: item.revision, attempt: 1, action: 'override_confirm', reason: '代办原因仅写入审计' }
  const advanced = await act('prepare', command, parentAdmin)
  assert.equal(node(advanced, 'review').state, 'active')
  const forbidden = await act('review', { ...command, revision: advanced.revision }, { ...parentAdmin, status: 403 })
  assert.equal(forbidden.code, 'business_line_node_override_forbidden')
  const restrictedHint = node(await api('GET', flowPath(item.id), undefined, restrictedAdmin), 'review')
  assert.equal(restrictedHint.canOverrideConfirmation, true)
  assert.deepEqual(restrictedHint.returnTargetNodeIds, ['prepare'])
  const completed = await act('review', { ...command, revision: advanced.revision }, restrictedAdmin)
  assert.equal(completed.status, 'done')
  assert.deepEqual(completed.attempts.find(({ nodeId }) => nodeId === 'review').votes, [])

  await api('PUT', grantsPath('service'), { revision: parentGrant.revision, grants: [] })
  const next = await create()
  const after = node(await api('GET', flowPath(next.id), undefined, parentAdmin), 'prepare')
  assert.equal(after.canOverrideConfirmation, undefined)
  console.log('business line node grants: verified inherited authority, restricted actions, truthful voting and revocation')
}
