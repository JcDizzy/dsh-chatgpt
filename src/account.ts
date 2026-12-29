import { randomUUID, createHash } from 'node:crypto'
import { credentialKey, type CredentialProvider, type CredentialRecord } from '@deepseek-ai/dsh-credentials'
import { z } from 'zod'
import { modelPreference, type ModelPreference } from './types.js'
import { AuthError, ISSUER, PLAN_SCOPE, type Credential, type SiwcAuth } from './auth/index.js'

const registration = z.object({
  issuer: z.literal(ISSUER),
  hostId: z.string(),
  subject: z.string(),
  issuedClientId: z.string(),
})
const credential = registration.extend({
  schemaVersion: z.literal(1),
  accessToken: z.string().min(1),
  idToken: z.string().min(1),
  displayEmail: z.string().optional(),
  refreshToken: z.string().optional(),
  expiresAt: z.number(),
  receivedAt: z.number(),
  earliestRefreshAt: z.number().optional(),
  grantedScopes: z.array(z.string()),
})
const schema = z.object({
  registration: registration.optional(),
  needsConsent: z.boolean().optional(),
  login: z
    .object({
      id: z.string(),
      credential,
      independent: z.boolean(),
      quotaEnabled: z.boolean(),
      models: z.array(modelPreference).optional(),
    })
    .optional(),
})
export type Account = z.infer<typeof schema>
type Vault = Pick<CredentialProvider, 'readRecord' | 'modifyRecord'>

function read(record?: CredentialRecord): Account {
  if (!record) return {}
  const parsed = schema.safeParse(record.kind === 'grant' ? record.payload : null)
  if (!parsed.success) throw new Error('ChatGPT 本地记录不可用。')
  return parsed.data
}

export class AccountStore {
  private readonly key
  constructor(
    private vault: Vault,
    profile: string,
    private auth: Pick<SiwcAuth, 'refresh' | 'revoke'>,
  ) {
    this.key = credentialKey('dsh-chatgpt', 'profile-' + createHash('sha256').update(profile).digest('hex'))
  }

  async hostId() {
    const record = await this.vault.modifyRecord(credentialKey('dsh-chatgpt', 'host'), async (current) =>
      current ? undefined : { kind: 'grant', payload: { id: 'urn:uuid:' + randomUUID() } },
    )
    return z
      .object({ id: z.string().startsWith('urn:uuid:') })
      .parse(record?.kind === 'grant' && record.payload).id
  }
  async snapshot() {
    return read(await this.vault.readRecord(this.key))
  }

  private async change(mutate: (state: Account) => Promise<void> | void) {
    const saved = await this.vault.modifyRecord(this.key, async (current) => {
      const state = read(current)
      await mutate(state)
      return { kind: 'grant', payload: JSON.parse(JSON.stringify(schema.parse(state))) }
    })
    return read(saved)
  }

  async connect(value: Credential) {
    return this.change((state) => {
      if (state.login) throw new Error('已有登录，请刷新。')
      // Retain registration only, never a token, after disconnect.
      state.registration = registration.parse(value)
      state.needsConsent = !value.grantedScopes.includes(PLAN_SCOPE)
      if (!state.needsConsent) {
        state.login = {
          id: randomUUID(),
          credential: credential.parse(value),
          independent: false,
          quotaEnabled: false,
        }
      }
    })
  }

  async preference(id: string, key: 'independent' | 'quotaEnabled', enabled: boolean) {
    await this.change((state) => {
      if (state.login?.id !== id) throw new Error('连接已变更。')
      state.login[key] = enabled
    })
  }

  async saveModels(id: string, models: ModelPreference[]) {
    await this.change((state) => {
      if (state.login?.id !== id) throw new Error('连接已变更。')
      state.login.models = models
    })
  }

  async disconnect(id: string) {
    let revoked = true
    await this.change(async (state) => {
      if (state.login?.id !== id) return
      try {
        await this.auth.revoke(state.login.credential, AbortSignal.timeout(8000))
      } catch {
        revoked = false
      }
      delete state.login
    })
    return revoked
  }

  async access(id: string, rejected?: string) {
    const valid = (item: Account['login']) => {
      if (!item || item.id !== id || !item.credential.grantedScopes.includes(PLAN_SCOPE)) {
        throw new AuthError('invalid_grant', '请在模型设置中重新登录。')
      }
      return item.credential
    }
    const usable = (value: Credential) => {
      const now = Date.now()
      return (
        value.accessToken !== rejected &&
        value.expiresAt > now &&
        (value.expiresAt - now > 60_000 || (value.earliestRefreshAt ?? 0) > now)
      )
    }
    const current = (await this.snapshot()).login
    if (usable(valid(current))) return current!
    // Refresh once under the credential provider's cross-process transaction.
    const state = await this.change(async (state) => {
      const value = valid(state.login)
      if (usable(value)) return
      if ((value.earliestRefreshAt ?? 0) > Date.now()) {
        throw new AuthError('refresh_unavailable', '暂时无法续期，请稍后重试。')
      }
      try {
        const renewed = await this.auth.refresh(value, AbortSignal.timeout(20_000))
        if (renewed.grantedScopes.includes(PLAN_SCOPE)) state.login!.credential = credential.parse(renewed)
        else {
          delete state.login
          state.needsConsent = true
        }
      } catch (e) {
        if (e instanceof AuthError && ['invalid_grant', 'invalid_identity'].includes(e.code))
          delete state.login
        else throw e
      }
    })
    valid(state.login)
    return state.login!
  }
}
