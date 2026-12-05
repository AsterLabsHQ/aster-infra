import assert from 'node:assert/strict'
import { startPilot } from './harness.mjs'

const pilot = await startPilot('business-lines')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ suffix, api, actors }) {
  const space = await api('POST', '/spaces', { name: '交付空间 ' + suffix })
  const directoryPath = '/spaces/' + space.id + '/business-lines'
  assert.deepEqual(await api('GET', directoryPath), { revision: 0, items: [] })
  const items = [
    { id: 'delivery', name: '客户交付', position: 0, active: true },
    { id: 'discovery', name: '需求调研', parentId: 'delivery', position: 0, active: true, routingKey: 'research' },
    { id: 'internal', name: '内部工具', position: 1, active: true },
  ]
  const directory = await api('PUT', directoryPath, { revision: 0, items })
  assert.deepEqual(directory.items.map(({ id, effectiveActive }) => [id, effectiveActive]), [
    ['delivery', true], ['discovery', true], ['internal', true],
  ])

  const name = '通用交付模板 ' + suffix
  const template = await api('POST', '/templates', { spaceId: space.id, name, draftOnly: true })
  const draftPath = '/templates/' + template.id + '/draft'
  const blank = await api('GET', draftPath)
  const workflow = (id, label) => ({
    id, key: id, name: label, initialStatusId: 'open', transitions: [],
    statuses: [{ id: 'open', name: '待处理', category: 'todo' }],
  })
  const draft = await api('PUT', draftPath, {
    draftRevision: blank.draftRevision, name,
    definition: {
      ...blank.definition,
      roles: [{ id: 'lead', key: 'lead', name: '协调人' }],
      workflows: [workflow('ordinary', '常规流程'), workflow('research', '调研流程')],
      types: [{
        id: 'issue', key: 'issue', name: '事项', roleIds: ['lead'], workflowIds: ['ordinary', 'research'],
        defaultWorkflowId: 'ordinary', fieldBindings: [],
        workflowSelectionRules: [{ id: 'research-route', workflowId: 'research', businessLineKey: 'research', conditions: [] }],
        roleDefaultRules: [{ id: 'research-lead', roleId: 'lead', bindingKey: 'research-lead', businessLineKey: 'research' }],
      }],
    },
  })
  const simulation = await api('POST', draftPath + ':simulate', {
    draftRevision: draft.draftRevision, typeId: 'issue', businessLineId: 'discovery',
  })
  assert.equal(simulation.workflowId, 'research')
  assert.equal(simulation.businessLineId, 'discovery')
  const release = await api('POST', draftPath + ':publish', { draftRevision: draft.draftRevision })
  const config = { name: '交付项目 ' + suffix, spaceId: space.id, templateId: template.id, templateRevision: release.revision }
  const preflight = await api('POST', '/projects:preview', config)
  assert.equal(preflight.canCreate, true)
  assert.deepEqual(preflight.dependencies.businessLineRouting, {
    directoryRevision: directory.revision, bindings: [{ key: 'research', businessLineIds: ['discovery'] }],
  })
  const project = await api('POST', '/projects', { ...config, previewHash: preflight.previewHash })
  const projectPath = '/projects/' + project.id
  const recordsPath = projectPath + '/records'
  const editor = { role: 'memberA' }
  await api('PUT', projectPath + '/members/' + actors.memberA, { role: 'editor' })
  const roleDefaults = await api('PUT', projectPath + '/role-default-bindings', {
    expectedRevision: 0, bindings: [{ key: 'research-lead', memberIds: [actors.memberA] }],
  })
  assert.deepEqual(await api('GET', projectPath + '/business-lines', undefined, editor), directory)
  await api('PUT', directoryPath, { revision: directory.revision, items }, { ...editor, status: 404 })

  const command = {
    typeId: 'issue', title: '梳理反馈', businessLineId: 'discovery',
    expectedBusinessLineDirectoryRevision: directory.revision, expectedWorkflowId: 'research',
    expectedRoleDefaultsRevision: roleDefaults.revision,
  }
  const assigned = await api('POST', recordsPath, command, editor)
  const unassigned = await api('POST', recordsPath, { typeId: 'issue', title: '整理笔记' }, editor)
  assert.equal(assigned.businessLineId, 'discovery')
  assert.equal(assigned.workflowId, 'research')
  assert.deepEqual(assigned.roleAssignments.lead, [actors.memberA])
  assert.equal(unassigned.businessLineId, undefined)
  assert.equal(unassigned.workflowId, 'ordinary')
  assert.equal(unassigned.roleAssignments?.lead, undefined)
  const listPath = recordsPath + '?businessLineId=discovery'
  const query = await api('POST', recordsPath + ':query', { businessLineId: 'discovery' }, editor)
  assert.deepEqual(query.items.map(({ id, businessLineId }) => [id, businessLineId]), [[assigned.id, 'discovery']])
  const list = async () => {
    const result = await api('GET', listPath, undefined, editor)
    return result.items.map(({ id }) => id)
  }
  assert.deepEqual(await list(), [assigned.id])

  const archived = await api('PUT', directoryPath, {
    revision: directory.revision,
    items: items.map(item => item.id === 'delivery' ? { ...item, active: false } : item),
  })
  assert.equal(archived.items.find(({ id }) => id === 'discovery').effectiveActive, false)
  assert.deepEqual(await api('GET', projectPath + '/business-lines', undefined, editor), archived)
  const stale = await api('POST', recordsPath, command, { ...editor, status: 409 })
  assert.equal(stale.code, 'stale_business_line_directory_revision')
  const rejected = await api('POST', recordsPath, {
    typeId: 'issue', title: '归入停用目录', businessLineId: 'discovery',
  }, { ...editor, status: 400 })
  assert.equal(rejected.code, 'invalid_business_line')
  await api('PUT', directoryPath, { revision: directory.revision, items }, { status: 409 })
  assert.deepEqual(await list(), [assigned.id])

  const cleared = await api('PATCH', recordsPath + '/' + assigned.id, {
    revision: assigned.revision, businessLineId: '',
  }, editor)
  assert.equal(cleared.businessLineId, undefined)
  assert.equal(cleared.workflowId, 'research')
  assert.deepEqual(cleared.roleAssignments.lead, [actors.memberA])
  assert.deepEqual(await list(), [])
  console.log('business lines: verified directory access, workflow simulation, portable routing, role defaults, filtering and historical workflow pins')
}
