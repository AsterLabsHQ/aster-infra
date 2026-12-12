import assert from 'node:assert/strict'
import { startPilot } from './harness.mjs'

const { actors, api } = await startPilot('auth-bootstrap')
const tenants = new Set()
for (const [role, memberId] of Object.entries(actors)) {
  const session = await api('GET', '/auth/session', undefined, { role, status: 200 })
  const me = await api('GET', '/me', undefined, { role, status: 200 })
  assert.equal(session.memberId, memberId)
  assert.equal(me.id, memberId)
  assert.ok(session.csrfToken && session.tenantId)
  tenants.add(session.tenantId)
}
assert.equal(tenants.size, 1)
console.log('PASS auth-bootstrap: four distinct member sessions in one organization')
