import assert from 'node:assert/strict'
import { createProject } from './harness.mjs'

export async function createFromTemplate(api, input) {
  const project = await createProject(api, input)
  assert.equal(project.templateId, input.templateId)
  assert.equal(project.templateRevision, input.templateRevision)
  return project
}
