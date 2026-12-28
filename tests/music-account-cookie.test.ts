// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings, testR2Bucket } from './doubles/bindings'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import type { AppBindings } from '../src/worker/env'
import { musicRoutes } from '../src/worker/routes/music'

vi.mock('../src/worker/lib/host-guard', () => ({ resolvePublicHost: vi.fn(async () => 'ok') }))

const vault = vi.hoisted(() => ({ values: new Map<string, string>(), seq: 0 }))

vi.mock('../src/worker/lib/crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/worker/lib/crypto')>()
  return {
    ...actual,
    encryptMusicCookie: async (_env: unknown, userId: string, plain: string) => {
      const token = 'vault-cookie-' + (++vault.seq)
      vault.values.set(token, userId + '|' + plain)
      return token
    },
    decryptMusicCookie: async (_env: unknown, userId: string, token: string) => {
      const entry = vault.values.get(token)
      if (!entry || !entry.startsWith(userId + '|')) throw new Error('cookie vault token mismatch')
      return entry.slice(userId.length + 1)
    },
  }
})

describe('QQ and Bilibili saved Cookie propagation to provider HTTP requests', () => {
  let sqlite: DatabaseSync
  let db: ReturnType<typeof makeD1>
  let env: AppBindings['Bindings']
  let app: Hono<AppBindings>
  let fetchMock: ReturnType<typeof vi.fn>

  const call = (method: string, path: string, body?: unknown) => app.fetch(
    new Request('http://localhost' + path, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }),
    env,
  )

  beforeEach(() => {
    sqlite = new DatabaseSync(':memory:')
    for (const sql of SCHEMA_STATEMENTS) sqlite.exec(sql)
    db = makeD1(sqlite)
    env = testBindings(db, { FILES: testR2Bucket(), MUSIC_ENABLE_QQ: '1', MUSIC_ENABLE_BILIBILI: '1' })
    vault.values.clear()
    vault.seq = 0
    fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
      const cookie = headers.get('Cookie') ?? headers.get('cookie') ?? ''
      if (url.includes('c.y.qq.com/soso/')) {
        return new Response(JSON.stringify({ code: 0, data: { song: { totalnum: 1, list: [{ songmid: 'qq-cookie-1', songname: 'QQ Cookie Track', singername: 'Singer', albumname: 'Album', albummid: 'alb1', media_mid: 'media1', interval: 180, pay: { pay_play: 0 } }] } } }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (url.includes('api.bilibili.com/x/web-interface/search/')) {
        return new Response(JSON.stringify({ code: 0, data: { numResults: 1, result: [{ bvid: 'BV1CookieTest', aid: 1001, mid: 88, title: 'Bili Cookie Track', author: 'UP主', duration: '03:20' }] } }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      throw new Error('Unexpected upstream URL: ' + url + ' cookie=' + cookie)
    })
    vi.stubGlobal('fetch', fetchMock)

    app = new Hono<AppBindings>()
    app.onError((err, c) => errorResponse(c, err))
    app.use('/api/music/*', async (c, next) => {
      c.set('userId', 'cookie-user')
      c.set('user', { id: 'cookie-user', username: 'cookie-user', login: 'cookie-user', name: 'cookie-user', avatarUrl: '', role: 'owner', createdAt: 0, settingsRaw: '{}' } as unknown as AppBindings['Variables']['user'])
      await next()
    })
    app.route('/api/music', musicRoutes)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    sqlite.close()
  })

  it('PUT /accounts/qq/cookie encrypts into store and provider search sends the exact Cookie header upstream', async () => {
    const cookie = 'uin=123456789; qqmusic_key=qq-secret-token'
    const put = await call('PUT', '/api/music/accounts/qq/cookie', { cookie })
    expect(put.status).toBe(200)
    const account = (await put.json()) as { provider: string; status: string; accountId: string }
    expect(account.provider).toBe('qq')
    expect(account.status).toBe('connected')
    expect(JSON.stringify(account)).not.toContain('qq-secret-token')

    // Stored row holds ciphertext only; plaintext never touches the database.
    const rawRow = sqlite.prepare('SELECT cookie_ciphertext FROM music_account WHERE provider = ?1').get('qq') as { cookie_ciphertext: string }
    expect(rawRow.cookie_ciphertext).not.toContain('qq-secret-token')

    const res = await call('GET', '/api/music/search?type=song&q=cookie&source=qq')
    expect(res.status).toBe(200)
    const body = (await res.json()) as { items?: Array<{ title?: string }>; tracks?: Array<{ title?: string }> }
    expect(body.items?.[0]?.title ?? body.tracks?.[0]?.title).toBe('QQ Cookie Track')

    const qqCall = fetchMock.mock.calls.find(([input]) => String(input).includes('c.y.qq.com/soso/'))
    expect(qqCall).toBeTruthy()
    const sentHeaders = new Headers(qqCall![1]?.headers)
    expect(sentHeaders.get('Cookie')).toContain('qqmusic_key=qq-secret-token')
    expect(sentHeaders.get('Cookie')).toContain('uin=123456789')
  })

  it('PUT /accounts/bilibili/cookie stores Bilibili cookie and provider search sends Cookie with SESSDATA upstream', async () => {
    const cookie = 'DedeUserID=98765; SESSDATA=bili-sess-secret-xyz; bili_jct=csrf123'
    const put = await call('PUT', '/api/music/accounts/bilibili/cookie', { cookie })
    expect(put.status).toBe(200)
    const account = (await put.json()) as { provider: string; status: string; accountId: string }
    expect(account.provider).toBe('bilibili')
    expect(account.accountId).toBe('98765')
    expect(JSON.stringify(account)).not.toContain('bili-sess-secret-xyz')

    // Missing SESSDATA is rejected by providerCookieOf before saving.
    const badPut = await call('PUT', '/api/music/accounts/bilibili/cookie', { cookie: 'DedeUserID=98765' })
    expect(badPut.status).toBe(400)

    const res = await call('GET', '/api/music/search?type=song&q=cookie&source=bilibili')
    expect(res.status).toBe(200)
    const body = (await res.json()) as { items?: Array<{ title?: string }>; tracks?: Array<{ title?: string }> }
    expect(body.items?.[0]?.title ?? body.tracks?.[0]?.title).toBe('Bili Cookie Track')

    const biliCall = fetchMock.mock.calls.find(([input]) => String(input).includes('api.bilibili.com/x/web-interface/search/'))
    expect(biliCall).toBeTruthy()
    const sentHeaders = new Headers(biliCall![1]?.headers)
    expect(sentHeaders.get('Cookie')).toContain('SESSDATA=bili-sess-secret-xyz')
    expect(sentHeaders.get('Cookie')).toContain('DedeUserID=98765')
  })
})
