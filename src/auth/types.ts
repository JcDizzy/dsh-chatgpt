export const ISSUER = 'https://auth.openai.com'
export const RESOURCE = 'https://api.openai.com/v1'
export const PLAN_SCOPE = 'chatgpt.tokens.use.direct'
export const SCOPES = `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`

export interface Registration {
  issuer: string
  subject: string
  issuedClientId: string
  hostId: string
  displayEmail?: string
  idToken?: string
}

/** Host-only credentials. Never serialize this object into a client response. */
export interface Credential extends Registration {
  schemaVersion: 1
  accessToken: string
  refreshToken?: string
  idToken: string
  grantedScopes: string[]
  receivedAt: number
  expiresAt: number
  earliestRefreshAt?: number
}

export type AuthErrorCode =
  | 'cancelled'
  | 'timeout'
  | 'listener_unavailable'
  | 'invalid_callback'
  | 'access_denied'
  | 'authorization_failed'
  | 'registration_incomplete'
  | 'invalid_identity'
  | 'invalid_response'
  | 'invalid_grant'
  | 'network_error'
  | 'service_unavailable'
  | 'refresh_unavailable'

export class AuthError extends Error {
  constructor(
    public readonly code: AuthErrorCode,
    message: string,
    public readonly status?: number,
    public readonly issuedClientId?: string,
  ) {
    super(message)
    this.name = 'AuthError'
  }
}

export interface WebCallback {
  port: number
  attach(handler: import('node:http').RequestListener): () => void
}

export interface SignInOptions {
  web?: WebCallback
  hostId: string
  registration?: Registration
  /** Only when the user explicitly asks to grant missing plan access. */
  requestConsent?: boolean
  timeoutMs?: number
  signal?: AbortSignal
}

export interface SignInAttempt {
  attemptId: string
  /** Only the host desktop flow can include an ID-token hint. */
  authorizationUrl: string
  completion: Promise<Credential>
  cancel(): void
}
