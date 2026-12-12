import assert from 'node:assert/strict'
import { eventually } from './harness.mjs'

export function waitForRead(api, path, matches, role = 'memberA') {
  return eventually(() => api('GET', path, undefined, { role }), matches, `${role} GET ${path} to satisfy ${matches}`)
}

export async function oauthClient(origin, credential, scope) {
  const response = await fetch(origin + '/oauth/token', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
    headers: { Authorization: 'Basic ' + Buffer.from(credential.clientId + ':' + credential.clientSecret).toString('base64') },
    body: new URLSearchParams({ grant_type: 'client_credentials', scope }),
  })
  assert.equal(response.status, 200)
  const token = await response.json()
  assert.equal(token.token_type, 'Bearer')
  assert.ok(token.access_token)
  return { headers: { Authorization: 'Bearer ' + token.access_token } }
}

// Changing a project draft must not change the live endpoints until publication.
export async function setEndpointDisabled(api, projectPath, typeId, disabled, beforePublish) {
  const path = projectPath + '/definition-draft'
  const draft = await api('GET', path)
  const types = draft.configuration.types.map(type => type.id === typeId ? { ...type, disabled } : type)
  const saved = await api('PUT', path, {
    revision: draft.revision, baseProjectRevision: draft.baseProjectRevision,
    configuration: { ...draft.configuration, types },
  })
  const version = { revision: saved.revision, baseProjectRevision: saved.baseProjectRevision }
  const preview = await api('POST', path + ':preview', version)
  assert.deepEqual(preview.issues, [])
  assert.equal(preview.canPublish, true)
  assert.ok(preview.previewHash)
  assert.deepEqual(preview.changes.map(({ kind, id, action }) => [kind, id, action]), [['type', typeId, 'updated']])
  assert.deepEqual(preview.affectedTypes.map(item => item.typeId), [typeId])
  await beforePublish?.()
  const live = await api('POST', path + ':publish', { ...version, previewHash: preview.previewHash })
  assert.equal(live.revision, saved.baseProjectRevision + 1)
  const release = await api('GET', projectPath + '/definition-releases/' + live.revision)
  assert.equal(release.isCurrent, true)
  assert.equal(release.draftRevision, saved.revision)
  assert.equal(release.revision, live.revision)
  assert.equal(release.configuration.revision, live.revision)
  assert.equal(release.configuration.types.find(type => type.id === typeId).disabled ?? false, disabled)
}
