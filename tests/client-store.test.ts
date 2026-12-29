import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { ChatGPTClient, type Remote } from '../src/client/controller.js'
import type { Status } from '../src/types.js'

const base: Status = {
  authenticated: false,
  signingIn: false,
  independent: false,
  quotaEnabled: false,
  models: [],
}
const ok = (value: Status) => ({ ok: true as const, value })

function setup(t: TestContext, remote: Partial<Remote>) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  const page = Object.assign(new EventTarget(), { hidden: false })
  Object.defineProperty(globalThis, 'document', { value: page, configurable: true })
  const client = new ChatGPTClient(remote as Remote)
  t.after(() => {
    client.dispose()
    Reflect.deleteProperty(globalThis, 'document')
  })
  return { client, page }
}

test('settings and sidebar share a visible-only quota timer and recheck consent on resume', async (t) => {
  let status: Status = { ...base, authenticated: true }
  let queries = 0
  const { client, page } = setup(t, {
    status: async () => ok(status),
    refreshQuota: async () => {
      queries++
      status = { ...status, quota: { updatedAt: Date.now(), windows: [] } }
      return ok(status)
    },
  })
  const closeSettings = client.watchView()
  await Promise.resolve()
  t.mock.timers.tick(300_000)
  assert.equal(queries, 0)

  status = { ...status, quotaEnabled: true, quota: { updatedAt: Date.now(), windows: [] } }
  const closeSidebar = client.watchView()
  await Promise.resolve()
  t.mock.timers.tick(299_999)
  assert.equal(queries, 0)
  t.mock.timers.tick(1)
  await Promise.resolve()
  assert.equal(queries, 1)
  closeSettings()

  page.hidden = true
  page.dispatchEvent(new Event('visibilitychange'))
  t.mock.timers.tick(300_000)
  assert.equal(queries, 1)
  status = base
  page.hidden = false
  page.dispatchEvent(new Event('visibilitychange'))
  await Promise.resolve()
  t.mock.timers.tick(300_000)
  assert.equal(client.getSnapshot().status?.authenticated, false)
  assert.equal(queries, 1)
  closeSidebar()
})

test('model saves publish the host selection only after confirmation', async (t) => {
  const initial = { ...base, authenticated: true, models: [{ id: 'one', enabled: true, defaultWindow: 64000 }] }
  const changes = [{ id: 'one', enabled: false, contextWindow: 32000 }]
  const { client } = setup(t, {
    status: async () => ok(initial),
    saveModels: async (models) => {
      assert.deepEqual(models, changes)
      return ok({ ...initial, models: models.map((m) => ({ ...m, defaultWindow: 64000 })) })
    },
  })
  await client.run('status')
  const save = client.run('saveModels', changes)
  assert.equal(client.getSnapshot().pending, 'saveModels')
  assert.deepEqual(client.getSnapshot().status, initial)
  await save
  assert.deepEqual(client.getSnapshot().status?.models, [{ ...changes[0], defaultWindow: 64000 }])
})

test('a late login poll cannot undo cancellation', async (t) => {
  let resolve!: (result: ReturnType<typeof ok>) => void
  const { client } = setup(t, {
    status: () =>
      new Promise((r) => {
        resolve = r
      }),
    cancel: async () => ok(base),
  })
  const poll = client.run('status')
  await client.run('cancel')
  resolve(ok({ ...base, signingIn: true }))
  await poll
  assert.deepEqual(client.getSnapshot().status, base)
})

test('welcome is claimed once across views and reloads without storing an account identifier', async (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const storage = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: storage.get.bind(storage),
      setItem: storage.set.bind(storage),
    },
  })
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  })
  const remote = {
    status: async () => ok({ ...base, authenticated: true, email: 'example@example.org' }),
  } as Remote
  const client = new ChatGPTClient(remote)
  assert.equal(client.claimWelcome(), false)
  await client.run('status')
  assert.equal(client.claimWelcome(), true)
  assert.equal(client.claimWelcome(), false)
  assert.deepEqual([...storage], [['dsh-chatgpt:plan-welcome', '1']])
  client.dispose()

  const reloaded = new ChatGPTClient(remote)
  await reloaded.run('status')
  assert.equal(reloaded.claimWelcome(), false)
  reloaded.dispose()
})

test('web login opens locally on click, passes only the browser port and never retains the authorization URL', async (t) => {
  let navigated = ''
  const tab = {
    opener: {},
    location: {
      replace(url: string) {
        navigated = url
      },
    },
    close() {},
  }
  const open = t.mock.fn(() => tab)
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { open, location: new URL('http://localhost:38201/') },
  })
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'window')
  })
  const auth = new URL('https://auth.openai.com/api/accounts/authorize')
  auth.searchParams.set('redirect_uri', 'http://127.0.0.1:38201/auth/callback')
  const { client } = setup(t, {
    signIn: async (port) => {
      assert.equal(open.mock.callCount(), 1)
      assert.equal(port, 38201)
      return { ok: true, value: { status: { ...base, signingIn: true }, authorizationUrl: auth.href } }
    },
  })
  await client.run('signIn')
  assert.equal(tab.opener, null)
  assert.equal(navigated, auth.href)
  assert.doesNotMatch(JSON.stringify(client.getSnapshot()), /authorize/)
})
