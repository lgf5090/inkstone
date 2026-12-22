// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CALENDAR_SCHEMA_STATEMENTS } from '../src/worker/calendar/schema'
import {
  createCalendarConnection,
  getCalendarConnection,
  listCalendarConnections,
  loadCalendarCredential,
} from '../src/worker/calendar/connections'
import {
  discoverCalendarConnection,
  discoverCalendarHome,
  extractFirstHref,
  extractFirstText,
  parseCalendarPrivileges,
  resolvePreset,
  validateConnectionUrl,
} from '../src/worker/calendar/discovery'
import {
  assertInternalRedirect,
  completeOAuth,
  ensureAccessToken,
  safeInternalPath,
  startOAuth,
  type CalendarOAuthCredential,
} from '../src/worker/calendar/oauth'
import {
  decryptCalendarCredential,
  decryptCalendarOAuthVerifier,
  encryptCalendarCredential,
  encryptCalendarOAuthVerifier,
} from '../src/worker/lib/crypto'
import { sha256Hex } from '../src/worker/lib/encoding'
import { errorResponse } from '../src/worker/lib/errors'
import { newId } from '../src/worker/lib/id'
import type { AppBindings, Env } from '../src/worker/env'
import { calendarSyncRoutes } from '../src/worker/routes/calendar-sync'
import { CalendarStore } from '../src/worker/calendar/store'
import { syncDueProviderConnections } from '../src/worker/calendar/provider-sync'
import { refreshCalendarOAuthToken } from '../src/worker/calendar/oauth-token'
import { testBindings, testDurableObjectNamespace } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

const USER = 'a'.repeat(26)
const OTHER = 'b'.repeat(26)
const GOOGLE_SCOPE = 'https://www.googleapis.com/auth/calendar'
const GOOGLE_READ_SCOPE = 'https://www.googleapis.com/auth/calendar.readonly'

const mocks = vi.hoisted(() => ({ userId: 'a'.repeat(26), projectSync: vi.fn() }))
const hostGuard = vi.hoisted(() => ({
  resolvePublicHost: vi.fn(async (_hostname: string): Promise<'ok' | 'blocked' | 'unresolved' | 'failed'> => 'ok'),
}))

vi.mock('../src/worker/lib/host-guard', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/worker/lib/host-guard')>()
  return { ...actual, resolvePublicHost: hostGuard.resolvePublicHost }
})

vi.mock('../src/worker/project/project-calendar', () => ({
  syncProjectCardForCalendarEvent: mocks.projectSync,
}))

vi.mock('../src/worker/middleware/auth', () => ({
  requireAuth: async (
    c: { set: (key: string, value: string) => void },
    next: () => Promise<void>,
  ) => {
    if (!mocks.userId) {
      const { ApiError } = await import('../src/worker/lib/errors')
      throw new ApiError(401, 'unauthenticated', 'Authentication required')
    }
    c.set('userId', mocks.userId)
    await next()
  },
}))

interface Vault {
  namespace: DurableObjectNamespace
  entries: Map<string, { scope: string; value: unknown }>
}

function makeVault(): Vault {
  const entries = new Map<string, { scope: string; value: unknown }>()
  const flights = new Map<string, ReturnType<typeof refreshCalendarOAuthToken>>()
  let sequence = 0
  const namespace = testDurableObjectNamespace(async (request) => {
    const url = new URL(request.url)
    const body = await request.json() as {
      scope?: string
      value?: unknown
      ciphertext?: string
      userId?: string
      connectionId?: string
      provider?: 'google' | 'outlook'
      clientId?: string
      clientSecret?: string
      refreshToken?: string
    }
    if (url.pathname === '/calendar-oauth/refresh') {
      const key = `${body.userId}:${body.connectionId}`
      let flight = flights.get(key)
      if (!flight) {
        flight = refreshCalendarOAuthToken({
          provider: body.provider!,
          clientId: body.clientId!,
          clientSecret: body.clientSecret!,
          refreshToken: body.refreshToken!,
          ...(body.scope ? { scope: body.scope } : {}),
        })
        flights.set(key, flight)
      }
      try {
        const result = await flight
        return result.ok
          ? Response.json({ tokens: result.tokens })
          : Response.json({ error: result.reason }, { status: result.reason === 'authorization_expired' ? 409 : 502 })
      } finally {
        if (flights.get(key) === flight) flights.delete(key)
      }
    }
    if (url.pathname === '/encrypt') {
      const ciphertext = `vault-${++sequence}`
      entries.set(ciphertext, { scope: body.scope ?? '', value: body.value })
      return Response.json({ ciphertext })
    }
    if (url.pathname === '/decrypt') {
      const entry = entries.get(body.ciphertext ?? '')
      if (!entry || entry.scope !== body.scope) return Response.json({}, { status: 422 })
      return Response.json({ value: entry.value })
    }
    return new Response('not found', { status: 404 })
  })
  return { namespace, entries }
}

let sqlite: DatabaseSync
let db: D1Database
let vault: Vault
let env: Env

const app = new Hono<AppBindings>()
app.onError((err, c) => errorResponse(c, err))
// The real application installs `loadSession` before this router; the callback depends on that, so
// the test installs the same half of it instead of letting the callback read an empty context.
app.use('/api/calendar/*', async (c, next) => {
  if (mocks.userId) c.set('userId', mocks.userId)
  await next()
})
app.route('/api/calendar', calendarSyncRoutes)

