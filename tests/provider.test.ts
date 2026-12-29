import assert from 'node:assert/strict'
import test from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import { AttachmentId, ImageVariantId, type ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import {
  BlockAssembler,
  createToolResultMessage,
  ReasoningEffortId,
  type GenerateOptions,
} from '@deepseek-ai/dsh-llm'
import { PiAiAdapter } from '@deepseek-ai/dsh-llm-pi-ai'
import { SessionId } from '@deepseek-ai/dsh-session'
import { createAdapter } from '../src/provider.js'

const catalog = {
  models: [
    { slug: 'hidden', display_name: 'Disabled', visibility: 'hide' },
    {
      slug: 'future-model',
      display_name: 'Future',
      visibility: 'list',
      context_window: 238_000,
      input_modalities: ['text', 'image'],
      supported_reasoning_levels: [{ effort: 'low' }, { effort: 'xhigh' }],
    },
    { slug: 'future-model', display_name: 'Duplicate', visibility: 'list' },
    { slug: 'chat', display_name: 'Chat', visibility: 'list' },
  ],
}
const ctx = { get: () => undefined } as unknown as Context
const fresh = () =>
  createAdapter(
    ctx,
    catalog,
    async () => 'fixture',
    () => false,
    new AbortController().signal,
  )
const request: GenerateOptions = {
  provider: 'chatgpt',
  model: 'future-model',
  sessionId: SessionId('session-1'),
  messages: [{ role: 'user', content: [{ type: 'text', text: 'Look up item' }] }],
  tools: [{ name: 'lookup', description: 'Lookup', parameters: { type: 'object', properties: {} } }],
  system: 'Use tools',
  reasoningEffort: ReasoningEffortId('xhigh'),
  temperature: 0,
  maxTokens: 512,
}
async function run(adapter: PiAiAdapter, options: GenerateOptions) {
  const result = new BlockAssembler()
  const call = await adapter.prepareCall(options.provider, options.model)
  for await (const chunk of call.stream(options)) result.push(chunk)
  return result
}

function completed(item: object): Response {
  const events = [
    { type: 'response.output_item.done', output_index: 0, item },
    {
      type: 'response.completed',
      response: {
        id: 'resp_fixture',
        status: 'completed',
        output: [item],
        usage: { input_tokens: 18, output_tokens: 6, input_tokens_details: { cached_tokens: 10 } },
      },
    },
  ]
  return new Response(events.map((event) => 'data: ' + JSON.stringify(event) + '\n\n').join(''), {
    headers: { 'content-type': 'text/event-stream' },
  })
}

test('native picker exposes the signed-in catalog in order with real modalities and reasoning levels', async () => {
  const adapter = fresh()
  assert.ok(adapter instanceof PiAiAdapter)
  assert.deepEqual(
    (await adapter.listModels('chatgpt')).map((model) => model.id),
    ['future-model', 'chat'],
  )
  assert.deepEqual(adapter.providerInfo('chatgpt'), { id: 'chatgpt', name: 'ChatGPT' })
  const model = await adapter.resolveModel('chatgpt', request.model)
  assert.equal(model.context?.contextWindow, 238_000)
  assert.deepEqual(model.inputModalities, ['text', 'image'])
  assert.deepEqual(
    model.reasoning?.efforts.map((level) => level.id),
    ['low', 'xhigh'],
  )
  await assert.rejects(adapter.resolveModel('chatgpt', 'hidden'), { code: 'UNKNOWN_MODEL' })
  await assert.rejects(run(adapter, { ...request, reasoningEffort: ReasoningEffortId('medium') }), {
    code: 'UNSUPPORTED_REASONING_EFFORT',
  })
})

test('native pi-ai Responses streams tool calls, replays tool results, and reports usage to DSH', async (t) => {
  const calls: RequestInit[] = []
  const urls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    urls.push(String(url))
    calls.push(init)
    return calls.length === 1
      ? completed({ type: 'function_call', id: 'fc_a', call_id: 'call_a', name: 'lookup', arguments: '{}' })
      : completed({
          type: 'message',
          id: 'msg_final',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'Done' }],
        })
  })
  const adapter = fresh()
  const first = await run(adapter, request)
  const block = first.blocks()[0]
  assert.ok(block?.type === 'tool-call', JSON.stringify(first.finish))
  assert.equal(block.name, 'lookup')
  const assistant = first.message({
    provider: request.provider,
    model: request.model,
    replayState: first.replayState,
  })
  const result = createToolResultMessage({
    callId: block.id,
    content: [{ type: 'text', text: '42' }],
    isError: false,
  })
  const second = await run(adapter, { ...request, messages: [...request.messages, assistant, result] })
  assert.deepEqual(second.blocks(), [{ type: 'text', text: 'Done' }])
  assert.equal(second.usage?.cacheReadTokens, 10)
  assert.equal(calls.length, 2)
  for (const [i, init] of calls.entries()) {
    assert.equal(urls[i], 'https://api.openai.com/v1/responses')
    assert.equal(init.redirect, 'error')
    const headers = new Headers(init.headers)
    assert.equal(headers.get('authorization'), 'Bearer fixture')
    assert.equal(headers.get('openai-organization'), null)
    assert.equal(headers.get('openai-project'), null)
    const body = JSON.parse(String(init.body))
    assert.equal(body.store, false)
    assert.equal(body.stream, true)
    assert.equal(body.model, 'future-model')
    assert.equal(body.reasoning.effort, 'xhigh')
    for (const key of ['tools', 'max_output_tokens', 'temperature', 'previous_response_id'])
      assert.ok(!(key in body))
    assert.ok(body.input.every((item: { role: string }) => item.role !== 'system'))
    assert.ok(body.input.some((item: { type: string }) => item.type === 'additional_tools'))
  }
  const history = JSON.parse(String(calls[1].body)).input
  assert.equal(history.find((item: { type: string }) => item.type === 'function_call').call_id, 'call_a')
  assert.equal(
    history.find((item: { type: string }) => item.type === 'function_call_output').call_id,
    'call_a',
  )
})

