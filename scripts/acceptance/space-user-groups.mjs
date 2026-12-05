import assert from 'node:assert/strict'
import { createProjectWithDefinition, startPilot } from './harness.mjs'

const tab = '[aria-label="空间配置栏目"] [role="tab"]'
const dialog = '.mantine-Modal-content[role="dialog"]'
const pilot = await startPilot('space-user-groups')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ api, page, suffix, actors }) {
  const space = await api('POST', '/spaces', { name: '空间用户组 ' + suffix })
  const other = await api('POST', '/spaces', { name: '其他空间 ' + suffix })
  const spacePath = '/spaces/' + space.id
  const directoryPath = spacePath + '/user-groups'
  const rosterPath = spacePath + '/members'
  const initial = await api('GET', directoryPath)
  assert.deepEqual(initial.customGroups, [])
  assert.deepEqual(initial.systemGroups.map(({ id, memberIds }) => [id, memberIds]), [
    ['admin', [actors.admin]], ['member', [actors.admin]],
  ])

  const added = await api('PUT', rosterPath + '/' + actors.memberA, { role: 'member' })
  await api('PUT', rosterPath + '/' + actors.viewer, { role: 'member' })
  await api('GET', directoryPath, undefined, { role: 'viewer', status: 403 })
  await api('POST', directoryPath, { name: '空间外人员', memberIds: [actors.memberB] }, { status: 400 })

  const admin = await page()
  await admin.navigate()
  await admin.click('aside button', '空间配置')
  await admin.pick('当前空间', space.name)
  await admin.click(tab, '用户组管理')
  await admin.hasText('系统用户组')
  await admin.hasText('3 位有效成员')
  const name = '发布审核组'
  await admin.click('button', '新建用户组')
  await admin.field('用户组名称', name, dialog)
  await admin.pick('组成员', added.name, false, dialog)
  await admin.click(dialog + ' button', '保存用户组')
  await admin.hasText('已保存用户组「' + name + '」')

  const group = (await api('GET', directoryPath)).customGroups.find((item) => item.name === name)
  assert.ok(group?.id)
  assert.equal(group.spaceId, space.id)
  const groupPath = directoryPath + '/' + group.id
  assert.deepEqual((await api('GET', groupPath)).memberIds, [actors.memberA])
  assert.ok((await api('GET', spacePath + '/permission-groups')).items.some(({ id }) => id === group.id))
  assert.ok(!(await api('GET', '/spaces/' + other.id + '/permission-groups')).items.some(({ id }) => id === group.id))
  await api('GET', '/spaces/' + other.id + '/user-groups/' + group.id, undefined, { status: 404 })

  const project = await createRestrictedProject(api, space.id, group.id, suffix)
  const projectPath = '/projects/' + project.id
  for (const memberId of [actors.memberA, actors.viewer]) {
    await api('PUT', projectPath + '/members/' + memberId, { role: 'editor' })
  }
  const configRevision = (await api('GET', projectPath + '/record-schema')).configRevision
  const item = await api('POST', projectPath + '/records', {
    typeId: 'common', title: '包含审核说明的事项', values: { review: '审核详情' },
  })
  const privateItem = await api('POST', projectPath + '/records', { typeId: 'private', title: '组内事项' })
  const itemPath = projectPath + '/records/' + item.id
  const privatePath = projectPath + '/records/' + privateItem.id
  const readAs = (path, role, status) => api('GET', path, undefined, { role, status })
  assert.equal((await readAs(itemPath, 'memberA')).values.review, '审核详情')
  assert.equal((await readAs(privatePath, 'memberA')).id, privateItem.id)
  assert.equal((await readAs(itemPath, 'viewer')).values.review, undefined)
  await readAs(privatePath, 'viewer', 404)
  const written = await api('PATCH', itemPath, { revision: item.revision, values: { review: '已审核' } }, { role: 'memberA' })
  assert.equal(written.values.review, '已审核')

  const setActive = async (active, expectedRevision) => {
    await admin.buttonByName('管理用户组 ' + name)
    await admin.click(dialog + ' label', '启用用户组')
    await admin.click(dialog + ' button', '保存用户组')
    await admin.hasText('已保存用户组「' + name + '」')
    const saved = await api('GET', groupPath)
    assert.equal(saved.active, active)
    assert.equal(saved.revision, expectedRevision)
    assert.equal((await api('GET', projectPath + '/record-schema')).configRevision, configRevision)
  }

  await setActive(false, group.revision + 1)
  await readAs(privatePath, 'memberA', 404)
  assert.equal((await readAs(itemPath, 'memberA')).values.review, undefined)
  await api('PATCH', itemPath, { revision: written.revision, values: { review: '已撤权' } }, { role: 'memberA', status: 403 })
  await api('PUT', groupPath, { name, active: true, revision: group.revision, memberIds: [actors.memberA] }, { status: 409 })

  await setActive(true, group.revision + 2)
  assert.equal((await readAs(itemPath, 'memberA')).values.review, '已审核')
  await api('DELETE', rosterPath + '/' + actors.memberA)
  const pruned = await api('GET', groupPath)
  assert.equal(pruned.revision, group.revision + 3)
  assert.deepEqual(pruned.memberIds, [])
  await readAs(privatePath, 'memberA', 404)
  await api('PUT', rosterPath + '/' + actors.memberA, { role: 'member' })
  await readAs(privatePath, 'memberA', 404)
  assert.equal((await readAs(itemPath, 'memberA')).values.review, undefined)
  await copyTemplateWithGroupMapping(api, space.id, project.id, group.id, suffix)
  admin.assertHealthy()
  console.log('PASS space-user-groups: system projection, scoped group, live revocation, safe rejoin, explicit template mapping')
}

async function createRestrictedProject(api, spaceId, groupId, suffix) {
  return createProjectWithDefinition(api, { name: '用户组权限项目 ' + suffix, spaceId }, {
    fields: [{ id: 'review', key: 'review', name: '审核说明', kind: 'text' }],
    types: [
      { id: 'common', key: 'common', name: '公开事项', fieldBindings: [
        { fieldId: 'review', readGroupIds: [groupId], writeGroupIds: [groupId] },
      ], roleIds: [], workflowIds: [] },
      { id: 'private', key: 'private', name: '组内事项', readGroupIds: [groupId], fieldBindings: [], roleIds: [], workflowIds: [] },
    ],
  })
}

async function copyTemplateWithGroupMapping(api, spaceId, projectId, sourceGroupId, suffix) {
  const global = await api('POST', '/tenant/permission-groups', { name: '通用审核组 ' + suffix, memberIds: [] })
  const template = await api('POST', '/templates', { projectId, name: '带空间组的模板 ' + suffix })
  const input = {
    name: '映射权限后的项目 ' + suffix, spaceId, templateId: template.id,
    groupMappings: { [sourceGroupId]: global.id },
  }
  const preview = await api('POST', '/projects:preview', input)
  assert.equal(preview.canCreate, true)
  const destination = await api('POST', '/projects', { ...input, previewHash: preview.previewHash })
  const draft = await api('GET', '/projects/' + destination.id + '/definition-draft')
  assert.deepEqual(draft.configuration.types.find(({ id }) => id === 'private').readGroupIds, [global.id])
}
