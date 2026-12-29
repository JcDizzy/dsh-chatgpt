// Cordis host fixture adapted from Fanch-hui/dsh-plugin-chatgpt-siwc, MIT.
import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import TypertGatewayService from '@deepseek-ai/dsh-api-gateway'
import RemoteAccessService from '@deepseek-ai/dsh-api-remote-access'
import { Peer } from '@deepseek-ai/dsh-client-connection'
import {
  CredentialProvider,
  type CredentialKey,
  type CredentialRecord,
  type CredentialRef,
} from '@deepseek-ai/dsh-credentials'
import type { AttachmentStore } from '@deepseek-ai/dsh-attachment'
import type { SessionStore } from '@deepseek-ai/dsh-session'
import ChatGPT from '../src/index.js'
import { statusSchema } from '../src/remote.js'
import { SiwcAuth, ISSUER, PLAN_SCOPE, AuthError, type Credential } from '../src/auth/index.js'
import { Controller } from '../src/controller.js'
import { AccountStore } from '../src/account.js'

/** The Host fixture persists synthetic grants through their JSON boundary. */
class MemoryCredentials extends CredentialProvider {
  private readonly records = new Map<CredentialKey, string>()
  private readonly references = new Map<CredentialRef, string>()
  private transaction: Promise<unknown> = Promise.resolve()

  constructor(ctx: Context) {
    super(ctx)
  }
  async resolve(ref: CredentialRef) {
    const value = this.references.get(ref)
    return value === undefined ? undefined : { value, source: 'memory' }
  }
  async describe(ref: CredentialRef) {
    return { configured: this.references.has(ref), writable: true }
  }
  async set(ref: CredentialRef, value: string) {
    this.references.set(ref, value)
  }
  async unset(ref: CredentialRef) {
    this.references.delete(ref)
  }
  async readRecord(key: CredentialKey): Promise<CredentialRecord | undefined> {
    const json = this.records.get(key)
    return json === undefined ? undefined : (JSON.parse(json) as CredentialRecord)
  }
  async describeRecord(key: CredentialKey) {
    const record = await this.readRecord(key)
    return { configured: record !== undefined, writable: true, kind: record?.kind }
  }
  async listRecords() {
    return Promise.all(
      [...this.records.keys()].map(async (key) => ({
        key,
        kind: (await this.readRecord(key))!.kind,
      })),
    )
  }
  modifyRecord(
    key: CredentialKey,
    mutate: (record: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>,
  ): Promise<CredentialRecord | undefined> {
    const pending = this.transaction.then(async () => {
      const next = await mutate(await this.readRecord(key))
      if (next !== undefined) this.records.set(key, JSON.stringify(next))
      return this.readRecord(key)
    })
    this.transaction = pending.catch(() => {})
    return pending
  }
  async deleteRecord(key: CredentialKey) {
    this.records.delete(key)
  }
}

async function host(profileDir = '/fixture/dsh/profiles/host-fixture'): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(MemoryCredentials)
  ctx.provide('profileContext', {
    name: 'host-fixture',
    dir: profileDir,
    patchPath: join(profileDir, 'cordis.patch.yml'),
    installAnchor: '/fixture/dsh',
    cwd: '/fixture/workspace',
    home: '/fixture/dsh',
    startedBundles: [],
    overlays: [],
    telemetryDisabledEnv: undefined,
  })
  ctx.provide('sessions', {
    get: () => undefined,
  } as unknown as SessionStore)
  ctx.provide('attachments', {
    async readImage() {
      throw new Error('This Host fixture has no images')
    },
  } as unknown as AttachmentStore)
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(RemoteAccessService)
  await ctx.plugin(TypertGatewayService)
  return ctx
}

const grant = (): Credential => ({
  schemaVersion: 1,
  issuer: ISSUER,
  subject: 'example-subject',
  hostId: 'urn:uuid:demo',
  issuedClientId: 'demo-client',
  accessToken: 'fixture-access',
  refreshToken: 'fixture-refresh',
  idToken: 'fixture-id',
  grantedScopes: [PLAN_SCOPE],
  receivedAt: Date.now(),
  expiresAt: Date.now() + 3600_000,
})
const catalog = () => Response.json({ models: [{ slug: 'fixture', visibility: 'list' }] })

