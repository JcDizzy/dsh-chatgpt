import { constants } from 'node:fs'
import { open, lstat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import type { Quota, QuotaWindow } from './types.js'

// Deliberately separate from SIWC. No login, refresh, Keychain access or configurable proxy.
const localLogin = z.object({
  auth_mode: z.literal('chatgpt').optional(),
  tokens: z.object({
    access_token: z
      .string()
      .min(1)
      .max(65536)
      .regex(/^[!-~]+$/),
    account_id: z
      .string()
      .min(1)
      .max(256)
      .regex(/^[a-zA-Z0-9_.:-]+$/)
      .nullish(),
  }),
})
const windowSchema = z.object({
  used_percent: z.number().min(0).max(100),
  limit_window_seconds: z.number().int().positive().optional(),
  reset_at: z.number().int().positive().max(8640000000000).nullish(),
})
const usage = z.object({
  plan_type: z
    .string()
    .regex(/^[a-zA-Z0-9 _-]{1,48}$/)
    .nullish(),
  rate_limit: z
    .object({
      primary_window: windowSchema.nullish(),
      secondary_window: windowSchema.nullish(),
    })
    .nullish(),
  credits: z
    .object({
      balance: z.union([z.string().regex(/^\d+(\.\d+)?$/), z.number().nonnegative()]).nullish(),
      unlimited: z.boolean().optional(),
    })
    .nullish(),
})

export class QuotaError extends Error {}
function duration(seconds: number | undefined, fallback: string) {
  if (!seconds) return fallback
  if (seconds % 86400 === 0) return seconds / 86400 + ' 天'
  if (seconds % 3600 === 0) return seconds / 3600 + ' 小时'
  return Math.ceil(seconds / 60) + ' 分钟'
}
export function parseQuota(raw: unknown): Quota {
  const result = usage.safeParse(raw)
  if (!result.success) throw new QuotaError('暂时无法识别 Codex 额度数据。')
  const { plan_type, rate_limit, credits } = result.data
  const windows: QuotaWindow[] = []
  for (const [idx, item] of [rate_limit?.primary_window, rate_limit?.secondary_window].entries()) {
    if (!item) continue
    windows.push({
      label: duration(item.limit_window_seconds, idx ? '次额度' : '主额度'),
      remaining: Math.round((100 - item.used_percent) * 100) / 100,
      ...(item.reset_at ? { resetsAt: item.reset_at * 1000 } : {}),
    })
  }
  const balance = credits?.unlimited ? '不限' : credits?.balance
  if (!windows.length && balance == null) throw new QuotaError('Codex 未提供剩余额度。')
  return {
    updatedAt: Date.now(),
    windows,
    ...(plan_type ? { plan: plan_type } : {}),
    ...(balance != null ? { credits: String(balance) } : {}),
  }
}

async function localAccount() {
  // Restrict reads to the standard per-user file, never accept a path from the client or workspace.
  const path = join(homedir(), '.codex', 'auth.json')
  try {
    if (!(await lstat(path)).isFile()) throw new Error()
    const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
      const info = await file.stat()
      if (
        !info.isFile() ||
        info.size > 512 * 1024 ||
        (process.platform !== 'win32' && info.uid !== process.getuid?.())
      )
        throw new Error()
      return localLogin.parse(JSON.parse(await file.readFile('utf8'))).tokens
    } finally {
      await file.close()
    }
  } catch {
    throw new QuotaError('没有可用的本机 Codex 文件登录。可在 ChatGPT 用量页查看。')
  }
}

export async function readQuota(signal: AbortSignal): Promise<Quota> {
  signal.throwIfAborted()
  const login = await localAccount()
  signal.throwIfAborted()
  let response: Response
  try {
    response = await fetch('https://chatgpt.com/backend-api/wham/usage', {
      method: 'GET',
      redirect: 'error',
      cache: 'no-store',
      credentials: 'omit',
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      headers: {
        Accept: 'application/json',
        Authorization: 'Bearer ' + login.access_token,
        ...(login.account_id ? { 'ChatGPT-Account-Id': login.account_id } : {}),
      },
    })
  } catch {
    throw new QuotaError('无法连接 Codex 额度服务。')
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    if ([401, 403].includes(response.status))
      throw new QuotaError('额度查询未获授权，请检查 Codex 登录状态。')
    throw new QuotaError('额度查询失败，请稍后重试。')
  }
  try {
    return parseQuota(await response.json())
  } catch {
    throw new QuotaError('未获得可用的 Codex 额度数据。')
  }
}