test('sessionless, missing credential and disposed requests cannot spend quota', async (t) => {
  const network = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('unexpected request')
  })
  const lifetime = new AbortController()
  let token = ''
  const adapter = createAdapter(
    ctx,
    catalog,
    async () => token,
    () => false,
    lifetime.signal,
  )
  assert.deepEqual(await adapter.listModels('chatgpt'), [])
  await assert.rejects(run(adapter, request), { code: 'MISSING_CREDENTIAL' })
  token = 'sk-forbidden'
  await assert.rejects(run(adapter, request), { code: 'MISSING_CREDENTIAL' })
  token = 'fixture'
  await assert.rejects(run(adapter, { ...request, sessionId: undefined }), /独立调用/)
  await assert.rejects(run(adapter, { ...request, purpose: 'session-title' }), /辅助任务/)
  lifetime.abort()
  await assert.rejects(run(adapter, request), { name: 'AbortError' })
  assert.equal(network.mock.callCount(), 0)
})

test('explicitly enabled independent calls renew a rejected token once before streaming', async (t) => {
  const calls: RequestInit[] = []
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    calls.push(init)
    if (calls.length === 1) return Response.json({ error: { code: 'token_expired' } }, { status: 401 })
    return completed({
      type: 'message',
      id: 'msg_ok',
      role: 'assistant',
      content: [{ type: 'output_text', text: 'OK' }],
    })
  })
  const adapter = createAdapter(
    ctx,
    catalog,
    async (rejected) => (rejected === 'original' ? 'renewed' : 'original'),
    () => true,
    new AbortController().signal,
  )
  const answer = await run(adapter, {
    ...request,
    model: 'chat',
    sessionId: undefined,
    reasoningEffort: undefined,
  })
  assert.deepEqual(answer.blocks(), [{ type: 'text', text: 'OK' }])
  assert.deepEqual(
    calls.map((call) => new Headers(call.headers).get('authorization')),
    ['Bearer original', 'Bearer renewed'],
  )
  assert.equal(calls[0].body, calls[1].body)
  const body = JSON.parse(String(calls[0].body))
  assert.ok(body.input.some((item: { role: string }) => item.role === 'developer'))
  assert.ok(body.input.every((item: { role: string }) => item.role !== 'system'))
  assert.ok(!('reasoning' in body))
})

