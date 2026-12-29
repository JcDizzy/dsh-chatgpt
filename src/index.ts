import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-app-boot'
import type {} from '@deepseek-ai/dsh-typert-registry'
import { principalOf, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { Controller } from './controller.js'
import { host } from './remote.js'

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
  signIn() {
    return this.owner.signIn()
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
