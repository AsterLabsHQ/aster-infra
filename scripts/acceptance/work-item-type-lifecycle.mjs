import assert from 'node:assert/strict'
import { createProjectWithDefinition, publishProjectDefinition, startPilot } from './harness.mjs'

const dialog = '.mantine-Modal-content[role="dialog"]'
const pilot = await startPilot('work-item-type-lifecycle')
try {
  await run(pilot)
} finally {
  await pilot.close()
}

async function run({ api, page, suffix }) {
  const space = await api('POST', '/spaces', { name: '类型管理 ' + suffix })
  const kind = (id, name) => ({ id, key: id, name, fieldBindings: [], roleIds: [], workflowIds: [] })
  const retiredKind = '版本缺陷'
  const otherKind = '跟进事项'
  const types = [kind('issue', retiredKind), kind('followup', otherKind)]
  const project = await createProjectWithDefinition(api, { name: '类型启停项目 ' + suffix, spaceId: space.id }, {
    types,
  })
  const projectPath = '/projects/' + project.id
  const configuration = await api('GET', projectPath + '/configuration')
  await api('PUT', projectPath + '/configuration', {
    revision: configuration.revision, modules: configuration.types.map(({ id, name }) => ({ id, typeId: id, name, hidden: false })),
  })
  const createFormPath = projectPath + '/record-types/issue/create-form'
  const recordsPath = projectPath + '/records'
  const previous = await api('POST', recordsPath, { typeId: 'issue', title: '停用前的存量缺陷' })
  const schemaPath = projectPath + '/record-schema'
  const disabled = async () => Boolean((await api('GET', schemaPath)).types.find(({ id }) => id === 'issue').disabled)

  const admin = await page()
  await admin.navigate()
  await admin.pick('当前项目', project.name)
  await admin.waitFor(visibleNavigation, retiredKind)

  const publish = async state => {
    assert.equal(await disabled(), !state)
    await publishProjectDefinition(api, projectPath, { types: [{ ...types[0], disabled: state }, types[1]] })
    await admin.navigate()
    await admin.pick('当前项目', project.name)
  }

  await api('GET', createFormPath)
  await publish(true)
  assert.equal(await disabled(), true)
  await api('GET', createFormPath, undefined, { status: 409 })
  await api('POST', recordsPath, { typeId: 'issue', title: '禁止创建' }, { status: 409 })
  await admin.waitFor(name => ![...document.querySelectorAll('aside nav button')].some(button =>
    button.getClientRects().length > 0 && button.textContent.trim() === name), retiredKind)
  await admin.buttonByName('打开 ' + previous.title)
  await admin.hasText(previous.title)
  assert.equal((await api('GET', recordsPath + '/' + previous.id)).id, previous.id)
  await admin.buttonByName('关闭工作项详情')
  await admin.click('button', '新建工作项')
  await admin.waitFor(scope => {
    const input = [...(document.querySelector(scope)?.querySelectorAll('input') ?? [])].find(element =>
      [...(element.labels ?? [])].some(label => label.textContent.startsWith('工作项类型')))
    if (!input || input.disabled) return false
    input.focus()
    input.click()
    return true
  }, dialog)
  await admin.waitFor(name => [...document.querySelectorAll('[role="option"]')].some(option =>
    option.getClientRects().length > 0 && option.textContent.trim() === name), otherKind)
  assert.equal(await admin.evaluate(name => [...document.querySelectorAll('[role="option"]')].some(option =>
    option.getClientRects().length > 0 && option.textContent.trim() === name), retiredKind), false)
  await admin.buttonByName('关闭新建工作项', dialog)

  await publish(false)
  assert.equal(await disabled(), false)
  await admin.waitFor(visibleNavigation, retiredKind)
  await api('GET', createFormPath)
  await api('POST', recordsPath, { typeId: 'issue', title: '重新启用后创建' })
  await admin.hasText(previous.title)
  admin.assertHealthy()
  console.log('PASS work-item-type-lifecycle: project definition publication, API guard, retained records, restored navigation')
}

function visibleNavigation(name) {
  return [...document.querySelectorAll('aside nav button')].some(button =>
    button.getClientRects().length > 0 && button.textContent.trim() === name)
}
