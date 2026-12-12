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
