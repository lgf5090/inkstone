/**
 * The Cloudflare OAuth door: configuration, start, status, refresh and revoke.
 *
 * `start` answers the consent URL; the caller performs the top-level navigation. No token ever passes
 * through this module.
 */
import { cfRequest } from './client'

export interface CloudflareOAuthConfig {
  configured: boolean
  defaultScopes: string[]
  callbackPath: string
}

export interface CloudflareOAuthStatus {
  configured: boolean
  hasRefreshToken: boolean
  expiresAt: number | null
  scope: string
  tokenType: string
}

const BASE = '/oauth'

export const oauthApi = {
  config: () => cfRequest<CloudflareOAuthConfig>(`${BASE}/config`),

  start: (scopes: string, redirectTo = '/cloudflare/accounts') =>
    cfRequest<{ url: string; scopes: string[] }>(`${BASE}/start`, {
      method: 'POST',
      body: { scopes: scopes.split(/[\s,]+/).filter(Boolean), redirectTo },
    }),

  status: (accountId: string) =>
    cfRequest<CloudflareOAuthStatus>(`${BASE}/${encodeURIComponent(accountId)}/status`),

  refresh: (accountId: string) =>
    cfRequest<CloudflareOAuthStatus>(`${BASE}/${encodeURIComponent(accountId)}/refresh`, { method: 'POST' }),

  revoke: (accountId: string) =>
    cfRequest<{ revoked: true }>(`${BASE}/${encodeURIComponent(accountId)}/revoke`, { method: 'POST' }),
}
