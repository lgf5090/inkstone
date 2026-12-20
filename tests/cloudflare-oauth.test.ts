// @vitest-environment node
/**
 * CF-21: Cloudflare OAuth 2.0 with PKCE.
 *
 * The token endpoint and account discovery are the two external calls this flow makes, so the test
 * stubs exactly those hosts and asserts the state row, the token bundle, refresh and revocation.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Env } from '../src/worker/env'
import { readAccountCredentials, writeAccountCredentials } from '../src/worker/cloudflare/credentials'
import { ensureFreshOAuthCredentials, internalRedirect, refreshCloudflareOAuth } from '../src/worker/cloudflare/oauth'
import {
  cfJson,
  makeCloudflareBed,
  seedAccount,
  TEST_USER,
  type CloudflareTestBed,
} from './cloudflare-fixtures'

const ACCOUNT = 'a'.repeat(26)

const mocks = vi.hoisted(() => ({ userId: '' }))

vi.mock('../src/worker/middleware/auth', () => ({
  requireAuth: async (
    c: { set: (key: string, value: string) => void },
    next: () => Promise<void>,
  ) => {
    c.set('userId', mocks.userId)
    await next()
  },
  loadSession: async (
    c: { set: (key: string, value: string) => void },
    next: () => Promise<void>,
  ) => {
    if (mocks.userId) c.set('userId', mocks.userId)
    await next()
  },
}))

let bed: CloudflareTestBed
let tokenForms: URLSearchParams[]
let revokeForms: URLSearchParams[]

interface StubOptions {
  accessToken?: string
  refreshToken?: string
  accountRows?: Array<{ id: string; name: string }>
}

function formOf(body: BodyInit | null | undefined): URLSearchParams {
  if (typeof body === 'string') return new URLSearchParams(body)
  if (body instanceof URLSearchParams) return new URLSearchParams(body)
  return new URLSearchParams()
}

function stubOAuth(options: StubOptions = {}): void {
  tokenForms = []
  revokeForms = []
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url)
    if (url.hostname === 'dash.cloudflare.com' && url.pathname === '/oauth2/token') {
      tokenForms.push(formOf(init?.body))
      return Response.json({
        access_token: options.accessToken ?? 'access-1',
        refresh_token: options.refreshToken ?? 'refresh-1',
        expires_in: 3600,
        scope: 'account.read offline_access',
        token_type: 'Bearer',
      })
    }
    if (url.hostname === 'dash.cloudflare.com' && url.pathname === '/oauth2/revoke') {
      revokeForms.push(formOf(init?.body))
      return Response.json({})
    }
    if (url.hostname === 'api.cloudflare.com' && url.pathname === '/client/v4/accounts') {
      return cfJson(options.accountRows ?? [{ id: 'cf-1', name: 'Alpha' }])
    }
    throw new Error(`Unexpected outbound fetch in an OAuth test: ${url.toString()}`)
  })
}

async function start(): Promise<URL> {
  const response = await bed.app.request('/api/cloudflare/oauth/start', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ scopes: ['account.read'], redirectTo: '/cloudflare/accounts' }),
  }, bed.env)
  expect(response.status).toBe(200)
  const body = await response.json() as { url: string }
  return new URL(body.url)
}

async function connect(): Promise<string> {
  const authorize = await start()
  const state = authorize.searchParams.get('state') ?? ''
  const response = await bed.app.request(
    `/api/cloudflare/oauth/callback?code=code-1&state=${encodeURIComponent(state)}`,
    {},
    bed.env,
  )
  expect(response.status).toBe(302)
  expect(response.headers.get('location')).toContain('oauth=connected')
  const row = await bed.env.DB.prepare(
    `SELECT id FROM cloudflare_account WHERE user_id = ? AND auth_type = 'oauth'`,
  ).bind(TEST_USER).first<{ id: string }>()
  expect(row?.id).toBeTruthy()
  return row?.id ?? ''
}

beforeEach(async () => {
  mocks.userId = TEST_USER
  bed = await makeCloudflareBed()
  await seedAccount(bed, TEST_USER, { id: ACCOUNT, name: 'Token account', token: 'token-a', accountId: 'cf-a' })
  const env = bed.env as Env
  env.CF_OAUTH_CLIENT_ID = 'client-1'
  env.CF_OAUTH_CLIENT_SECRET = 'secret-1'
})

afterEach(() => vi.unstubAllGlobals())

describe('Cloudflare OAuth', () => {
  it('reports configuration and refuses to start when the client id is missing', async () => {
    delete (bed.env as Env).CF_OAUTH_CLIENT_ID
    const config = await bed.app.request('/api/cloudflare/oauth/config', {}, bed.env)
    expect(await config.json()).toMatchObject({ configured: false })
    const refused = await bed.app.request('/api/cloudflare/oauth/start', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scopes: ['account.read'] }),
    }, bed.env)
    expect(refused.status).toBe(503)
  })

  it('redirects a callback that arrives without a session back to the accounts page', async () => {
    mocks.userId = ''
    const response = await bed.app.request('/api/cloudflare/oauth/callback?code=code-1&state=state-1', {}, bed.env)
    expect(response.status).toBe(302)
    expect(response.headers.get('location')).toBe('/cloudflare/accounts?oauth=unauthenticated')
  })

  it('refuses a return address outside the Cloudflare app or carrying control characters', async () => {
    for (const redirectTo of ['/notes', '//evil.example.com/cloudflare/accounts', '/cloudflare/accounts\r\nX-Injected: 1', '/cloudflare/accounts\\evil', '/cloudflare/accounts\u0000']) {
      expect(() => internalRedirect(redirectTo)).toThrow(/internal path/)
    }
    expect(internalRedirect(undefined)).toBe('/cloudflare/accounts')
    expect(internalRedirect('/cloudflare/accounts?welcome=1')).toBe('/cloudflare/accounts?welcome=1')
    const response = await bed.app.request('/api/cloudflare/oauth/start', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scopes: ['account.read'], redirectTo: '/notes' }),
    }, bed.env)
    expect(response.status).toBe(400)
  })

  it('builds a PKCE consent URL and stores only the state hash plus a sealed verifier', async () => {
    const authorize = await start()
    expect(authorize.origin).toBe('https://dash.cloudflare.com')
    expect(authorize.pathname).toBe('/oauth2/auth')
    expect(authorize.searchParams.get('client_id')).toBe('client-1')
    expect(authorize.searchParams.get('code_challenge_method')).toBe('S256')
    expect(authorize.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(authorize.searchParams.get('scope')).toContain('offline_access')
    const state = authorize.searchParams.get('state') ?? ''
    expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/)

    const row = await bed.env.DB.prepare(
      'SELECT state_hash, verifier_ciphertext, scopes FROM cloudflare_oauth_state WHERE user_id = ? AND state_hash = ?',
    ).bind(TEST_USER, await sha256Hex(state)).first<{ verifier_ciphertext: string; scopes: string }>()
    expect(row?.verifier_ciphertext.startsWith('v1.')).toBe(true)
    expect(row?.verifier_ciphertext).not.toContain('verifier')
    expect(row?.scopes).toContain('offline_access')
  })

  it('exchanges the code and creates an OAuth account with a refresh token', async () => {
    stubOAuth()
    const accountId = await connect()
    const credentials = await readAccountCredentials(bed.env, accountId)
    expect(credentials).toMatchObject({
      api_token: 'access-1',
      oauth_refresh_token: 'refresh-1',
    })
    expect(Number(credentials?.oauth_expires_at)).toBeGreaterThan(Date.now())
    expect(tokenForms[0].get('grant_type')).toBe('authorization_code')
    expect(tokenForms[0].get('code_verifier')).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(tokenForms[0].get('client_secret')).toBe('secret-1')

    const row = await bed.env.DB.prepare(
      'SELECT name, cf_account_id, has_credentials, is_active FROM cloudflare_account WHERE user_id = ? AND id = ?',
    ).bind(TEST_USER, accountId).first<Record<string, unknown>>()
    expect(row).toMatchObject({ name: 'Alpha', cf_account_id: 'cf-1', has_credentials: 1, is_active: 1 })
  })

  it('refreshes and revokes an OAuth account', async () => {
    stubOAuth()
    const accountId = await connect()

    stubOAuth({ accessToken: 'access-2', refreshToken: 'refresh-2' })
    const refreshed = await bed.app.request(`/api/cloudflare/oauth/${accountId}/refresh`, { method: 'POST' }, bed.env)
    expect(refreshed.status).toBe(200)
    expect(tokenForms[0].get('grant_type')).toBe('refresh_token')
    expect(tokenForms[0].get('refresh_token')).toBe('refresh-1')
    const afterRefresh = await readAccountCredentials(bed.env, accountId)
    expect(afterRefresh).toMatchObject({ api_token: 'access-2', oauth_refresh_token: 'refresh-2' })

    stubOAuth()
    const revoked = await bed.app.request(`/api/cloudflare/oauth/${accountId}/revoke`, { method: 'POST' }, bed.env)
    expect(revoked.status).toBe(200)
    expect(revokeForms[0].get('token')).toBe('refresh-2')
    expect(await readAccountCredentials(bed.env, accountId)).toBeNull()
    const row = await bed.env.DB.prepare(
      'SELECT has_credentials, is_active FROM cloudflare_account WHERE user_id = ? AND id = ?',
    ).bind(TEST_USER, accountId).first<{ has_credentials: number; is_active: number }>()
    expect(row).toEqual({ has_credentials: 0, is_active: 0 })
  })

  it('rejects a replayed callback after the state is consumed', async () => {
    stubOAuth()
    const authorize = await start()
    const state = authorize.searchParams.get('state') ?? ''
    const path = `/api/cloudflare/oauth/callback?code=code-1&state=${encodeURIComponent(state)}`
    expect((await bed.app.request(path, {}, bed.env)).status).toBe(302)
    const replay = await bed.app.request(path, {}, bed.env)
    expect(replay.status).toBe(302)
    expect(replay.headers.get('location')).toContain('oauth=invalid_state')
  })

  it('shares one upstream refresh across concurrent expired-token calls', async () => {
    stubOAuth()
    const accountId = await connect()
    await writeAccountCredentials(bed.env, accountId, { oauth_expires_at: String(Date.now() - 1000) })
    const expired = await readAccountCredentials(bed.env, accountId)
    expect(expired?.oauth_refresh_token).toBe('refresh-1')

    let refreshCalls = 0
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url)
      if (url.hostname === 'dash.cloudflare.com' && url.pathname === '/oauth2/token') {
        refreshCalls += 1
        if (refreshCalls > 1) {
          return new Response(JSON.stringify({ error: 'invalid_grant' }), {
            status: 400,
            headers: { 'content-type': 'application/json' },
          })
        }
        return Response.json({
          access_token: 'access-2',
          refresh_token: 'refresh-2',
          expires_in: 3600,
          scope: 'account.read offline_access',
          token_type: 'Bearer',
        })
      }
      throw new Error(`Unexpected outbound fetch in an OAuth test: ${url.toString()}`)
    })

    const [first, second] = await Promise.all([
      ensureFreshOAuthCredentials(bed.env, accountId, expired ?? {}),
      ensureFreshOAuthCredentials(bed.env, accountId, expired ?? {}),
    ])
    expect(refreshCalls).toBe(1)
    expect(first.api_token).toBe('access-2')
    expect(second.oauth_refresh_token).toBe('refresh-2')
    expect((await readAccountCredentials(bed.env, accountId))?.api_token).toBe('access-2')
  })

  it('keeps a concurrently rotated bundle instead of overwriting it with a late refresh', async () => {
    stubOAuth()
    const accountId = await connect()
    await writeAccountCredentials(bed.env, accountId, {
      api_token: 'access-2',
      oauth_refresh_token: 'refresh-2',
      oauth_expires_at: String(Date.now() + 3_600_000),
    })
    stubOAuth({ accessToken: 'access-late', refreshToken: 'refresh-late' })
    const stale = {
      api_token: 'access-1',
      oauth_refresh_token: 'refresh-1',
      oauth_expires_at: String(Date.now() - 1000),
    }
    const result = await refreshCloudflareOAuth(bed.env, accountId, stale, true)
    expect(tokenForms[0].get('refresh_token')).toBe('refresh-1')
    expect(result.api_token).toBe('access-2')
    expect(result.oauth_refresh_token).toBe('refresh-2')
    const stored = await readAccountCredentials(bed.env, accountId)
    expect(stored?.api_token).toBe('access-2')
    expect(stored?.oauth_refresh_token).toBe('refresh-2')
  })

  it('answers a repeated refresh click from the stored bundle within the debounce window', async () => {
    stubOAuth()
    const accountId = await connect()
    let refreshCalls = 0
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url)
      if (url.hostname === 'dash.cloudflare.com' && url.pathname === '/oauth2/token') {
        refreshCalls += 1
        return Response.json({
          access_token: `access-${refreshCalls + 1}`,
          refresh_token: `refresh-${refreshCalls + 1}`,
          expires_in: 3600,
          scope: 'account.read offline_access',
          token_type: 'Bearer',
        })
      }
      throw new Error(`Unexpected outbound fetch in an OAuth test: ${url.toString()}`)
    })
    const path = `/api/cloudflare/oauth/${accountId}/refresh`
    expect((await bed.app.request(path, { method: 'POST' }, bed.env)).status).toBe(200)
    expect((await bed.app.request(path, { method: 'POST' }, bed.env)).status).toBe(200)
    expect(refreshCalls).toBe(1)
  })
})

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, '0')).join('')
}
