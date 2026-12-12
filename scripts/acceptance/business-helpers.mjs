import assert from 'node:assert/strict'
import { createProject } from './harness.mjs'

export async function createFromTemplate(api, input) {
  const project = await createProject(api, input)
  assert.equal(project.templateId, input.templateId)
  assert.equal(project.templateRevision, input.templateRevision)
  return project
}

// A sibling project must stay empty when templates are authored or adopted in the same space.
export async function checkEmptyProject(api, space, suffix) {
  const empty = await createProject(api, { spaceId: space.id, name: '空白对照 ' + suffix })
  const path = '/projects/' + empty.id + '/definition-draft'
  const initial = await api('GET', path)
  assert.deepEqual(initial.configuration.types, [])
  return async () => assert.deepEqual(await api('GET', path), initial)
}

export async function createAndRead(api, records, input, options) {
  const created = await api('POST', records, input, options)
  const listed = (await api('GET', records, undefined, options)).items.find(item => item.id === created.id)
  assert.equal(listed?.title, input.title)
  return api('GET', records + '/' + created.id, undefined, options)
}