test('other admission failures and repeated token expiry do not trigger retry loops', async (t) => {
  let code = 'subscription_sharing_invalid_user'
  const network = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ error: { code } }, { status: 401, headers: { 'x-request-id': 'req_test' } }),
  )
  const adapter = createAdapter(
    ctx,
    catalog,
    async (rejected) => (rejected ? 'other' : 'original'),
    () => false,
    new AbortController().signal,
  )
  const first = (await run(adapter, request)).finish
  assert.ok(first?.kind === 'error')
  assert.equal(first.failure.code, 'AUTH')
  assert.equal(first.failure.status, 401)
  assert.equal(first.failure.requestId, 'req_test')
  assert.equal(network.mock.callCount(), 1)
  code = 'token_expired'
  assert.equal((await run(adapter, request)).finish?.kind, 'error')
  assert.equal(network.mock.callCount(), 3)
  const unavailable = createAdapter(
    ctx,
    catalog,
    async (rejected) => {
      if (rejected) throw new Error('refresh unavailable')
      return 'original'
    },
    () => false,
    new AbortController().signal,
  )
  const failed = (await run(unavailable, request)).finish
  assert.ok(failed?.kind === 'error')
  assert.equal(failed.failure.code, 'AUTH')
  assert.equal(network.mock.callCount(), 4)
})

test('image input uses DSH attachment bytes and is refused for text-only models', async (t) => {
  const data = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  )
  const attachment: ImageAttachmentRef = {
    attachmentId: AttachmentId('pixel'),
    width: 1,
    height: 1,
    mediaType: 'image/png',
    bytes: data.length,
  }
  const attachments = {
    imageHostPath: () => undefined,
    readImageRequest: async () => ({
      ...attachment,
      attachment,
      data,
      variantId: ImageVariantId('pixel-small'),
    }),
  }
  const host = { get: (id: string) => (id === 'attachments' ? attachments : undefined) } as unknown as Context
  const adapter = createAdapter(
    host,
    catalog,
    async () => 'fixture',
    () => false,
    new AbortController().signal,
  )
  const prompt: GenerateOptions = {
    ...request,
    reasoningEffort: undefined,
    messages: [{ role: 'user', content: [{ type: 'image', attachment }] }],
  }
  let sent = ''
  const network = t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    sent = String(init.body)
    return completed({
      type: 'message',
      id: 'msg_ok',
      role: 'assistant',
      content: [{ type: 'output_text', text: 'OK' }],
    })
  })
  await assert.rejects(run(adapter, { ...prompt, model: 'chat' }), { code: 'UNSUPPORTED_CONTENT' })
  assert.equal((await run(adapter, prompt)).finish?.kind, 'stop')
  assert.equal(network.mock.callCount(), 1)
  assert.ok(sent.includes('data:image/png;base64,' + data.toString('base64')))
})

test('sign-out cancels a pending inference request', { timeout: 5000 }, async (t) => {
  const lifetime = new AbortController()
  const adapter = createAdapter(
    ctx,
    catalog,
    async () => 'fixture',
    () => false,
    lifetime.signal,
  )
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const pending = new Promise<Response>((_, reject) => {
      init.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
    })
    lifetime.abort()
    return pending
  })
  assert.equal((await run(adapter, request)).finish?.kind, 'aborted')
})

test('an explicit subscription limit pauses the route without retries or API fallback', async (t) => {
  const notify = t.mock.fn()
  const adapter = createAdapter(
    ctx,
    catalog,
    async () => 'fixture',
    () => false,
    new AbortController().signal,
    notify,
  )
  const network = t.mock.method(globalThis, 'fetch', async () =>
    Response.json(
      {
        error: { code: 'subscription_sharing_usage_limit_exceeded', message: 'usage limit' },
      },
      { status: 429 },
    ),
  )
  const failed = (await run(adapter, request)).finish
  assert.ok(failed?.kind === 'error')
  assert.equal(failed.failure.status, 429)
  assert.equal(notify.mock.callCount(), 1)
  await assert.rejects(run(adapter, request), /应用限额/)
  assert.equal(network.mock.callCount(), 1)
})

// The optional session-title plugin contributes this declaration in a live DSH host.
declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap {
    'session-title': true
  }
}
