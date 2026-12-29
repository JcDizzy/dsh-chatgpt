import { z } from 'zod'

export const modelPreference = z.strictObject({
  id: z.string().min(1),
  enabled: z.boolean(),
  contextWindow: z.int().positive().optional(),
})
export type ModelPreference = z.infer<typeof modelPreference>

export interface QuotaWindow {
  label: string
  remaining: number
  resetsAt?: number // Unix ms
}
export interface Quota {
  updatedAt: number
  windows: QuotaWindow[]
  credits?: string
  plan?: string
}
export interface Status {
  authenticated: boolean
  signingIn: boolean
  needsConsent?: boolean
  email?: string
  models: (ModelPreference & { defaultWindow: number })[]
  independent: boolean
  quotaEnabled: boolean
  quota?: Quota
  quotaError?: string
  error?: string
}
