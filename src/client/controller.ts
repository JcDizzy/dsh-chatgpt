import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { ModelPreference, Status } from '../types.js'

type Action = 'status' | 'signIn' | 'cancel' | 'signOut' | 'refreshModels' | 'refreshQuota'
type Toggle = 'setQuota' | 'setIndependent'
type Result = Promise<RemoteResult<Status>>
export type Remote = Record<Exclude<Action, 'signIn'>, () => Result> & {
  saveModels(models: ModelPreference[]): Result
  signIn(port: number): Promise<RemoteResult<{ status: Status; authorizationUrl?: string }>>
} & Record<Toggle, (enabled: boolean) => Result>
interface Snapshot {
  status?: Status
  pending?: Action | Toggle | 'saveModels'
  failed?: boolean
}
const interval = 5 * 60_000

/** The Models page, plugin config and composer share one snapshot and one refresh timer. */
export class ChatGPTClient {
  private snapshot: Snapshot = {}
  private readonly listeners = new Set<() => void>()
  private timer?: ReturnType<typeof setTimeout>
  private views = 0
  private lastCheck = 0
  private generation = 0
  private disposed = false
  private welcomed = false

  constructor(private readonly remote: Remote) {}

  getSnapshot = () => this.snapshot
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  /** Only one mounted view can open the welcome dialog, even with storage disabled. */
  claimWelcome() {
    const { status } = this.snapshot
    if (this.welcomed || !status?.authenticated || status.signingIn) return false
    this.welcomed = true
    const key = 'dsh-chatgpt:plan-welcome'
    try {
      if (localStorage.getItem(key) === '1') return false
      localStorage.setItem(key, '1')
    } catch {
      /* Restricted storage: remember for this session only. */
    }
    return true
  }
  private onVisibility = () => {
    clearTimeout(this.timer)
    if (!document.hidden) void this.run('status')
  }
  watchView = () => {
    if (++this.views === 1) document.addEventListener('visibilitychange', this.onVisibility)
    // The host may have completed login or changed accounts while this view was closed.
    this.onVisibility()
    return () => {
      if (--this.views === 0) {
        document.removeEventListener('visibilitychange', this.onVisibility)
        clearTimeout(this.timer)
      }
    }
  }
  dispose() {
    this.disposed = true
    clearTimeout(this.timer)
    if (this.views) document.removeEventListener('visibilitychange', this.onVisibility)
    this.listeners.clear()
  }

  private schedule = () => {
    clearTimeout(this.timer)
    const { status, pending, failed } = this.snapshot
    if (this.disposed || !this.views || document.hidden || pending || failed || !status) return
    if (status.signingIn) {
      this.timer = setTimeout(() => void this.run('status'), 1500)
    } else if (status.authenticated && status.quotaEnabled) {
      const checked = Math.max(this.lastCheck, status.quota?.updatedAt ?? 0)
      const wait = Math.min(interval, Math.max(0, checked + interval - Date.now()))
      this.timer = setTimeout(() => void this.run('refreshQuota'), wait)
    }
  }

  private async beginLogin(generation: number): Result {
    const { protocol, hostname, port } = window.location
    const local = protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(hostname)
    const callbackPort = local ? Number(port || 80) : 0
    // Create the tab synchronously within the click, before awaiting the RPC.
    const popup = local ? window.open('about:blank', '_blank') : null
    if (local && !popup) {
      return { ok: true, value: { ...this.snapshot.status!, error: '请允许 DSH 打开弹窗后重试。' } }
    }
    let opened = false
    try {
      if (popup) popup.opener = null
      const result = await this.remote.signIn(callbackPort)
      if (!result.ok) return result
      const { status, authorizationUrl } = result.value
      if (popup && authorizationUrl && !this.disposed && this.generation === generation) {
        const url = new URL(authorizationUrl)
        const redirect = new URL('http://127.0.0.1:' + callbackPort + '/auth/callback').href
        if (
          url.origin !== 'https://auth.openai.com' ||
          url.pathname !== '/api/accounts/authorize' ||
          url.username ||
          url.password ||
          url.searchParams.has('id_token_hint') ||
          url.searchParams.get('redirect_uri') !== redirect
        )
          throw new Error('Invalid OAuth URL')
        popup.location.replace(url.href)
        opened = true
      }
      return { ok: true, value: status }
    } finally {
      if (!opened) popup?.close()
    }
  }

  private publish(snapshot: Snapshot) {
    this.snapshot = snapshot
    this.schedule()
    for (const listener of this.listeners) listener()
  }

  async run(...[action, value]: [Action] | [Toggle, boolean] | ['saveModels', ModelPreference[]]) {
    const { pending, status } = this.snapshot
    if (this.disposed || (pending && (pending !== 'status' || action === 'status'))) return
    const generation = ++this.generation
    if (action === 'refreshQuota' || (action === 'setQuota' && value)) this.lastCheck = Date.now()
    this.publish({ status, pending: action })
    try {
      const result =
        action === 'signIn'
          ? await this.beginLogin(generation)
          : action === 'saveModels'
            ? await this.remote.saveModels(value)
            : action === 'setQuota' || action === 'setIndependent'
              ? await this.remote[action](value)
              : await this.remote[action]()
      // A late sign-in poll must never replace a newer cancel or sign-out.
      if (this.disposed || generation !== this.generation) return
      if (result.ok) {
        if (!result.value.quotaEnabled || !result.value.authenticated) this.lastCheck = 0
        this.publish({ status: result.value })
        return result.value
      } else this.publish({ status, failed: true })
    } catch {
      if (!this.disposed && generation === this.generation) this.publish({ status, failed: true })
    }
  }
}