test('DSH remote is strict, restores the native provider and releases it on unload', async (t) => {
  const ctx = await host()
  t.after(() => ctx.fiber.dispose())
  t.mock.method(globalThis, 'fetch', catalog)
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const invoke = (method: string, args: Record<string, unknown> = {}) =>
    ctx.typertGateway.invoke({ namespace: 'chatgpt', method, args, peer })
  const plug = ctx.plugin(ChatGPT)
  await plug
  assert.equal(ctx.typert.local.list().filter((x) => x.namespace === 'chatgpt').length, 9)
  assert.equal(statusSchema.parse(await invoke('status')).authenticated, false)
  await assert.rejects(invoke('status', { accessToken: 'injected' }))
  await assert.rejects(invoke('setQuota', { enabled: 'true' }))
  await assert.rejects(invoke('setQuota', { enabled: true, url: 'example' }))
  assert.equal(statusSchema.parse(await invoke('setQuota', { enabled: true })).quotaEnabled, false)
  await plug.dispose()
  const store = new AccountStore(ctx.credentials, ctx.profileContext.dir, new SiwcAuth())
  await store.connect(grant())
  const second = ctx.plugin(ChatGPT)
  await second
  const status = statusSchema.parse(await invoke('status'))
  assert.deepEqual(status.models, [{ id: 'fixture', defaultWindow: 128000, enabled: true }])
  assert.doesNotMatch(JSON.stringify(status), /fixture-|demo-client|example-subject/)
  assert.deepEqual(
    ctx.llm.listProviders().map((p) => p.id),
    ['chatgpt'],
  )
  await second.dispose()
  assert.deepEqual(ctx.llm.listProviders(), [])
  assert.equal(ctx.typert.local.get('chatgpt/status'), undefined)
})
test('model choices reach DSH, survive refresh and restart, and reset to catalog defaults', async (t) => {
  const ctx = await host()
  t.after(() => ctx.fiber.dispose())
  let ids = ['one', 'two']
  t.mock.method(globalThis, 'fetch', () => Response.json({
    models: ids.map((slug) => ({ slug, visibility: 'list', context_window: 64000 })),
  }))
  await new AccountStore(ctx.credentials, ctx.profileContext.dir, new SiwcAuth()).connect(grant())
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const save = (models: unknown[]) => ctx.typertGateway.invoke({
    namespace: 'chatgpt', method: 'saveModels', args: { models }, peer,
  })
  const list = async () => (await ctx.llm.listModels('chatgpt')).map((m) => m.id)
  const window = async () => (await ctx.llm.resolveModelInfo('chatgpt', 'one')).context?.contextWindow
  const plug = ctx.plugin(ChatGPT)
  await plug
  await ctx.chatgpt.status()
  assert.equal(await window(), 64000)
  const one = { id: 'one', enabled: true, contextWindow: 200000 }
  const two = { id: 'two', enabled: false }
  await assert.rejects(save([{ ...one, contextWindow: 0 }, two]))
  assert.ok(statusSchema.parse(await save([one, one])).error)
  assert.deepEqual(await list(), ids)
  await save([one, two])
  assert.equal(await window(), 200000)
  assert.deepEqual(await list(), ['one'])
  ids = ['two', 'one', 'new']
  await ctx.chatgpt.refreshModels()
  assert.deepEqual(await list(), ['one', 'new'])
  await plug.dispose()
  await ctx.plugin(ChatGPT)
  await ctx.chatgpt.status()
  assert.deepEqual(await list(), ['one', 'new'])
  assert.equal(await window(), 200000)
  await save(ids.map((id) => ({ id, enabled: false })))
  assert.deepEqual(await list(), [])
  await save(ids.map((id) => ({ id, enabled: true })))
  assert.equal(await window(), 64000)
  assert.deepEqual(await list(), ids)
})

