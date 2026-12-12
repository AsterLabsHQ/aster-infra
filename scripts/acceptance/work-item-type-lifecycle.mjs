import assert from 'node:assert/strict'
import { createProjectWithDefinition, publishProjectDefinition, startPilot } from './harness.mjs'

await run(await startPilot('work-item-type-lifecycle'))

async function run({ api, suffix }) {
  const space = await api('POST', '/spaces', { name: '类型管理 ' + suffix })
  const kind = (id, name) => ({ id, key: id, name, fieldBindings: [], roleIds: [], workflowIds: [] })
  const retiredKind = '版本缺陷'
  const otherKind = '跟进事项'
  const types = [kind('issue', retiredKind), kind('followup', otherKind)]
  const project = await createProjectWithDefinition(api, { name: '类型启停项目 ' + suffix, spaceId: space.id }, {
    types,
  })
  const projectPath = '/projects/' + project.id
  const createFormPath = projectPath + '/record-types/issue/create-form'
  const recordsPath = projectPath + '/records'
  const previous = await api('POST', recordsPath, { typeId: 'issue', title: '停用前的存量缺陷' })
  const schemaPath = projectPath + '/record-schema'
  const disabled = async () => Boolean((await api('GET', schemaPath)).types.find(({ id }) => id === 'issue').disabled)

  const publish = async state => {
    assert.equal(await disabled(), !state)
    await publishProjectDefinition(api, projectPath, { types: [{ ...types[0], disabled: state }, types[1]] })
  }

  await api('GET', createFormPath)
  await publish(true)
  assert.equal(await disabled(), true)
  await api('GET', createFormPath, undefined, { status: 409 })
  await api('POST', recordsPath, { typeId: 'issue', title: '禁止创建' }, { status: 409 })
  assert.equal((await api('GET', recordsPath + '/' + previous.id)).id, previous.id)
  await api('POST', recordsPath, { typeId: 'followup', title: '其他类型仍可创建' }, { status: 201 })

  await publish(false)
  assert.equal(await disabled(), false)
  await api('GET', createFormPath)
  await api('POST', recordsPath, { typeId: 'issue', title: '重新启用后创建' })
  assert.equal((await api('GET', recordsPath + '/' + previous.id)).title, previous.title)
  console.log('PASS work-item-type-lifecycle: project definition publication, API guard, retained records, re-enabled creation')
}
