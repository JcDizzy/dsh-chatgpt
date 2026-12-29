import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { parseQuota, QuotaError, readQuota } from '../src/quota.js'

const tokens = {
  access_token: 'fixture-access',
  account_id: 'fixture-workspace',
  refresh_token: 'fixture-refresh',
  id_token: 'fixture-identity',
}
const login = JSON.stringify({ auth_mode: 'chatgpt', tokens })
const sample = {
  plan_type: 'pro',
  credits: { balance: '12.50' },
  rate_limit: {
    primary_window: { used_percent: 71.25, limit_window_seconds: 18_000, reset_at: 1_800_000_000 },
    secondary_window: { used_percent: 40, limit_window_seconds: 604_800 },
  },
  account_id: 'fixture-workspace',
  email: 'fixture@example.invalid',
}

// Node's test runner isolates this file. Keep a second guard at the read boundary.
async function fixture(t: TestContext, response: () => Response) {
  const home = await mkdtemp(join(tmpdir(), 'dsh-chatgpt-quota-'))
  const previous = {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    CODEX_HOME: process.env.CODEX_HOME,
  }
  t.after(async () => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(home, { recursive: true, force: true })
  })
  process.env.HOME = home
  process.env.USERPROFILE = home
  process.env.CODEX_HOME = join(home, '.codex')
  const calls: { url: string; init: RequestInit }[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), init })
    return response()
  })
  await mkdir(join(home, '.codex'), { mode: 0o700 })
  const file = join(home, '.codex', 'auth.json')
  return {
    file,
    calls,
    write: (data = login) => writeFile(file, data, { mode: 0o600 }),
    read(signal = new AbortController().signal) {
      assert.equal(homedir(), home, 'Refusing to touch a non-fixture home directory')
      return readQuota(signal)
    },
  }
}

test('quota requests use only a local access token and workspace, leaving the login untouched', async (t) => {
  const f = await fixture(t, () => Response.json(sample))
  await f.write()
  const { updatedAt, ...quota } = await f.read()
  assert.ok(updatedAt > 0)
  assert.deepEqual(quota, {
    plan: 'pro',
    credits: '12.50',
    windows: [
      { label: '5 小时', remaining: 28.75, resetsAt: 1_800_000_000_000 },
      { label: '7 天', remaining: 60 },
    ],
  })
  assert.equal(f.calls.length, 1)
  const { url, init } = f.calls[0]!
  assert.equal(url, 'https://chatgpt.com/backend-api/wham/usage')
  assert.equal(init.method, 'GET')
  assert.equal(init.body, undefined)
  assert.equal(init.redirect, 'error')
  assert.equal(init.cache, 'no-store')
  assert.equal(init.credentials, 'omit')
  assert.deepEqual(Object.fromEntries(new Headers(init.headers)), {
    accept: 'application/json',
    authorization: 'Bearer fixture-access',
    'chatgpt-account-id': 'fixture-workspace',
  })
  assert.equal(await readFile(f.file, 'utf8'), login)
})

test('missing workspace omits its header and zero credits are shown', async (t) => {
  const f = await fixture(t, () => Response.json({ credits: { balance: 0 } }))
  await f.write(JSON.stringify({ tokens: { access_token: 'fixture-access' } }))
  assert.equal((await f.read()).credits, '0')
  assert.equal(new Headers(f.calls[0]!.init.headers).has('chatgpt-account-id'), false)
})

test('a missing, malformed, incompatible or oversized login produces no network requests', async (t) => {
  const f = await fixture(t, () => Response.json(sample))
  await assert.rejects(f.read(), QuotaError)
  for (const record of [
    '{',
    '{}',
    JSON.stringify({ auth_mode: 'apikey', tokens }),
    JSON.stringify({ tokens: { ...tokens, access_token: '' } }),
    JSON.stringify({ tokens: { ...tokens, account_id: 'invalid\nworkspace' } }),
    login + ' '.repeat(512 * 1024),
  ]) {
    await f.write(record)
    await assert.rejects(
      f.read(),
      (error: Error) => error instanceof QuotaError && !error.message.includes('fixture'),
    )
  }
  assert.equal(f.calls.length, 0)
})

test('a symlinked login file is ignored', { skip: process.platform === 'win32' }, async (t) => {
  const f = await fixture(t, () => Response.json(sample))
  const target = f.file + '.fixture'
  await writeFile(target, login, { mode: 0o600 })
  await symlink(target, f.file)
  await assert.rejects(f.read(), QuotaError)
  assert.equal(f.calls.length, 0)
})

test('a cancelled read does not send a request', async (t) => {
  const f = await fixture(t, () => Response.json(sample))
  await f.write()
  await assert.rejects(f.read(AbortSignal.abort()), { name: 'AbortError' })
  assert.equal(f.calls.length, 0)
})

test('failed quota requests never expose private data, refresh credentials or retry', async (t) => {
  let status = 401
  const f = await fixture(t, () => {
    if (!status) throw new Error('fixture-transport-details')
    return Response.json({ error: 'fixture-server-details' }, { status })
  })
  await f.write()
  for (status of [401, 403, 429, 500, 200, 0]) {
    const before = f.calls.length
    await assert.rejects(f.read(), (error: Error) => {
      assert.ok(error instanceof QuotaError)
      if (status === 401 || status === 403) assert.match(error.message, /授权/)
      assert.doesNotMatch(String(error) + JSON.stringify(error), /fixture/)
      return true
    })
    assert.equal(f.calls.length, before + 1)
    assert.equal(await readFile(f.file, 'utf8'), login)
  }
})

test('window metadata determines duration labels, with independent fallbacks for absent durations', () => {
  const windows = parseQuota({
    rate_limit: {
      primary_window: { used_percent: 100, limit_window_seconds: 61 },
      secondary_window: { used_percent: 0, reset_at: null },
    },
  }).windows
  assert.deepEqual(windows, [
    { label: '2 分钟', remaining: 0 },
    { label: '次额度', remaining: 100 },
  ])
  assert.equal(
    parseQuota({ rate_limit: { primary_window: { used_percent: 1 } } }).windows[0]?.label,
    '主额度',
  )
  assert.equal(parseQuota({ credits: { unlimited: true } }).credits, '不限')
})

test('malformed and empty quota responses cannot masquerade as an available balance', () => {
  for (const raw of [
    null,
    {},
    { plan_type: 'pro' },
    { credits: { balance: 'NaN' } },
    { rate_limit: { primary_window: { used_percent: 101 } } },
    { rate_limit: { primary_window: { used_percent: 12, reset_at: -1 } } },
  ]) {
    assert.throws(() => parseQuota(raw), QuotaError)
  }
})