beforeEach(() => {
  vi.unstubAllGlobals()
  sqlite = new DatabaseSync(':memory:')
  for (const statement of CALENDAR_SCHEMA_STATEMENTS) sqlite.exec(statement)
  db = makeD1(sqlite)
  vault = makeVault()
  env = testBindings(db, {
    CREDENTIAL_VAULT: vault.namespace,
    GOOGLE_CLIENT_ID: 'google-client',
    GOOGLE_CLIENT_SECRET: 'google-secret',
    OUTLOOK_CLIENT_ID: 'outlook-client',
    OUTLOOK_CLIENT_SECRET: 'outlook-secret',
  })
  mocks.userId = USER
  mocks.projectSync.mockReset()
  mocks.projectSync.mockResolvedValue(undefined)
  hostGuard.resolvePublicHost.mockReset()
  hostGuard.resolvePublicHost.mockResolvedValue('ok')
})

async function request(path: string, init?: RequestInit, bindings: Env = env): Promise<Response> {
  return app.request(`/api/calendar${path}`, init, bindings)
}

function json(body: unknown, method = 'POST'): RequestInit {
  return { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
}

function multistatus(inner: string): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
  <D:response><D:propstat><D:prop>${inner}</D:prop></D:propstat></D:response>
</D:multistatus>`
}

function stubDiscovery(home = '/calendars/alice/', principal = '/principals/alice/'): Array<{ url: string; init?: RequestInit }> {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, init })
    if (calls.length === 1) {
      return new Response(multistatus(`<D:current-user-principal><D:href>${principal}</D:href></D:current-user-principal>`), {
        status: 207,
      })
    }
    return new Response(multistatus(
      `<C:calendar-home-set><D:href>${home}</D:href></C:calendar-home-set>`
      + '<D:current-user-privilege-set><D:privilege><D:write/></D:privilege><D:privilege><D:bind/></D:privilege></D:current-user-privilege-set>',
    ), { status: 207 })
  })
  return calls
}

async function seedBasic(connectionId = newId(), password = 'app-specific-password'): Promise<{ id: string; password: string }> {
  const ciphertext = await encryptCalendarCredential(env, connectionId, {
    kind: 'basic',
    username: 'alice',
    password,
  })
  await createCalendarConnection(db, USER, {
    id: connectionId,
    kind: 'caldav',
    label: 'Home server',
    baseUrl: 'https://dav.example.com/',
    calendarHomeUrl: 'https://dav.example.com/calendars/alice/',
    username: 'alice',
    scope: 'write',
    writable: true,
    credential: { kind: 'basic', ciphertext },
  })
  return { id: connectionId, password }
}

async function seedOAuth(options: {
  id?: string
  userId?: string
  expiresAt?: number
  accessToken?: string
  refreshToken?: string
} = {}): Promise<{ id: string; credential: CalendarOAuthCredential }> {
  const id = options.id ?? newId()
  const userId = options.userId ?? USER
  const credential = {
    kind: 'oauth' as const,
    accessToken: options.accessToken ?? 'access-old',
    refreshToken: options.refreshToken ?? 'refresh-old',
    expiresAt: options.expiresAt ?? Date.now() + 3_600_000,
    scope: GOOGLE_SCOPE,
    tokenType: 'Bearer',
  }
  const ciphertext = await encryptCalendarCredential(env, id, credential)
  await createCalendarConnection(db, userId, {
    id,
    kind: 'google',
    label: 'Google Calendar',
    baseUrl: 'https://www.googleapis.com/calendar/v3/',
    calendarHomeUrl: 'https://www.googleapis.com/calendar/v3/',
    username: null,
    scope: 'write',
    writable: true,
    credential: { kind: 'oauth', ciphertext },
  })
  return { id, credential }
}

describe('CalDAV presets and address validation', () => {
  it('derives the documented home for the presets that have one', () => {
    expect(resolvePreset('nextcloud', 'https://cloud.example.com', 'alice').calendarHomeUrl)
      .toBe('https://cloud.example.com/remote.php/dav/calendars/alice/')
    expect(resolvePreset('radicale', 'https://dav.example.com/base', 'alice').calendarHomeUrl)
      .toBe('https://dav.example.com/base/alice/')
    expect(resolvePreset('fastmail', 'https://caldav.fastmail.com', 'alice@example.com').calendarHomeUrl)
      .toBe('https://caldav.fastmail.com/dav/principals/user/alice%40example.com/')
    expect(resolvePreset('icloud', '', 'alice').calendarHomeUrl).toBeNull()
    expect(resolvePreset('custom', 'https://dav.example.com/', 'alice').calendarHomeUrl).toBeNull()
  })

  it.each([
    ['plain http', 'http://dav.example.com/'],
    ['credentials in the address', 'https://alice:secret@dav.example.com/'],
    ['a non-standard port', 'https://dav.example.com:8443/'],
    ['a loopback address', 'https://127.0.0.1/'],
    ['an IPv6 loopback address', 'https://[::1]/'],
    ['a cloud metadata address', 'https://169.254.169.254/latest/meta-data/'],
    ['a private network name', 'https://nas.local/'],
    ['a localhost with a root dot', 'https://localhost./'],
    ['a query string', 'https://dav.example.com/?token=x'],
    ['a fragment', 'https://dav.example.com/#x'],
    ['a non-URL', 'not a url'],
  ])('refuses %s', (_label, value) => {
    expect(() => validateConnectionUrl(value)).toThrow()
  })

  it('accepts an explicit 443 and a path', () => {
    const url = validateConnectionUrl('https://dav.example.com:443/remote.php/dav/')
    expect(url.port).toBe('')
    expect(url.pathname).toBe('/remote.php/dav/')
  })
})

describe('CalDAV discovery', () => {
  it('verifies a preset calendar home before storing the connection', async () => {
    const calls: string[] = []
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      calls.push(String(input))
      return new Response(multistatus('<D:resourcetype><D:collection/></D:resourcetype>'), { status: 207 })
    })
    const result = await discoverCalendarConnection({
      preset: 'nextcloud', serverUrl: 'https://cloud.example.com/', username: 'alice', password: 'secret-password', writable: false,
    })
    expect(result.calendarHomeUrl).toBe('https://cloud.example.com/remote.php/dav/calendars/alice/')
    expect(calls).toEqual([result.calendarHomeUrl])
  })

  it('refuses a discovery host that resolves to a private address before fetching', async () => {
    const calls: string[] = []
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      calls.push(String(input))
      return new Response('', { status: 207 })
    })
    hostGuard.resolvePublicHost.mockResolvedValueOnce('blocked')
    await expect(discoverCalendarConnection({
      preset: 'nextcloud', serverUrl: 'https://internal.example.com/', username: 'alice', password: 'secret-password', writable: false,
    })).rejects.toMatchObject({ status: 400 })
    expect(calls).toEqual([])
  })

  it('rejects a preset endpoint that does not answer with a DAV multistatus', async () => {
    vi.stubGlobal('fetch', async () => new Response('ok', { status: 200 }))
    await expect(discoverCalendarConnection({
      preset: 'nextcloud', serverUrl: 'https://cloud.example.com/', username: 'alice', password: 'secret-password', writable: false,
    })).rejects.toMatchObject({ status: 502 })
  })

  it('sends Basic auth, follows the principal to the home, and never returns the password', async () => {
    const calls = stubDiscovery()
    const result = await discoverCalendarHome(new URL('https://dav.example.com/'), 'alice', 'secret-password')
    expect(result.calendarHomeUrl).toBe('https://dav.example.com/calendars/alice/')
    expect(result.username).toBe('alice')
    expect(calls).toHaveLength(2)
    expect(calls[0]!.init?.method).toBe('PROPFIND')
    expect((calls[0]!.init?.headers as Record<string, string>).depth).toBe('1')
    expect((calls[0]!.init?.headers as Record<string, string>).authorization).toMatch(/^Basic /)
    expect(JSON.stringify(result)).not.toContain('secret-password')
  })

  it('refuses a home on a host the reader did not name', async () => {
    stubDiscovery('https://evil.example/calendars/alice/')
    await expect(discoverCalendarHome(new URL('https://dav.example.com/'), 'alice', 'secret-password'))
      .rejects.toMatchObject({ status: 502 })
  })

  it('allows an Apple shard when the server itself is Apple', async () => {
    const calls: string[] = []
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      calls.push(String(input))
      if (calls.length === 1) {
        return new Response(multistatus(
          '<D:current-user-principal><D:href>https://p01-caldav.icloud.com/123/principal/</D:href></D:current-user-principal>',
        ), { status: 207 })
      }
      return new Response(multistatus(
        '<C:calendar-home-set><D:href>https://p01-caldav.icloud.com/123/calendars/</D:href></C:calendar-home-set>',
      ), { status: 207 })
    })
    const result = await discoverCalendarHome(new URL('https://caldav.icloud.com/'), 'alice', 'secret-password')
    expect(result.calendarHomeUrl).toBe('https://p01-caldav.icloud.com/123/calendars/')
  })

  it('refuses redirects and oversized answers', async () => {
    vi.stubGlobal('fetch', async () => new Response('', { status: 302, headers: { location: 'https://evil.example/' } }))
    await expect(discoverCalendarHome(new URL('https://dav.example.com/'), 'alice', 'secret-password'))
      .rejects.toMatchObject({ status: 502 })

    vi.stubGlobal('fetch', async () => new Response('x'.repeat(64 * 1024 + 1), { status: 207 }))
    await expect(discoverCalendarHome(new URL('https://dav.example.com/'), 'alice', 'secret-password'))
      .rejects.toMatchObject({ status: 502 })
  })

  it('parses namespace URIs and XML entities rather than element spellings', () => {
    const xml = `<multistatus xmlns="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
      <response><propstat><prop>
        <c:calendar-home-set><href>/calendars/a&amp;b/</href></c:calendar-home-set>
        <current-user-principal><href>&#47;principals&#47;alice&#47;</href></current-user-principal>
      </prop></propstat></response>
    </multistatus>`
    expect(extractFirstHref(xml, 'calendar-home-set', 'urn:ietf:params:xml:ns:caldav'))
      .toBe('/calendars/a&b/')
    expect(extractFirstText(xml, 'current-user-principal')).toContain('/principals/alice/')
  })

  it('refuses malformed XML, DTDs and properties from an unrelated namespace', () => {
    expect(() => extractFirstText('<multistatus xmlns="DAV:"><response></multistatus>', 'response'))
      .toThrowError(expect.objectContaining({ status: 502 }))
    expect(() => extractFirstText(
      '<!DOCTYPE multistatus [<!ENTITY principal "/fake/">]><multistatus xmlns="DAV:"><current-user-principal>&principal;</current-user-principal></multistatus>',
      'current-user-principal',
    )).toThrowError(expect.objectContaining({ status: 502 }))
    const wrongNamespace = '<multistatus xmlns="DAV:" xmlns:x="urn:not-dav"><x:current-user-principal><x:href>/fake/</x:href></x:current-user-principal></multistatus>'
    expect(extractFirstText(wrongNamespace, 'current-user-principal')).toBeNull()
    expect(extractFirstHref(wrongNamespace, 'current-user-principal')).toBeNull()
  })

  it('parses privileges without knowing the server prefix', () => {
    const xml = multistatus(
      '<D:current-user-privilege-set><D:privilege><D:read/></D:privilege></D:current-user-privilege-set>',
    )
    expect(parseCalendarPrivileges(xml)).toEqual({ canCreate: false, canUpdate: false, canDelete: false })
    expect(parseCalendarPrivileges(multistatus('<D:prop/>'))).toBeNull()
  })
})

describe('calendar credentials', () => {
  it('seals a password under the connection id and refuses another connection', async () => {
    const id = newId()
    const ciphertext = await encryptCalendarCredential(env, id, {
      kind: 'basic',
      username: 'alice',
      password: 'synthetic-password',
    })
    expect(ciphertext).not.toContain('synthetic-password')
    expect(vault.entries.size).toBe(1)
    await expect(decryptCalendarCredential(env, id, ciphertext)).resolves.toEqual({
      kind: 'basic',
      username: 'alice',
      password: 'synthetic-password',
    })
    await expect(decryptCalendarCredential(env, newId(), ciphertext)).resolves.toBeNull()
  })

  it('answers 503 when the deployment has no vault, and never puts the secret in a DTO', async () => {
    const noVault = testBindings(db)
    await expect(encryptCalendarCredential(noVault, newId(), {
      kind: 'basic',
      username: 'alice',
      password: 'synthetic-password',
    })).rejects.toMatchObject({ status: 503, code: 'server_misconfigured' })

    const seeded = await seedBasic()
    const listed = await listCalendarConnections(db, USER)
    expect(JSON.stringify(listed)).not.toContain(seeded.password)
    expect(JSON.stringify(listed)).not.toContain('synthetic-password')
  })

  it('round-trips the PKCE verifier under the state hash', async () => {
    const hash = await sha256Hex('state-value')
    const ciphertext = await encryptCalendarOAuthVerifier(env, hash, 'v'.repeat(43))
    expect(ciphertext).not.toContain('v'.repeat(43))
    await expect(decryptCalendarOAuthVerifier(env, hash, ciphertext)).resolves.toBe('v'.repeat(43))
    await expect(decryptCalendarOAuthVerifier(env, await sha256Hex('other'), ciphertext)).resolves.toBeNull()
  })
})

describe('OAuth start and callback', () => {
  it('builds a PKCE authorization URL and stores only a hash plus a sealed verifier', async () => {
    const started = await startOAuth(env, USER, {
      provider: 'google',
      writable: true,
      redirectTo: '/calendar?view=week',
      origin: 'https://notes.example.com',
    })
    const url = new URL(started.url)
    expect(url.origin).toBe('https://accounts.google.com')
    expect(url.searchParams.get('response_type')).toBe('code')
    expect(url.searchParams.get('redirect_uri')).toBe('https://notes.example.com/api/calendar/oauth/callback')
    expect(url.searchParams.get('scope')).toBe(GOOGLE_SCOPE)
    expect(url.searchParams.get('access_type')).toBe('offline')
    expect(url.searchParams.get('prompt')).toBe('consent')
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    expect(url.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/)
    const state = url.searchParams.get('state')!
    expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/)
    const hash = await sha256Hex(state)
    const row = sqlite.prepare(
      'SELECT verifier_ciphertext, redirect_to FROM calendar_oauth_states WHERE user_id = ? AND state_hash = ?',
    ).get(USER, hash) as { verifier_ciphertext: string; redirect_to: string }
    expect(row.redirect_to).toBe('/calendar?view=week')
    expect(row.verifier_ciphertext).not.toContain(state)
    await expect(decryptCalendarOAuthVerifier(env, hash, row.verifier_ciphertext)).resolves.toMatch(/^[A-Za-z0-9_-]{43}$/)
  })

  it('requires https for the OAuth callback outside localhost', async () => {
    await expect(startOAuth(env, USER, {
      provider: 'google',
      writable: false,
      origin: 'http://notes.example.com',
    })).rejects.toMatchObject({ status: 400 })

    const local = await startOAuth(env, USER, {
      provider: 'google',
      writable: false,
      origin: 'http://localhost:5180',
    })
    expect(new URL(local.url).searchParams.get('redirect_uri'))
      .toBe('http://localhost:5180/api/calendar/oauth/callback')

    const misconfigured = testBindings(db, {
      CREDENTIAL_VAULT: vault.namespace,
      CALENDAR_OAUTH_REDIRECT_BASE: 'http://notes.example.com',
    })
    await expect(startOAuth(misconfigured, USER, {
      provider: 'google',
      writable: false,
      origin: 'https://notes.example.com',
    })).rejects.toMatchObject({ status: 503, code: 'server_misconfigured' })
  })

  it('uses the read scope when writable is false', async () => {
    const started = await startOAuth(env, USER, {
      provider: 'google',
      writable: false,
      origin: 'https://notes.example.com',
    })
    expect(new URL(started.url).searchParams.get('scope')).toBe(GOOGLE_READ_SCOPE)
  })

  it('refuses an external return address and a missing provider configuration', async () => {
    await expect(startOAuth(env, USER, {
      provider: 'google',
      writable: false,
      redirectTo: 'https://evil.example/calendar',
      origin: 'https://notes.example.com',
    })).rejects.toMatchObject({ status: 400 })
    expect(() => assertInternalRedirect('//evil.example')).toThrow()
    expect(() => assertInternalRedirect('/%2F%2Fevil.example')).toThrow()
    expect(() => assertInternalRedirect('/%5Cevil.example')).toThrow()
    expect(() => assertInternalRedirect('/%25252F%25252Fevil.example')).toThrow()
    expect(safeInternalPath('https://evil.example')).toBe('/calendar')
    expect(safeInternalPath('/%2F%2Fevil.example')).toBe('/calendar')

    const unconfigured = testBindings(db, { CREDENTIAL_VAULT: vault.namespace })
    await expect(startOAuth(unconfigured, USER, {
      provider: 'google',
      writable: false,
      origin: 'https://notes.example.com',
    })).rejects.toMatchObject({ status: 503, code: 'server_misconfigured' })
  })

  it('exchanges the code, consumes the state once, and stores tokens only in the vault', async () => {
    const started = await startOAuth(env, USER, {
      provider: 'google',
      writable: true,
      origin: 'https://notes.example.com',
    })
    const state = new URL(started.url).searchParams.get('state')!
    let verifier = ''
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe('https://oauth2.googleapis.com/token')
      const form = init?.body as URLSearchParams
      verifier = form.get('code_verifier') ?? ''
      expect(form.get('grant_type')).toBe('authorization_code')
      expect(form.get('code')).toBe('synthetic-code')
      return Response.json({
        access_token: 'access-token-value',
        refresh_token: 'refresh-token-value',
        expires_in: 3600,
        scope: GOOGLE_SCOPE,
        token_type: 'Bearer',
      })
    })
    const completed = await completeOAuth(env, USER, {
      code: 'synthetic-code',
      state,
      origin: 'https://notes.example.com',
    })
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(completed.redirectTo).toBe('/calendar')
    expect(completed.redirectTo).not.toContain('access-token-value')
    const connection = await getCalendarConnection(db, USER, completed.connectionId)
    expect(connection?.kind).toBe('google')
    expect(connection?.writable).toBe(true)
    const ciphertext = await loadCalendarCredential(db, USER, completed.connectionId, 'oauth')
    await expect(decryptCalendarCredential(env, completed.connectionId, ciphertext!)).resolves.toMatchObject({
      kind: 'oauth',
      accessToken: 'access-token-value',
      refreshToken: 'refresh-token-value',
    })
    const row = sqlite.prepare(
      'SELECT used_at FROM calendar_oauth_states WHERE user_id = ? AND state_hash = ?',
    ).get(USER, await sha256Hex(state)) as { used_at: number | null }
    expect(row.used_at).toBeTypeOf('number')

    await expect(completeOAuth(env, USER, {
      code: 'synthetic-code',
      state,
      origin: 'https://notes.example.com',
    })).rejects.toMatchObject({ status: 400 })

    const restarted = await startOAuth(env, USER, { provider: 'google', writable: false, origin: 'https://notes.example.com' })
    const reauthorized = await completeOAuth(env, USER, {
      code: 'synthetic-code',
      state: new URL(restarted.url).searchParams.get('state')!,
      origin: 'https://notes.example.com',
    })
    expect(reauthorized.connectionId).toBe(completed.connectionId)
    expect((await getCalendarConnection(db, USER, reauthorized.connectionId))?.writable).toBe(true)
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM calendar_connections WHERE user_id = ?').get(USER)).toEqual({ count: 1 })
  })

  it('persists the configured beta Graph base when Outlook OAuth completes', async () => {
    const betaEnv: Env = { ...env, OUTLOOK_GRAPH_API_BASE: 'https://graph.microsoft.com/beta/' }
    const started = await startOAuth(betaEnv, USER, {
      provider: 'outlook',
      writable: false,
      origin: 'https://notes.example.com',
    })
    vi.stubGlobal('fetch', async () => Response.json({
      access_token: 'outlook-access',
      refresh_token: 'outlook-refresh',
      expires_in: 3600,
      scope: 'https://graph.microsoft.com/Calendars.Read offline_access',
    }))
    const completed = await completeOAuth(betaEnv, USER, {
      code: 'synthetic-code',
      state: new URL(started.url).searchParams.get('state')!,
      origin: 'https://notes.example.com',
    })
    expect(await getCalendarConnection(db, USER, completed.connectionId)).toMatchObject({
      kind: 'outlook',
      baseUrl: 'https://graph.microsoft.com/beta/',
      calendarHomeUrl: 'https://graph.microsoft.com/beta/',
    })
  })

  it('refuses an invalid Outlook Graph base before starting OAuth', async () => {
    const invalidEnv: Env = { ...env, OUTLOOK_GRAPH_API_BASE: 'http://graph.microsoft.com/v1.0/' }
    const fetchMock = vi.fn(async () => Response.json({}))
    vi.stubGlobal('fetch', fetchMock)
    await expect(startOAuth(invalidEnv, USER, {
      provider: 'outlook',
      writable: false,
      origin: 'https://notes.example.com',
    })).rejects.toMatchObject({ status: 503, code: 'server_misconfigured' })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM calendar_oauth_states').get())
      .toEqual({ count: 0 })
  })

  it('does not accept a state minted for another account or an expired one', async () => {
    const started = await startOAuth(env, USER, {
      provider: 'google',
      writable: false,
      origin: 'https://notes.example.com',
    })
    const state = new URL(started.url).searchParams.get('state')!
    await expect(completeOAuth(env, OTHER, {
      code: 'synthetic-code',
      state,
      origin: 'https://notes.example.com',
    })).rejects.toMatchObject({ status: 400 })

    const hash = await sha256Hex(state)
    sqlite.prepare('UPDATE calendar_oauth_states SET expires_at = ? WHERE user_id = ? AND state_hash = ?')
      .run(Date.now() - 1, USER, hash)
    await expect(completeOAuth(env, USER, {
      code: 'synthetic-code',
      state,
      origin: 'https://notes.example.com',
    })).rejects.toMatchObject({ status: 400 })
  })
})

describe('access token refresh', () => {
  it('refreshes within the skew window and writes the new bundle back sealed', async () => {
    const seeded = await seedOAuth({ expiresAt: Date.now() + 10_000 })
    const connection = await getCalendarConnection(db, USER, seeded.id)
    expect(connection).not.toBeNull()
    vi.stubGlobal('fetch', async () => Response.json({
      access_token: 'access-new',
      expires_in: 3600,
      scope: GOOGLE_SCOPE,
      token_type: 'Bearer',
    }))
    const fresh = await ensureAccessToken(env, USER, connection!, seeded.credential)
    expect(fresh.accessToken).toBe('access-new')
    expect(fresh.refreshToken).toBe('refresh-old')
    const ciphertext = await loadCalendarCredential(db, USER, seeded.id, 'oauth')
    const stored = await decryptCalendarCredential(env, seeded.id, ciphertext!)
    expect(stored).toMatchObject({ accessToken: 'access-new', refreshToken: 'refresh-old' })
    expect((await getCalendarConnection(db, USER, seeded.id))?.status).toBe('connected')
  })

  it('marks the connection expired when the refresh is refused', async () => {
    const seeded = await seedOAuth({ expiresAt: Date.now() - 1 })
    const connection = await getCalendarConnection(db, USER, seeded.id)
    vi.stubGlobal('fetch', async () => Response.json({ error: 'invalid_grant' }, { status: 400 }))
    await expect(ensureAccessToken(env, USER, connection!, seeded.credential))
      .rejects.toMatchObject({ status: 502 })
    expect((await getCalendarConnection(db, USER, seeded.id))?.status).toBe('expired')
    expect((await getCalendarConnection(db, USER, seeded.id))?.lastErrorCode).toBe('authorization_expired')
  })

  it('keeps the connection alive when the provider is temporarily unavailable', async () => {
    const seeded = await seedOAuth({ expiresAt: Date.now() - 1 })
    const connection = await getCalendarConnection(db, USER, seeded.id)
    vi.stubGlobal('fetch', async () => new Response('busy', { status: 503 }))
    await expect(ensureAccessToken(env, USER, connection!, seeded.credential))
      .rejects.toMatchObject({ status: 502 })
    expect((await getCalendarConnection(db, USER, seeded.id))?.status).toBe('connected')

    vi.stubGlobal('fetch', async () => { throw new TypeError('network down') })
    await expect(ensureAccessToken(env, USER, connection!, seeded.credential))
      .rejects.toMatchObject({ status: 502 })
    expect((await getCalendarConnection(db, USER, seeded.id))?.status).toBe('connected')
  })

  it('shares one refresh across concurrent requests for the same connection', async () => {
    const seeded = await seedOAuth({ expiresAt: Date.now() - 1 })
    const connection = await getCalendarConnection(db, USER, seeded.id)
    let resolveFetch: ((response: Response) => void) | undefined
    const fetchMock = vi.fn(() => new Promise<Response>((resolve) => { resolveFetch = resolve }))
    vi.stubGlobal('fetch', fetchMock)

    const first = ensureAccessToken(env, USER, connection!, seeded.credential)
    const second = ensureAccessToken(env, USER, connection!, seeded.credential)
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    resolveFetch?.(Response.json({
      access_token: 'access-shared',
      expires_in: 3600,
      scope: GOOGLE_SCOPE,
      token_type: 'Bearer',
    }))
    await expect(Promise.all([first, second])).resolves.toMatchObject([
      { accessToken: 'access-shared' },
      { accessToken: 'access-shared' },
    ])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('background provider sync', () => {
  it('rejects an unknown stored provider before listing, mapping or touching the network', async () => {
    const connection = await seedBasic()
    await new CalendarStore(db, USER).createCalendar({ id: 'remote-cal', name: 'Remote', source: 'caldav' })
    sqlite.prepare('UPDATE calendar_connections SET kind = ? WHERE user_id = ? AND id = ?')
      .run('unknown-provider', USER, connection.id)
    sqlite.prepare(`INSERT INTO calendar_provider_calendars
      (user_id, connection_id, remote_calendar_id, local_calendar_id, created_at, updated_at)
      VALUES (?, ?, 'remote-cal', 'remote-cal', 1, 1)`).run(USER, connection.id)
    const fetchMock = vi.fn(async () => Response.json({}))
    vi.stubGlobal('fetch', fetchMock)

    await expect(listCalendarConnections(db, USER)).rejects.toMatchObject({ status: 500 })
    await expect(new CalendarStore(db, USER).meta()).rejects.toMatchObject({ status: 500 })
    const mapped = await request(`/connections/${connection.id}/calendars`, json({
      calendars: [{ remoteId: 'remote-cal', localId: 'remote-cal' }],
    }))
    expect(mapped.status).toBe(500)
    await expect(syncDueProviderConnections(env, Date.now())).rejects.toMatchObject({ status: 500 })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM calendar_provider_calendars').get())
      .toEqual({ count: 1 })
  })

  it('pulls events for a mapped Google calendar through the same proxy', async () => {
    const seeded = await seedOAuth()
    const eventStart = new Date(Date.now() + 24 * 60 * 60 * 1000)
    const eventEnd = new Date(eventStart.getTime() + 60 * 60 * 1000)
    await new CalendarStore(db, USER).createCalendar({
      id: 'google-cal-1',
      name: 'Google',
      color: '#123456',
      source: 'google',
    })
    sqlite.prepare(
      `INSERT INTO calendar_provider_calendars
        (user_id, connection_id, remote_calendar_id, local_calendar_id, last_sync_at, created_at, updated_at)
       VALUES (?, ?, 'google-cal-1', 'google-cal-1', NULL, 1, 1)`,
    ).run(USER, seeded.id)
    const calls: string[] = []
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      calls.push(String(input))
      return Response.json({
        items: [{
          id: 'google-event-1',
          status: 'confirmed',
          summary: 'Remote design review',
          start: { dateTime: eventStart.toISOString() },
          end: { dateTime: eventEnd.toISOString() },
        }],
      })
    })

    const result = await syncDueProviderConnections(env, Date.now())
    expect(result).toMatchObject({ connections: 1, calendars: 1, events: 1, deleted: 0, failed: 0 })
    expect(calls[0]).toContain('/calendar/v3/calendars/google-cal-1/events')
    const rows = sqlite.prepare(
      `SELECT title, calendar_source, external_scope, external_id FROM calendar_events WHERE user_id = ?`,
    ).all(USER) as Array<{ title: string; calendar_source: string; external_scope: string; external_id: string }>
    expect(rows).toEqual([{
      title: 'Remote design review',
      calendar_source: 'google',
      external_scope: 'google-cal-1',
      external_id: 'google-event-1',
    }])

    const store = new CalendarStore(db, USER)
    const remote = (await store.listEvents(eventStart.getTime() - 24 * 60 * 60 * 1000, eventEnd.getTime() + 24 * 60 * 60 * 1000))
      .events.find(event => event.externalId === 'google-event-1')!
    await store.setEventReminders(remote.id, [10], remote.rev)
    sqlite.prepare('INSERT INTO calendar_event_attendees (user_id, event_id, email, name, status, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(USER, remote.id, 'remote@example.com', 'Remote', 'needs-action', 1)
    sqlite.exec(`CREATE TABLE IF NOT EXISTS attachments (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, scope TEXT NOT NULL,
      filename TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL,
      object_key TEXT, storage TEXT NOT NULL, created_at INTEGER NOT NULL
    ); CREATE TABLE IF NOT EXISTS attachment_cleanup (
      object_key TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at INTEGER NOT NULL
    )`)
    sqlite.prepare(`INSERT INTO attachments
      (id, user_id, scope, filename, mime, size, sha256, object_key, storage, created_at)
      VALUES (?, ?, 'calendar', 'remote.txt', 'text/plain', 6, 'hash', ?, 'r2', ?)`)
      .run('remote-attachment', USER, 'calendar/user/remote-attachment.txt', 1)
    sqlite.prepare('INSERT INTO calendar_event_attachments (user_id, attachment_id, event_id, created_at) VALUES (?, ?, ?, ?)')
      .run(USER, 'remote-attachment', remote.id, 1)
    await store.createEvent({
      title: 'Local only',
      description: '',
      kind: 'event',
      task: null,
      conference: null,
      start: { value: eventStart.toISOString(), type: 'datetime' },
      end: { value: eventEnd.toISOString(), type: 'datetime' },
      startMs: eventStart.getTime(),
      endMs: eventEnd.getTime(),
      allDay: false,
      calendarIds: ['google-cal-1'],
      meta: {},
      icon: null,
      recurrenceRule: null,
      source: 'local',
      externalId: null,
    })
    vi.stubGlobal('fetch', async () => Response.json({ items: [] }))
    sqlite.exec(`CREATE TRIGGER fail_provider_delete
      BEFORE DELETE ON calendar_events
      WHEN OLD.external_id = 'google-event-1'
      BEGIN SELECT RAISE(ABORT, 'forced provider delete'); END`)
    sqlite.prepare(
      'UPDATE calendar_provider_calendars SET last_sync_at = ? WHERE user_id = ? AND connection_id = ?',
    ).run(Date.now() - 16 * 60_000, USER, seeded.id)
    expect(await syncDueProviderConnections(env, Date.now())).toMatchObject({ deleted: 0, failed: 1 })
    expect(await store.getEvent(remote.id)).not.toBeNull()
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM calendar_event_reminders WHERE user_id = ?').get(USER)).toEqual({ count: 1 })
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM calendar_event_attendees WHERE user_id = ?').get(USER)).toEqual({ count: 1 })
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM calendar_event_attachments WHERE user_id = ?').get(USER)).toEqual({ count: 1 })

    sqlite.exec('DROP TRIGGER fail_provider_delete')
    sqlite.prepare(
      'UPDATE calendar_provider_calendars SET last_sync_at = ? WHERE user_id = ? AND connection_id = ?',
    ).run(Date.now() - 16 * 60_000, USER, seeded.id)
    expect(await syncDueProviderConnections(env, Date.now())).toMatchObject({ deleted: 1, failed: 0 })
    const remaining = sqlite.prepare(
      'SELECT title FROM calendar_events WHERE user_id = ? ORDER BY title',
    ).all(USER) as Array<{ title: string }>
    expect(remaining).toEqual([{ title: 'Local only' }])
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM calendar_event_reminders WHERE user_id = ?').get(USER)).toEqual({ count: 0 })
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM calendar_event_attendees WHERE user_id = ?').get(USER)).toEqual({ count: 0 })
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM calendar_event_attachments WHERE user_id = ?').get(USER)).toEqual({ count: 0 })
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM attachment_cleanup WHERE user_id = ?').get(USER)).toEqual({ count: 1 })
  })

  it('backs off failed mappings and reports the connection as failed', async () => {
    const seeded = await seedOAuth()
    await new CalendarStore(db, USER).createCalendar({ id: 'google-fail', name: 'Google', source: 'google' })
    sqlite.prepare(`INSERT INTO calendar_provider_calendars
      (user_id, connection_id, remote_calendar_id, local_calendar_id, last_sync_at, created_at, updated_at)
      VALUES (?, ?, 'google-fail', 'google-fail', NULL, 1, 1)`).run(USER, seeded.id)
    vi.stubGlobal('fetch', async () => new Response('busy', { status: 503 }))
    const now = Date.now()
    expect(await syncDueProviderConnections(env, now)).toMatchObject({ connections: 1, failed: 1 })
    expect((await getCalendarConnection(db, USER, seeded.id))?.status).toBe('error')
    expect(sqlite.prepare('SELECT last_sync_at FROM calendar_provider_calendars WHERE connection_id = ?').get(seeded.id))
      .toEqual({ last_sync_at: now })
    expect(await syncDueProviderConnections(env, now)).toMatchObject({ connections: 0 })
  })
})

describe('provider calendar mapping', () => {
  it('maps a local calendar to one connection and removes rows when the report shrinks', async () => {
    const connection = await seedBasic()
    await new CalendarStore(db, USER).createCalendar({
      id: 'remote-cal-1',
      name: 'Remote',
      color: '#123456',
      source: 'caldav',
    })

    const mapped = await request(`/connections/${connection.id}/calendars`, json({
      calendars: [{ remoteId: 'remote-cal-1', localId: 'remote-cal-1' }],
    }))
    expect(mapped.status).toBe(200)
    expect(await mapped.json()).toEqual({ mapped: 1 })
    expect(sqlite.prepare(
      'SELECT COUNT(*) AS count FROM calendar_provider_calendars WHERE user_id = ?',
    ).get(USER)).toEqual({ count: 1 })

    const cleared = await request(`/connections/${connection.id}/calendars`, json({ calendars: [] }))
    expect(cleared.status).toBe(200)
    expect(sqlite.prepare(
      'SELECT COUNT(*) AS count FROM calendar_provider_calendars WHERE user_id = ?',
    ).get(USER)).toEqual({ count: 0 })
  })

  it('refuses a local calendar already claimed by another connection', async () => {
    const first = await seedBasic()
    await new CalendarStore(db, USER).createCalendar({
      id: 'shared-cal',
      name: 'Shared',
      color: '#123456',
      source: 'caldav',
    })
    await request(`/connections/${first.id}/calendars`, json({
      calendars: [{ remoteId: 'shared-cal', localId: 'shared-cal' }],
    }))
    const secondConnection = newId()
    await seedBasic(secondConnection)
    const conflict = await request(`/connections/${secondConnection}/calendars`, json({
      calendars: [{ remoteId: 'shared-cal', localId: 'shared-cal' }],
    }))
    expect(conflict.status).toBe(409)
  })
})

describe('calendar sync routes', () => {
  it('requires a session for the connection surface', async () => {
    mocks.userId = ''
    expect((await request('/connections')).status).toBe(401)
  })

  it('lists only the session account, without credentials', async () => {
    const seeded = await seedBasic()
    await seedOAuth({ userId: OTHER })
    const response = await request('/connections')
    expect(response.status).toBe(200)
    const body = await response.json() as { connections: Array<Record<string, unknown>> }
    expect(body.connections).toHaveLength(1)
    expect(body.connections[0]!.id).toBe(seeded.id)
    expect(JSON.stringify(body)).not.toContain(seeded.password)
    expect(JSON.stringify(body)).not.toContain('ciphertext')
  })

  it('creates a CalDAV connection through discovery and returns a sanitized DTO', async () => {
    stubDiscovery()
    const response = await request('/connections', json({
      kind: 'caldav',
      preset: 'custom',
      serverUrl: 'https://dav.example.com/',
      username: 'alice',
      password: 'synthetic-password',
      label: 'Desk calendar',
      writable: true,
    }))
    expect(response.status).toBe(200)
    const body = await response.json() as { connection: Record<string, unknown> }
    expect(body.connection).toMatchObject({
      kind: 'caldav',
      label: 'Desk calendar',
      calendarHomeUrl: 'https://dav.example.com/calendars/alice/',
      writable: true,
      status: 'connected',
    })
    expect(body.connection.username).toBeUndefined()
    expect(body.connection.baseUrl).toBe('https://dav.example.com/')
    expect(JSON.stringify(body)).not.toContain('synthetic-password')
    expect(JSON.stringify(body)).not.toContain('ciphertext')
  })

  it('starts OAuth and lands the callback on an internal path without tokens', async () => {
    const start = await request('/connections/oauth/start', json({ provider: 'google', writable: true }))
    expect(start.status).toBe(200)
    const { url } = await start.json() as { url: string }
    const state = new URL(url).searchParams.get('state')!
    vi.stubGlobal('fetch', async () => Response.json({
      access_token: 'access-token-value',
      refresh_token: 'refresh-token-value',
      expires_in: 3600,
      scope: GOOGLE_SCOPE,
    }))
    const callback = await request(`/oauth/callback?code=synthetic-code&state=${encodeURIComponent(state)}`)
    expect(callback.status).toBe(302)
    expect(callback.headers.get('location')).toBe('/calendar?calendarConnect=done')
    expect(callback.headers.get('location')).not.toContain('token')
  })

  it('redirects a callback with no session to a safe error page', async () => {
    mocks.userId = ''
    const response = await request('/oauth/callback?code=x&state=y')
    expect(response.status).toBe(302)
    expect(response.headers.get('location')).toBe('/calendar?calendarConnect=error&code=unauthenticated')
  })

  it('reports status, rejects an unknown state, and deletes credentials with the connection', async () => {
    const seeded = await seedBasic()
    const reported = await request(`/connections/${seeded.id}/status`, json({
      state: 'error',
      errorCode: 'upstream_unreachable',
      lastSyncedAt: Date.now(),
    }))
    expect(reported.status).toBe(204)
    expect((await getCalendarConnection(db, USER, seeded.id))?.status).toBe('error')
    expect((await getCalendarConnection(db, USER, seeded.id))?.lastErrorCode).toBe('upstream_unreachable')

    const refused = await request(`/connections/${seeded.id}/status`, json({ state: 'nonsense' }))
    expect(refused.status).toBe(400)

    sqlite.prepare(`INSERT INTO calendar_provider_calendars
      (user_id, connection_id, remote_calendar_id, local_calendar_id, created_at, updated_at)
      VALUES (?, ?, 'remote', 'local', 1, 1)`).run(USER, seeded.id)
    const deleted = await request(`/connections/${seeded.id}`, { method: 'DELETE' })
    expect(deleted.status).toBe(204)
    expect(await getCalendarConnection(db, USER, seeded.id)).toBeNull()
    expect(await loadCalendarCredential(db, USER, seeded.id, 'basic')).toBeNull()
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM calendar_provider_calendars WHERE connection_id = ?').get(seeded.id)).toEqual({ count: 0 })
  })

  it('answers 404 for another account connection and a malformed id', async () => {
    const seeded = await seedOAuth({ userId: OTHER })
    expect((await request(`/connections/${seeded.id}/status`, json({ state: 'connected' }))).status).toBe(404)
    expect((await request('/connections/not-an-id/status', json({ state: 'connected' }))).status).toBe(404)
  })
})
