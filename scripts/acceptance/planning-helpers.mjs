import assert from 'node:assert/strict'

// Revisions are scoped to the member who will submit the edit.
export async function planVersion(api, path, role = 'admin') {
  const plan = await api('GET', path, undefined, { role })
  return { recordRevision: plan.recordRevision, revision: plan.settings.revision }
}

export function updatePersonalPlan(api, path, role, { recordRevision, revision }, changes, status = 200) {
  return api('PUT', path, { recordRevision, revision, ...changes }, { role, status })
}

export async function startSchedule(api, path, options, role = 'admin') {
  const preview = await api('POST', path + '/schedule:preview', options, { role })
  assert.match(preview.previewHash, /^[a-f0-9]{64}$/)
  return {
    items: preview.items,
    item(rowId) {
      const item = preview.items.find(row => row.rowId === rowId)
      assert.ok(item, 'Schedule preview missing ' + rowId)
      return item
    },
    async apply(status = 200) {
      const result = await api('POST', path + '/schedule:apply', {
        ...options, previewHash: preview.previewHash,
      }, { role, status })
      if (status !== 200) return result
      assert.ok(result.applicationId && result.changedCount > 0)
      return async () => {
        const undo = await api('POST', path + '/schedule:undo', { applicationId: result.applicationId }, { role })
        assert.equal(undo.changedCount, result.changedCount)
      }
    },
  }
}

export async function inMyWork(api, role, recordId) {
  const seen = new Set()
  let cursor = ''
  do {
    assert.ok(!seen.has(cursor), 'My Work cursor did not advance')
    seen.add(cursor)
    const path = cursor ? '/my-work?cursor=' + encodeURIComponent(cursor) : '/my-work'
    const page = await api('GET', path, undefined, { role })
    if (page.items.some(item => item.record.id === recordId)) return true
    cursor = page.nextCursor
  } while (cursor)
  return false
}
