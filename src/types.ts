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
  models: string[]
  independent: boolean
  quotaEnabled: boolean
  quota?: Quota
  quotaError?: string
  error?: string
}
