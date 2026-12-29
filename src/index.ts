import type {} from '@deepseek-ai/dsh-host-webserver'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-app-boot'
import type {} from '@deepseek-ai/dsh-typert-registry'
import { principalOf, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { Controller } from './controller.js'
import { host } from './remote.js'
import type { ModelPreference } from './types.js'

declare module '@deepseek-ai/cordis' {
  interface Context {
    chatgpt: ChatGPT
  }
}
export default class ChatGPT extends TypertRemoteService {
  static inject = ['llm', 'credentials', 'typert', 'profileContext']
  private readonly controller: Controller
  private readonly ready: Promise<unknown>
  constructor(ctx: Context) {
    super(ctx, 'chatgpt')
    this.controller = new Controller(ctx, ctx.profileContext.dir)
    ctx.typert.register(host)
    ctx.effect(() => () => this.controller.dispose())
    this.ready = this.controller.restore()
  }
  private get owner() {
    if (principalOf(this.ctx.invocation)) throw new Error('只有 DSH 主机所有者可以管理 ChatGPT。')
    return this.controller
  }
  async status() {
    const owner = this.owner
    await this.ready
    return owner.status()
  }
  signIn(port: number) {
    const owner = this.owner
    if (!port) return owner.signIn()
    if (!this.ctx.get('webServer')) return { status: { ...owner.status(), error: 'DSH Web 服务不可用。' } }
    return owner.signIn({
      port,
      attach: (handler) => {
        const authority = new URL('http://127.0.0.1:' + port).host
        // As in DSH's own account and MCP OAuth, cross-site browser returns
        // use the temporary webserver hook, scoped to this exact callback.
        return this.ctx.on('webserver/request', async (req, res, next) => {
          if (req.headers.host !== authority || !req.url?.startsWith('/auth/callback?')) return next()
          handler(req, res)
        })
      },
    })
  }
  signOut() {
    return this.owner.signOut()
  }
  cancel() {
    return this.owner.cancel()
  }
  refreshModels() {
    return this.owner.refreshModels()
  }
  saveModels(models: ModelPreference[]) {
    return this.owner.saveModels(models)
  }
  setIndependent(enabled: boolean) {
    return this.owner.setIndependent(enabled)
  }
  setQuota(enabled: boolean) {
    return this.owner.setQuota(enabled)
  }
  refreshQuota() {
    return this.owner.refreshQuota()
  }
}
