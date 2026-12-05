import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

const fixtureActors = {
  memberA: process.env.ONES_ACCEPTANCE_MEMBER_A_ID,
  memberB: process.env.ONES_ACCEPTANCE_MEMBER_B_ID,
  viewer: process.env.ONES_ACCEPTANCE_VIEWER_ID,
}

const origins = {
  admin: process.env.ONES_ACCEPTANCE_ADMIN_URL ?? 'http://127.0.0.1:5174',
  memberA: process.env.ONES_ACCEPTANCE_MEMBER_A_URL ?? 'http://127.0.0.1:5175',
  memberB: process.env.ONES_ACCEPTANCE_MEMBER_B_URL ?? 'http://127.0.0.1:5176',
  viewer: process.env.ONES_ACCEPTANCE_VIEWER_URL ?? 'http://127.0.0.1:5177',
}

const debuggerURL = process.env.ONES_ACCEPTANCE_CDP_URL ?? 'http://127.0.0.1:9237'

function originOf(role) {
  assert.ok(Object.hasOwn(origins, role), `Unknown acceptance role ${role}`)
  return origins[role]
}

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

export async function createProjectWithDefinition(api, settings, definition) {
  const project = await api('POST', '/projects', settings)
  await publishProjectDefinition(api, '/projects/' + project.id, definition)
  return project
}

