import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-attachment'
import type {} from '@deepseek-ai/dsh-fs'
import { LlmError, resolveImageAttachmentAccess, resolveRetryPolicy } from '@deepseek-ai/dsh-llm'
import { PiAiAdapter, type ResolvedPiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai'
import type { Model, Provider, StreamOptions, ThinkingLevelMap } from '@earendil-works/pi-ai'
import { openAIResponsesApi } from '@earendil-works/pi-ai/api/openai-responses.lazy'
import { MODEL_THINKING_LEVELS } from '@earendil-works/pi-ai/providers/model-schema'
import type { ModelPreference } from './types.js'

const baseUrl = 'https://api.openai.com/v1'
const route = 'chatgpt'
export const limitMessage =
  '已达 ChatGPT 订阅或应用限额。请检查 ChatGPT 用量，恢复后在 DSH 模型设置中刷新模型。'
type ReadToken = (rejected?: string) => Promise<string>

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function capacity(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : fallback
}

function catalogModels(catalog: unknown): Model<'openai-responses'>[] {
  const rows = object(catalog).models
  if (!Array.isArray(rows)) throw new LlmError('无法读取 ChatGPT 模型目录。', 'INVALID_CONFIG')
  const seen = new Set<string>()
  const models: Model<'openai-responses'>[] = []
  for (const row of rows) {
    const item = object(row)
    const id = item.slug
    if (
      item.visibility !== 'list' ||
      typeof id !== 'string' ||
      !id.trim() ||
      id.trim() !== id ||
      seen.has(id)
    )
      continue
    seen.add(id)
    const name = (typeof item.display_name === 'string' && item.display_name.trim()) || id
    const modalities = item.input_modalities ?? object(item.modalities).input
    const image = Array.isArray(modalities) ? modalities.includes('image') : item.supports_images === true
    const levels =
      item.supported_reasoning_levels ?? item.supported_reasoning_efforts ?? item.reasoning_efforts
    const efforts = new Set(
      (Array.isArray(levels) ? levels : [item.default_reasoning_level ?? item.default_reasoning_effort]).map(
        (level) =>
          typeof level === 'string' ? level : (object(level).effort ?? object(level).reasoning_effort),
      ),
    )
    const thinkingLevelMap: ThinkingLevelMap = {}
    for (const level of MODEL_THINKING_LEVELS) {
      const wire = level === 'off' ? 'none' : level
      thinkingLevelMap[level] = efforts.has(wire) || efforts.has(level) ? wire : null
    }
    const contextWindow = capacity(item.context_window, capacity(item.max_context_window, 128_000))
    models.push({
      provider: route,
      api: 'openai-responses',
      baseUrl,
      id,
      name,
      input: image ? ['text', 'image'] : ['text'],
      contextWindow,
      maxTokens: Math.min(contextWindow, capacity(item.max_output_tokens, 32_768)),
      reasoning: Object.values(thinkingLevelMap).some(Boolean),
      thinkingLevelMap,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      compat: {
        supportsDeveloperRole: true,
        supportsMidConvoSystemMessages: true,
        supportsAdditionalTools: true,
        supportsMaxOutputTokens: false,
      },
    })
  }
  return models
}

// pi-ai only applies its SIWC field filter to the route named "openai". Keep a
// distinct route for correct history replay and allow only the SIWC HTTP fields.
function planPayload(value: unknown) {
  const { model, input, tools, reasoning, include, prompt_cache_key } = object(value)
  if (!Array.isArray(input)) throw new Error('ChatGPT 请求格式错误。')
  const transcript = input.map((entry) =>
    object(entry).role === 'system' ? { ...entry, role: 'developer' } : entry,
  )
  if (Array.isArray(tools) && tools.length)
    transcript.unshift({ type: 'additional_tools', role: 'developer', tools })
  return { model, input: transcript, reasoning, include, prompt_cache_key, stream: true, store: false }
}

function provider(
  models: Model<'openai-responses'>[],
  lifetime: AbortSignal,
  readToken: ReadToken,
  independent: () => boolean,
  limit: { paused: boolean; notify: () => void },
): Provider {
  const api = openAIResponsesApi()
  const options = <T extends StreamOptions>(base?: T) => ({
    ...base,
    signal: base?.signal ? AbortSignal.any([lifetime, base.signal]) : lifetime,
    onPayload: planPayload,
    fetch: (async (input, init) => {
      lifetime.throwIfAborted()
      const url = input instanceof Request ? input.url : String(input)
      if (url !== baseUrl + '/responses' || init?.method !== 'POST')
        throw new Error('不支持的 ChatGPT 请求地址。')
      // Avoid routing subscription requests through an ambient API organization.
      const headers = new Headers(init.headers)
      headers.delete('openai-organization')
      headers.delete('openai-project')
      const send = async (key: string) => {
        if (limit.paused) throw new Error(limitMessage)
        init.signal?.throwIfAborted()
        if (!base?.sessionId?.trim() && !independent())
          throw new Error('请在 ChatGPT 设置中允许辅助任务和独立调用。')
        const auth = new Headers(headers)
        auth.set('authorization', 'Bearer ' + key)
        const result = await fetch(input, { ...init, headers: auth, redirect: 'error' })
        if (result.status === 429) {
          const detail = await result
            .clone()
            .json()
            .catch(() => null)
          if (detail?.error?.code === 'subscription_sharing_usage_limit_exceeded') {
            limit.paused = true
            limit.notify()
          }
        }
        return result
      }
      if (!base?.apiKey) throw new Error('请先登录 ChatGPT。')
      const response = await send(base.apiKey)
      // Replay only a rejected, serialized request, never an opened event stream.
      if (response.status !== 401 || typeof init.body !== 'string') return response
      const error = await response
        .clone()
        .json()
        .catch(() => null)
      if (error?.error?.code !== 'token_expired') return response
      init.signal?.throwIfAborted()
      // Keep the original 401 on a failed refresh. Throwing from fetch would
      // turn it into a retryable transport error in the SDK.
      const renewed = await readToken(base.apiKey).catch(() => undefined)
      if (!renewed || renewed === base.apiKey) return response
      await response.body?.cancel()
      return send(renewed)
    }) satisfies typeof fetch,
  })
  return {
    id: route,
    name: 'ChatGPT',
    baseUrl,
    getModels: () => models,
    auth: {
      apiKey: {
        name: 'ChatGPT',
        async resolve({ credential }) {
          if (!credential?.key) throw new Error('请先登录 ChatGPT。')
          return { auth: { apiKey: credential.key } }
        },
      },
    },
    stream: (model, context, opts) => api.stream(model, context, options(opts)),
    streamSimple: (model, context, opts) => api.streamSimple(model, context, options(opts)),
  }
}

export function createAdapter(
  ctx: Context,
  catalog: unknown,
  token: ReadToken,
  independent: () => boolean,
  signal: AbortSignal,
  onLimit: () => void = () => {},
) {
  const defaults = catalogModels(catalog)
  const limit = { paused: false, notify: onLimit }
  const readToken: ReadToken = async (rejected) => {
    signal.throwIfAborted()
    const key = await token(rejected)
    signal.throwIfAborted()
    if (!key || /\s/.test(key) || key.startsWith('sk-'))
      throw new LlmError('请先登录 ChatGPT。', 'MISSING_CREDENTIAL')
    return key
  }
  const profile: ResolvedPiAiProviderProfile = {
    provider: route,
    displayName: 'ChatGPT',
    baseURL: baseUrl,
    api: 'openai-responses',
    piProvider: provider(defaults, signal, readToken, independent, limit),
    modelErrors: new Map(),
    configuredMaxTokens: new Map(),
    streamIdleTimeoutMs: 300_000,
    cacheRetention: 'short',
    maxRequestImageBytes: 20 * 1024 * 1024,
    maxRequestImages: 50,
    imageOffloadCountQuantum: 10,
    requestImageBudgetCount: 20,
    requestImagePixelBudget: 2048 * 2048,
    retryPolicy: resolveRetryPolicy(
      { mode: 'normal', maxRetries: 1, retryableCodes: ['SERVER', 'TRANSPORT', 'TIMEOUT'] },
      route,
    ),
  }
  let profiles = new Map([[route, profile]])
  const adapter = new PiAiAdapter({
    profiles: () => profiles,
    async resolveApiKey(id, selected) {
      if (id !== route || selected !== profile) throw new LlmError('ChatGPT 连接已变更。', 'AUTH')
      return readToken()
    },
    prepareHeaders(request, headers) {
      signal.throwIfAborted()
      if (request.provider !== route || request.baseURL !== baseUrl) throw new Error('ChatGPT 连接已变更。')
      if (limit.paused) throw new Error(limitMessage)
      // DSH attaches a sessionId even to some auxiliary jobs. Only ordinary
      // turns and context compaction belong to the active conversation.
      const auxiliary = request.purpose !== undefined && request.purpose !== 'compaction'
      if ((auxiliary || !request.sessionId?.trim()) && !independent()) {
        throw new Error('请在 ChatGPT 设置中允许辅助任务和独立调用。')
      }
      return headers
    },
    // Only this plugin's token callback can supply a credential. Never fall
    // back to OPENAI_API_KEY or another provider's saved login.
    auth: {
      authContext: {
        async env() {
          return undefined
        },
        async fileExists() {
          return false
        },
      },
      credentials: {
        async read() {
          return undefined
        },
        async list() {
          return []
        },
        async modify() {
          throw new Error('凭据由 ChatGPT 登录管理。')
        },
        async delete() {
          throw new Error('凭据由 ChatGPT 登录管理。')
        },
      },
    },
    resolveAttachments: () => ctx.get('attachments'),
    resolveImageAccess: (attachments, ref) =>
      resolveImageAttachmentAccess(attachments, (path) => ctx.get('fs')?.processPathFromHostPath(path), ref),
  })
  return Object.assign(adapter, {
    configureModels(preferences: ModelPreference[]) {
      const byId = new Map(preferences.map((p) => [p.id, p]))
      const models: typeof defaults = []
      const rows = defaults.map((model) => {
        const preference = byId.get(model.id) ?? { id: model.id, enabled: true }
        const contextWindow = preference.contextWindow ?? model.contextWindow
        if (preference.enabled) {
          models.push({ ...model, contextWindow, maxTokens: Math.min(contextWindow, model.maxTokens) })
        }
        return { ...preference, defaultWindow: model.contextWindow }
      })
      // PiAiAdapter caches the directory by map identity. Keep the same quota pause state.
      profile.piProvider = provider(models, signal, readToken, independent, limit)
      profiles = new Map([[route, profile]])
      return rows
    },
  })
}
