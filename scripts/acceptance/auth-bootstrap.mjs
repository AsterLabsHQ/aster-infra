import assert from 'node:assert/strict'
import { startPilot } from './harness.mjs'

const pilot = await startPilot('auth-bootstrap')
try {
  let tenantId
  for (const [role, memberId] of Object.entries(pilot.actors)) {
    const browser = await pilot.page(role)
    await browser.navigate()
    const identity = await browser.evaluate(async () => {
      const [session, me] = await Promise.all([
        fetch('/open/v1/auth/session'),
        fetch('/open/v1/me'),
      ])
      return {
        sessionStatus: session.status,
        viewerStatus: me.status,
        session: session.ok ? await session.json() : null,
        viewer: me.ok ? await me.json() : null,
      }
    })
    assert.equal(identity.sessionStatus, 200, `${role} member session`)
    assert.equal(identity.viewerStatus, 200, `${role} member identity`)
    assert.equal(identity.session.memberId, memberId)
    assert.equal(identity.viewer.id, memberId)
    assert.ok(identity.session.csrfToken && identity.session.tenantId)
    tenantId ??= identity.session.tenantId
    assert.equal(identity.session.tenantId, tenantId)
    browser.assertHealthy()
  }
  console.log('PASS auth-bootstrap: four browser origins resolve their intended member sessions in the same organization')
} finally {
  await pilot.close()
}