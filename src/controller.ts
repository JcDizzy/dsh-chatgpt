import type { Context } from '@deepseek-ai/cordis'
import { LlmError, type AdapterRegistrationHandle } from '@deepseek-ai/dsh-llm'
import { AccountStore } from './account.js'
import { SiwcAuth, AuthError, RESOURCE, type SignInAttempt } from './auth/index.js'
import { openBrowser } from './browser.js'
import { createAdapter, limitMessage } from './provider.js'
import { QuotaError, readQuota } from './quota.js'
import type { ModelPreference, Status } from './types.js'

const empty = (): Status => ({
  signingIn: false,
  authenticated: false,
  models: [],
  quotaEnabled: false,
  independent: false,
})

export class Controller {
  private view = empty()
  private attempt?: SignInAttempt
  private route?: AdapterRegistrationHandle
  private adapter?: ReturnType<typeof createAdapter>
  private preferences: ModelPreference[] = []
  private login?: string
  private lifetime = new AbortController()
  private quotaTask?: Promise<void>
  private quotaAbort?: AbortController
  private disposed = false
  private queue: Promise<unknown> = Promise.resolve()
  private readonly store: AccountStore

  constructor(
    private ctx: Context,
    profile: string,
    private auth = new SiwcAuth(),
    private browser = openBrowser,
    private quota = readQuota,
  ) {
    this.store = new AccountStore(ctx.credentials, profile, auth)
  }

  status(): Status {
    return { ...this.view, models: [...this.view.models] }
  }

  // Order login completion, model registry changes and sign-out without holding a lock
  // while the user is in the browser. Quota traffic is never in the inference path.
  private serial(action: () => Promise<void>): Promise<Status> {
    const run = this.queue.then(async () => {
      if (!this.disposed) {
        try {
          await action()
        } catch (e) {
          this.view.error = e instanceof AuthError ? e.message : '操作失败，请检查网络和 DSH 凭据服务。'
        }
      }
      return this.status()
    })
    this.queue = run
    return run
  }

  restore() {
    return this.serial(async () => {
      const { login, needsConsent } = await this.store.snapshot()
      if (this.disposed) return
      if (!login) {
        if (needsConsent) this.showConsent()
        return
      }
      this.login = login.id
      this.preferences = login.models ?? []
      this.view = {
        ...empty(),
        authenticated: true,
        independent: login.independent,
        quotaEnabled: login.quotaEnabled,
        email: login.credential.displayEmail,
      }
      await this.loadModels()
    })
  }

  private showConsent() {
    this.view.needsConsent = true
    this.view.error =
      '已记录登录身份。要使用订阅，请在授权页允许使用 ChatGPT 订阅。也可以在 DSH 中选择其他提供商。'
  }

  async signIn(web?: import('./auth/types.js').WebCallback) {
    let authorizationUrl: string | undefined
    const status = await this.serial(async () => {
      if (this.attempt || this.login) return
      delete this.view.error
      const { registration, needsConsent } = await this.store.snapshot()
      const hostId = await this.store.hostId()
      const attempt = await this.auth.beginSignIn({
        web,
        hostId,
        registration,
        signal: this.lifetime.signal,
        requestConsent: !!needsConsent && !!this.view.needsConsent,
      })
      if (this.disposed) {
        attempt.cancel()
        return
      }
      this.attempt = attempt
      this.view.signingIn = true
      void attempt.completion.then(
        (value) =>
          this.serial(async () => {
            if (this.attempt !== attempt) return
            this.attempt = undefined
            try {
              const { login } = await this.store.connect(value)
              if (!login) {
                this.showConsent()
                return
              }
              this.login = login.id
              this.view = { ...empty(), signingIn: true, authenticated: true, email: value.displayEmail }
              await this.loadModels()
            } finally {
              this.view.signingIn = false
            }
          }),
        (error) =>
          this.serial(async () => {
            if (this.attempt !== attempt) return
            this.attempt = undefined
            this.view.signingIn = false
            this.view.error = error instanceof AuthError ? error.message : '登录未完成，请重试。'
          }),
      )
      if (web) {
        authorizationUrl = attempt.authorizationUrl
        return
      }
      try {
        await this.browser(attempt.authorizationUrl)
      } catch {
        this.stopAttempt()
        this.view.error = '无法打开 DSH 主机的默认浏览器，请在本机桌面上登录。'
      }
    })
    // Never persist this single-use URL in status, credentials, or browser storage.
    return { status, authorizationUrl }
  }

  private stopAttempt() {
    this.attempt?.cancel()
    this.attempt = undefined
    this.view.signingIn = false
  }
  cancel() {
    return this.serial(async () => this.stopAttempt())
  }

  private clearQuota() {
    this.quotaAbort?.abort()
    this.quotaTask = undefined
    this.quotaAbort = undefined
    delete this.view.quota
    delete this.view.quotaError
  }
  private reset() {
    this.stopAttempt()
    this.clearQuota()
    this.lifetime.abort()
    this.route?.()
    this.route = undefined
    this.adapter = undefined
    this.preferences = []
    this.login = undefined
    this.view = empty()
    if (!this.disposed) this.lifetime = new AbortController()
  }