export async function startPilot(name) {
  const tabs = []
  const suffix = `${name}-${randomUUID().slice(0, 8)}`

  async function api(method, path, body, { role = 'admin', status, headers = {} } = {}) {
    assert.ok(path.startsWith('/'), 'Use a path relative to /open/v1')
    const response = await fetch(originOf(role) + '/open/v1' + path, {
      method,
      headers: body === undefined ? headers : { 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await response.text()
    const message = `${role} ${method} ${path}: HTTP ${response.status} ${text}`
    if (status === undefined) assert.ok(response.ok, message)
    else assert.equal(response.status, status, message)
    return text ? JSON.parse(text) : undefined
  }

  async function page(role = 'admin') {
    const tab = await openPage(role, originOf(role))
    tabs.push(tab)
    return tab
  }

  async function close() {
    await Promise.allSettled(tabs.map(tab => tab.close()))
  }

  const admin = process.env.ONES_ACCEPTANCE_ADMIN_MEMBER_ID || (await api('GET', '/me'))?.id
  assert.ok(typeof admin === 'string' && admin.length > 0, 'The admin acceptance origin returned no member ID')
  assert.ok(Object.values(fixtureActors).every(Boolean), 'The acceptance runner must provision all fixture members')
  return { suffix, actors: { admin, ...fixtureActors }, api, page, close }
}

async function openPage(role, origin) {
  const target = await fetch(`${debuggerURL}/json/new?about:blank`, { method: 'PUT' })
  assert.ok(target.ok, `Could not open the acceptance browser for ${role}: HTTP ${target.status}`)
  const { id, webSocketDebuggerUrl } = await target.json()
  const socket = new WebSocket(webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true })
    socket.addEventListener('error', reject, { once: true })
  })
  let sequence = 0
  let closed = false
  const pending = new Map()
  const errors = []
  const recentRequests = new Map()

  socket.addEventListener('message', ({ data }) => {
    const reply = JSON.parse(data)
    if (reply.method === 'Runtime.exceptionThrown') {
      const detail = reply.params.exceptionDetails
      errors.push(detail.exception?.description ?? detail.text)
    }
    const params = reply.params
    if (reply.method === 'Network.requestWillBeSent') {
      const path = new URL(params.request.url).pathname
      if (path.startsWith('/open/')) {
        recentRequests.set(params.requestId, { method: params.request.method, path, result: 'pending' })
        if (recentRequests.size > 16) recentRequests.delete(recentRequests.keys().next().value)
      }
    }
    const request = recentRequests.get(params?.requestId)
    if (request && reply.method === 'Network.responseReceived') request.result = `HTTP ${params.response.status}`
    if (request && reply.method === 'Network.loadingFailed') request.result = params.errorText
    const task = pending.get(reply.id)
    if (!task) return
    pending.delete(reply.id)
    clearTimeout(task.timeout)
    if (reply.error) task.reject(new Error(reply.error.message))
    else task.resolve(reply.result)
  })
  socket.addEventListener('close', () => {
    for (const task of pending.values()) {
      clearTimeout(task.timeout)
      task.reject(new Error(`${role} browser disconnected`))
    }
    pending.clear()
  })

  function cdp(method, params = {}) {
    const id = ++sequence
    const timeoutError = new Error(`${role} browser timed out on ${method}`)
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        pending.delete(id)
        reject(timeoutError)
      }, 15000)
      pending.set(id, { resolve, reject, timeout })
      socket.send(JSON.stringify({ id, method, params }))
    })
  }

  async function evaluate(fn, ...args) {
    const result = await cdp('Runtime.evaluate', {
      expression: `(${fn.toString()})(...${JSON.stringify(args)})`,
      awaitPromise: true,
      returnByValue: true,
    })
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
    }
    return result.result.value
  }

  async function waitFor(fn, ...args) {
    const deadline = Date.now() + 12000
    while (Date.now() < deadline) {
      const result = await evaluate(fn, ...args)
      if (result) return result
      await new Promise(resolve => setTimeout(resolve, 125))
    }
    const pageText = await evaluate(() => document.body?.innerText.slice(-6000))
    const requests = [...recentRequests.values()].map(({ method, path, result }) => `${method} ${path} ${result}`).join('\n')
    throw new Error(`${role} browser timed out on ${fn.toString()} ${JSON.stringify(args)}\n${pageText}\n${requests}`)
  }

  async function navigate(path = '/') {
    const destination = new URL(path, origin)
    assert.equal(destination.origin, new URL(origin).origin)
    await cdp('Page.bringToFront')
    const previousDocument = await evaluate(() => performance.timeOrigin)
    recentRequests.clear()
    const result = await cdp('Page.navigate', { url: destination.href })
    assert.equal(result.errorText, undefined, `${role} could not navigate to ${destination.href}`)
    await waitFor((href, previous) => (previous === null || performance.timeOrigin !== previous) &&
      location.href === href && document.readyState !== 'loading', destination.href, result.loaderId ? previousDocument : null)
  }

  async function click(selector, label, prefix = false) {
    await waitFor((selector, label, prefix) => {
      const control = [...document.querySelectorAll(selector)].find(element => {
        const text = element.innerText.trim()
        return element.getClientRects().length && !element.matches(':disabled') &&
          element.getAttribute('aria-disabled') !== 'true' && (prefix ? text.startsWith(label) : text === label)
      })
      if (!control) return false
      control.click()
      return true
    }, selector, label, prefix)
  }

  async function buttonByName(label, scope = 'body') {
    await waitFor((label, scope) => {
      const control = [...(document.querySelector(scope)?.querySelectorAll('button') ?? [])].find(button =>
        button.getClientRects().length && !button.matches(':disabled') &&
        button.getAttribute('aria-disabled') !== 'true' && button.getAttribute('aria-label') === label)
      if (!control) return false
      control.click()
      return true
    }, label, scope)
  }

  async function field(label, value, scope = 'body') {
    await waitFor((label, value, scope) => {
      const input = [...(document.querySelector(scope)?.querySelectorAll('input, textarea') ?? [])].findLast(element =>
        element.getClientRects().length && !element.matches(':disabled') &&
        (element.getAttribute('aria-label') === label || [...(element.labels ?? [])].some(item => item.innerText.trim().startsWith(label))))
      if (!input) return false
      const prototype = input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
      Object.getOwnPropertyDescriptor(prototype, 'value').set.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    }, label, value, scope)
  }

  async function pick(label, option, prefix = false, scope = 'body') {
    const inputID = await waitFor((label, scope) => {
      const input = [...(document.querySelector(scope)?.querySelectorAll('input') ?? [])].findLast(element =>
        element.getClientRects().length && !element.matches(':disabled') &&
        (element.getAttribute('aria-label') === label || [...(element.labels ?? [])].some(item => item.innerText.trim().startsWith(label))))
      if (!input) return false
      input.focus()
      input.click()
      if (!input.getAttribute('aria-controls')) {
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
      }
      return input.id
    }, label, scope)
    await waitFor((inputID, option, prefix) => {
      const input = document.getElementById(inputID)
      const list = document.getElementById(input?.getAttribute('aria-controls'))
      const item = [...(list?.querySelectorAll('[role="option"]') ?? [])].find(element =>
        element.getClientRects().length && (prefix ? element.innerText.trim().startsWith(option) : element.innerText.trim() === option))
      if (!item) return false
      item.click()
      return true
    }, inputID, option, prefix)
    await evaluate(inputID => document.getElementById(inputID)?.blur(), inputID)
  }

  async function close() {
    if (closed) return
    closed = true
    await fetch(`${debuggerURL}/json/close/${id}`)
    socket.close()
  }

  await cdp('Runtime.enable')
  await cdp('Page.enable')
  await cdp('Network.enable')
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false })
  const hasText = phrase => waitFor(phrase => document.body?.innerText.includes(phrase), phrase)
  const assertHealthy = () => assert.deepEqual(errors, [], `${role} browser threw an unhandled exception`)
  return { navigate, close, evaluate, waitFor, click, buttonByName, field, pick, hasText, assertHealthy }
}