test('a single refresh across competing reads, old sessions cannot take over a new grant', async (t) => {
  const ctx = await host()
  t.after(() => ctx.fiber.dispose())
  const auth = new SiwcAuth()
  const refresh = t.mock.method(auth, 'refresh', async () => ({ ...grant(), accessToken: 'renewed' }))
  t.mock.method(auth, 'revoke', async () => {
    throw new Error('remote offline')
  })
  const a = new AccountStore(ctx.credentials, 'web', auth)
  const b = new AccountStore(ctx.credentials, 'web', auth)
  const other = new AccountStore(ctx.credentials, 'desktop', auth)
  assert.equal(await a.hostId(), await other.hostId())
  const id = (await a.connect(grant())).login!.id
  assert.equal((await other.snapshot()).login, undefined)
  const read = await Promise.all([a, b, a, b].map((store) => store.access(id, 'fixture-access')))
  assert.equal(refresh.mock.callCount(), 1)
  assert.ok(read.every((x) => x.credential.accessToken === 'renewed'))
  await a.preference(id, 'quotaEnabled', true)
  assert.equal(await b.disconnect(id), false)
  assert.doesNotMatch(JSON.stringify(await a.snapshot()), /renewed|fixture-/)
  const fresh = (await a.connect(grant())).login!
  assert.equal(fresh.quotaEnabled, false)
  await assert.rejects(b.access(id))
  await assert.rejects(b.preference(id, 'quotaEnabled', true))
  assert.equal((await a.snapshot()).login?.id, fresh.id)
  refresh.mock.mockImplementation(async () => {
    throw new AuthError('invalid_grant', 'denied')
  })
  await assert.rejects(a.access(fresh.id, 'fixture-access'))
  assert.equal((await a.snapshot()).login, undefined)
})
test('cancellation, plan consent, local-only quota opt-in, redacted errors and logout', async (t) => {
  const ctx = await host()
  t.after(() => ctx.fiber.dispose())
  const auth = new SiwcAuth()
  let finish!: (value: Credential) => void
  const begin = t.mock.method(auth, 'beginSignIn', async () => ({
    attemptId: 'fixture',
    authorizationUrl: 'https://example.invalid/',
    completion: new Promise<Credential>((resolve) => {
      finish = resolve
    }),
    cancel() {},
  }))
  t.mock.method(auth, 'revoke', async () => {})
  const quota = t.mock.fn(async () => {
    throw new Error('secret')
  })
  t.mock.method(globalThis, 'fetch', catalog)
  const controller = new Controller(ctx, 'web', auth, async () => {}, quota)
  t.after(() => controller.dispose())
  await controller.signIn()
  await controller.cancel()
  finish(grant())
  await tick()
  assert.equal(controller.status().authenticated, false)
  await controller.signIn()
  finish({ ...grant(), grantedScopes: [] })
  await tick()
  assert.equal(controller.status().authenticated, false)
  assert.equal(controller.status().needsConsent, true)
  await controller.signIn()
  assert.equal(begin.mock.calls[2].arguments[0]!.requestConsent, true)
  finish(grant())
  await tick()
  const status = await controller.refreshQuota()
  assert.deepEqual(status.models.map((m) => m.id), ['fixture'])
  assert.equal(status.independent, false)
  assert.equal(quota.mock.callCount(), 0)
  const result = await controller.setQuota(true)
  assert.ok(result.quotaError)
  assert.doesNotMatch(JSON.stringify(result), /secret|fixture-/)
  assert.equal(quota.mock.callCount(), 1)
  assert.deepEqual(
    ctx.llm.listProviders().map((p) => p.id),
    ['chatgpt'],
  )
  assert.equal((await controller.setIndependent(true)).independent, true)
  assert.equal((await controller.signOut()).authenticated, false)
  await controller.signIn()
  assert.equal(begin.mock.calls[3].arguments[0]!.requestConsent, false)
  await controller.cancel()
  assert.deepEqual(ctx.llm.listProviders(), [])
})