  signOut() {
    return this.serial(async () => {
      const id = this.login
      this.stopAttempt()
      this.clearQuota()
      this.lifetime.abort()
      if (id) {
        // Keep the sign-out control available if the local store failed.
        const revoked = await this.store.disconnect(id)
        this.reset()
        if (revoked) return
        this.view.error = '已在本机退出。远端撤销未确认，请到 ChatGPT 设置中检查。'
      } else this.reset()
    })
  }

  private async token(id: string, rejected?: string) {
    try {
      const login = await this.store.access(id, rejected)
      if (this.login !== id || this.disposed) throw new Error()
      this.view.independent = login.independent
      return login.credential.accessToken
    } catch (e) {
      if (e instanceof AuthError && e.code === 'invalid_grant' && this.login === id) {
        this.reset()
        this.view.error = '登录已失效，请重新登录 ChatGPT。'
        if ((await this.store.snapshot().catch(() => undefined))?.needsConsent) this.showConsent()
      }
      throw new LlmError('无法获取 ChatGPT 订阅授权，请在模型设置中检查登录。', 'MISSING_CREDENTIAL')
    }
  }

  private async loadModels() {
    const id = this.login
    if (!id) return
    const signal = this.lifetime.signal
    try {
      const request = (access: string) =>
        fetch(RESOURCE + '/models', {
          headers: { authorization: 'Bearer ' + access, accept: 'application/json' },
          signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
          redirect: 'error',
        })
      const access = await this.token(id)
      let response = await request(access)
      if (response.status === 401) {
        const rejected = await response
          .clone()
          .json()
          .catch(() => null)
        if (rejected?.error?.code === 'token_expired') {
          await response.body?.cancel()
          response = await request(await this.token(id, access))
        }
      }
      if (!response.ok) {
        await response.body?.cancel()
        throw new Error()
      }
      const adapter = createAdapter(
        this.ctx,
        await response.json(),
        (rejected?: string) => this.token(id, rejected),
        () => this.view.independent,
        signal,
        () => {
          if (!signal.aborted && this.login === id) this.view.error = limitMessage
        },
      )
      const models = adapter.configureModels(this.preferences)
      if (!models.length) throw new Error()
      signal.throwIfAborted()
      this.route?.()
      this.route = this.ctx.llm.registerAdapter(['chatgpt'], adapter)
      this.adapter = adapter
      this.view.models = models
      delete this.view.error
    } catch {
      if (!signal.aborted) this.view.error = '模型目录加载失败。请刷新模型，或退出后重新登录。'
    }
  }
  refreshModels() {
    return this.serial(() => this.loadModels())
  }

  saveModels(models: ModelPreference[]) {
    const id = this.login
    return this.serial(async () => {
      if (!id || id !== this.login || !this.adapter || !this.route) return
      const ids = new Set(models.map((m) => m.id))
      if (
        ids.size !== models.length ||
        ids.size !== this.view.models.length ||
        this.view.models.some((m) => !ids.has(m.id))
      ) {
        this.view.error = '模型目录已变化，请刷新后重试。'
        return
      }
      const preferences = [
        ...this.preferences.filter((m) => !ids.has(m.id)),
        ...models.filter((m) => !m.enabled || m.contextWindow !== undefined),
      ]
      await this.store.saveModels(id, preferences)
      if (id !== this.login) return
      this.preferences = preferences
      this.view.models = this.adapter.configureModels(preferences)
      this.route.replace(['chatgpt'])
      if (this.view.error !== limitMessage) delete this.view.error
    })
  }

  setIndependent(enabled: boolean) {
    const id = this.login
    return this.serial(async () => {
      if (!id || id !== this.login) return
      await this.store.preference(id, 'independent', enabled)
      this.view.independent = enabled
    })
  }
  async setQuota(enabled: boolean) {
    const id = this.login
    const result = await this.serial(async () => {
      if (!id || id !== this.login) return
      await this.store.preference(id, 'quotaEnabled', enabled)
      this.clearQuota()
      this.view.quotaEnabled = enabled
    })
    return enabled && result.quotaEnabled ? this.refreshQuota() : result
  }
  async refreshQuota() {
    const id = this.login
    if (!id || !this.view.quotaEnabled || this.disposed) return this.status()
    if (!this.quotaTask) {
      const controller = (this.quotaAbort = new AbortController())
      this.quotaTask = (async () => {
        try {
          const { login } = await this.store.snapshot()
          if (id !== login?.id || !login.quotaEnabled) {
            if (!controller.signal.aborted) {
              this.view.quotaEnabled = false
              this.clearQuota()
            }
            return
          }
          const result = await this.quota(controller.signal)
          if (controller.signal.aborted) return
          this.view.quota = result
          delete this.view.quotaError
        } catch (e) {
          if (controller.signal.aborted) return
          delete this.view.quota
          this.view.quotaError = e instanceof QuotaError ? e.message : '暂时无法读取 Codex 额度。'
        } finally {
          if (this.quotaAbort === controller) this.quotaTask = undefined
        }
      })()
    }
    await this.quotaTask
    return this.status()
  }
  dispose() {
    this.disposed = true
    this.reset()
  }
}
