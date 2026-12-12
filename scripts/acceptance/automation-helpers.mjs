import assert from 'node:assert/strict'
import { createProject, publishTemplate } from './harness.mjs'

export async function setupAutomation(api, suffix, definition, automationTemplates) {
  const space = await api('POST', '/spaces', { name: '规则空间 ' + suffix })
  const name = '规则模板 ' + suffix
  const template = await api('POST', '/templates', { spaceId: space.id, name, draftOnly: true })
  const draftPath = '/templates/' + template.id + '/draft'
  const blank = await api('GET', draftPath)
  const saved = await api('PUT', draftPath, {
    draftRevision: blank.draftRevision, name, definition: { ...blank.definition, ...definition }, automationTemplates,
  })
  assert.deepEqual(saved.configuration.automationTemplates.map(item => item.id).sort(), automationTemplates.map(item => item.id).sort())
  for (const preset of automationTemplates) {
    const stored = saved.configuration.automationTemplates.find(item => item.id === preset.id)
    assert.equal(stored.name, preset.name)
    assert.deepEqual(stored.trigger, preset.trigger)
    assert.deepEqual(stored.action, preset.action)
    assert.deepEqual(stored.conditions ?? [], preset.conditions ?? [])
  }
  const release = await publishTemplate(api, draftPath, saved.draftRevision)
  const project = await createProject(api, { name: '规则项目 ' + suffix, spaceId: space.id, templateId: template.id,
    templateRevision: release.revision, templateParts: ['automationTemplates'] })
  const projectPath = '/projects/' + project.id
  const rulesPath = projectPath + '/automation-rules'
  const catalogPath = projectPath + '/automation-templates'
  const catalog = await api('GET', catalogPath)
  assert.equal(catalog.items.length, automationTemplates.length)
  assert.deepEqual((await api('GET', rulesPath)).items, [])
  const scopes = ['events:read', 'work_items:read', 'work_items:write']
  const app = await api('POST', '/applications', { name: '规则应用 ' + suffix, visibility: 'private', scopes })
  const { installation } = await api('POST', '/application-installations', { applicationId: app.id, scopes })
  const installationId = installation.id
  await api('PUT', '/application-installations/' + installationId + '/projects/' + project.id, { role: 'editor' })

  async function activate(preset) {
    const item = catalog.items.find(item => item.id === preset.id)
    assert.equal(item.name, preset.name)
    assert.deepEqual(item.conditions ?? [], preset.conditions ?? [])
    assert.deepEqual(item.trigger, preset.trigger)
    assert.deepEqual(item.action, preset.action)
    assert.equal(item.rule, undefined)
    const rule = await api('POST', catalogPath + '/' + preset.id + ':activate', {
      installationId, expectedConfigRevision: catalog.configRevision,
    })
    assert.deepEqual(rule.trigger, preset.trigger)
    assert.deepEqual(rule.action, preset.action)
    assert.deepEqual(rule.conditions ?? [], preset.conditions ?? [])
    assert.equal(rule.enabled, true)
    assert.equal(rule.installationId, installationId)
    return rule
  }

  return { projectPath, rulesPath, installationId, activate }
}
