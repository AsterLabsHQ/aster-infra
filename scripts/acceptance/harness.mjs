import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'

export async function publishProjectDefinition(api, projectPath, definition) {
  const path = projectPath + '/definition-draft'
  const draft = await api('GET', path)
  const saved = await api('PUT', path, {
    revision: draft.revision,
    baseProjectRevision: draft.baseProjectRevision,
    configuration: { ...draft.configuration, ...definition, revision: draft.configuration.revision },
  })
  const version = { revision: saved.revision, baseProjectRevision: saved.baseProjectRevision }
  const preview = await api('POST', path + ':preview', version)
  assert.equal(preview.canPublish, true, JSON.stringify(preview.issues))
  assert.ok(preview.previewHash, 'Definition preview returned no confirmation hash')
  return api('POST', path + ':publish', { ...version, previewHash: preview.previewHash })
}

export async function publishTemplate(api, draftPath, draftRevision) {
  const preview = await api('POST', draftPath + ':validate', { draftRevision })
  assert.equal(preview.canPublish, true, JSON.stringify(preview.issues))
  assert.equal(preview.draftRevision, draftRevision)
  return api('POST', draftPath + ':publish', { draftRevision })
}

export async function createProject(api, settings) {
  const preview = await api('POST', '/projects:preview', settings)
  assert.equal(preview.canCreate, true, JSON.stringify(preview.issues))
  assert.ok(preview.previewHash, 'Project preview returned no confirmation hash')
  return api('POST', '/projects', { ...settings, previewHash: preview.previewHash }, { status: 201 })
}

export async function createProjectWithDefinition(api, settings, definition) {
  const project = await createProject(api, settings)
  await publishProjectDefinition(api, '/projects/' + project.id, definition)
  return project
}

export class CrossSpaceFieldsTimeout extends Error {}

export async function startPilot(name) {
  const { origin, sessions } = JSON.parse(readFileSync(0, 'utf8'))
  assert.match(origin, /^http:\/\/127\.0\.0\.1(?::\d+)?$/)
  const actors = {}
  for (const role of ['admin', 'memberA', 'memberB', 'viewer']) {
    const session = sessions[role]
    assert.ok(session?.id && session.cookie && session.csrf, `Incomplete fixture for ${role}`)
    actors[role] = session.id
  }
  assert.equal(new Set(Object.values(actors)).size, 4)

  async function api(method, path, body, { role = 'admin', status, headers = {}, raw = false, rawBody = false } = {}) {
    assert.ok(Object.hasOwn(sessions, role), `Unknown acceptance role ${role}`)
    assert.ok(path.startsWith('/'), 'Use a path relative to /open/v1')
    const session = sessions[role]
    const auth = new Headers(headers).has('authorization')
      ? {}
      : { Cookie: session.cookie, 'X-CSRF-Token': session.csrf }
    const response = await fetch(origin + '/open/v1' + path, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(30000),
      headers: {
        ...auth,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : rawBody ? body : JSON.stringify(body),
    })
    const text = await response.text()
    const message = `${role} ${method} ${path}: HTTP ${response.status}`
    if (status === undefined ? !response.ok : status !== response.status) {
      // Only the first capability probe in cross-space-fields may report infra #22.
      if (name === 'cross-space-fields' && role === 'memberA' && method === 'POST' &&
          /^\/projects\/[^/]+\/records\/[^/]+\/related-views\/detail:query$/.test(path) &&
          body?.limit === 1 && Object.keys(body).length === 1 && response.status === 504 &&
          JSON.parse(text)?.code === 'timeout') {
        throw new CrossSpaceFieldsTimeout(`${message}, code=timeout (infra #22)`)
      }
      const detail = response.ok ? '' : text.slice(0, 1500)
      assert.fail(`${message}, expected ${status ?? 'success'} ${detail}`)
    }
    if (raw) return text
    return text ? JSON.parse(text) : undefined
  }

  return { suffix: `${name}-${randomUUID().slice(0, 8)}`, actors, api, origin }
}

export async function eventually(read, matches, description, timeout = 15000) {
  const deadline = Date.now() + timeout
  do {
    const value = await read()
    if (matches(value)) return value
    await new Promise(resolve => setTimeout(resolve, 120))
  } while (Date.now() < deadline)
  assert.fail('Timed out waiting for ' + description)
}

export async function enqueueNode(api, recordPath, nodeId, { role = 'admin', action = 'confirm', ...input } = {}) {
  const path = recordPath + '/node-flow'
  const read = () => api('GET', path, undefined, { role })
  const find = flow => flow.nodes.find(node => node.nodeId === nodeId)
  const node = find(await read())
  assert.ok(node?.submissionRevision, `No submission revision for ${role} on ${nodeId}`)
  const receipt = await api('POST', path + '/nodes/' + nodeId + ':act', {
    revision: node.submissionRevision, attempt: node.attempt, action, ...input,
  }, { role, status: 202, headers: { 'Idempotency-Key': randomUUID() } })
  assert.ok(receipt.id && receipt.acceptedAt)
  return receipt
}

export async function submitNode(api, recordPath, nodeId, { role = 'admin', action = 'confirm', until, ...input } = {}) {
  await enqueueNode(api, recordPath, nodeId, { role, action, ...input })
  const read = () => api('GET', recordPath + '/node-flow', undefined, { role })
  const completed = flow => flow.nodes.some(node => node.nodeId === nodeId && node.state === 'completed')
  return eventually(read, until ?? completed, action + ' on ' + nodeId)
}
