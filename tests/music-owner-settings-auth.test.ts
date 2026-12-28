import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings, testR2Bucket } from './doubles/bindings'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import type { AppBindings } from '../src/worker/env'
import { musicRoutes } from '../src/worker/routes/music'
import { DEFAULT_MUSIC_SETTINGS } from '../src/shared/music/model'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { useSession } from '../src/client/store/session'
import { useMusicSettings } from '../src/client/features/music/store/settings'
import { CustomResolverPanel } from '../src/client/features/music/components/CustomResolverPanel'
import { musicText } from '../src/client/features/music/components/labels'

vi.mock('../src/worker/lib/host-guard', () => ({ resolvePublicHost: vi.fn(async () => 'ok') }))
vi.mock('../src/worker/lib/crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/worker/lib/crypto')>()
  return {
    ...actual,
    encryptMusicMountToken: async (_env: unknown, _id: string, plain: string) => 'mt:' + plain,
    decryptMusicMountToken: async (_env: unknown, _id: string, token: string) => (token.startsWith('mt:') ? token.slice(3) : token),
  }
})

const USER = 'owner-settings-user'
const OWNER = 'music-owner'

describe('music owner-only settings auth and UI consistency', () => {
  let sqlite: DatabaseSync
  let db: ReturnType<typeof makeD1>
  let env: AppBindings['Bindings']
  let app: Hono<AppBindings>
  let role: 'owner' | 'member'
  let currentUser: string
  let rendered: RenderedElement | null = null

  const call = (method: string, path: string, body?: unknown) => app.fetch(
    new Request('http://localhost' + path, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }),
    env,
  )

  beforeEach(() => {
    installTestGlobals()
    sqlite = new DatabaseSync(':memory:')
    for (const sql of SCHEMA_STATEMENTS) sqlite.exec(sql)
    db = makeD1(sqlite)
    env = testBindings(db, { FILES: testR2Bucket() })
    role = 'member'
    currentUser = USER
    app = new Hono<AppBindings>()
    app.onError((err, c) => errorResponse(c, err))
    app.use('/api/music/*', async (c, next) => {
      c.set('userId', currentUser)
      c.set('user', { id: currentUser, username: currentUser, login: currentUser, name: currentUser, avatarUrl: '', role, createdAt: 0, settingsRaw: '{}' } as unknown as AppBindings['Variables']['user'])
      await next()
    })
    app.route('/api/music', musicRoutes)
  })

  afterEach(() => {
    if (rendered) { rendered.unmount(); rendered = null }
    vi.restoreAllMocks()
    sqlite.close()
  })

  it('returns 403 on resolver save, /settings/sources, /settings/sources/test for non-owner while general prefs still save', async () => {
    const profile = { id: 'x1', name: 'X', enabled: true, platforms: ['all'], urlTemplate: 'https://x.example.test/audio', method: 'GET', urlPath: 'url' }
    const forbiddenSettings = await call('PUT', '/api/music/settings', { ...DEFAULT_MUSIC_SETTINGS, customResolverUrl: 'https://evil.example.test', customResolverProfiles: [profile] })
    expect(forbiddenSettings.status).toBe(403)

    const forbiddenSourcePut = await call('PUT', '/api/music/settings/sources', { customResolverEnabled: true, customResolverUrl: 'https://evil.example.test', customResolverMethod: 'GET', customResolverParams: '', customResolverResponsePath: 'url', customResolverQualityMap: {}, profiles: [profile] })
    expect(forbiddenSourcePut.status).toBe(403)

    const forbiddenSourceTest = await call('POST', '/api/music/settings/sources/test', { url: 'https://evil.example.test' })
    expect(forbiddenSourceTest.status).toBe(403)

    const allowedPrefs = await call('PUT', '/api/music/settings', { ...DEFAULT_MUSIC_SETTINGS, cacheLyrics: false })
    expect(allowedPrefs.status).toBe(200)
    const afterGet = await call('GET', '/api/music/settings')
    expect(afterGet.status).toBe(200)
    const stored = ((await afterGet.json()) as { settings: Record<string, unknown> }).settings
    expect(stored.cacheLyrics).toBe(false)
    expect(stored.customResolverUrl).toBe(DEFAULT_MUSIC_SETTINGS.customResolverUrl)

    // Owner positive control can update /settings/sources.
    role = 'owner'
    currentUser = OWNER
    const ownerAllowed = await call('PUT', '/api/music/settings/sources', { customResolverEnabled: true, customResolverUrl: 'https://owner-resolver.example.test', customResolverMethod: 'GET', customResolverParams: '', customResolverResponsePath: 'url', customResolverQualityMap: {}, profiles: [profile] })
    expect(ownerAllowed.status).toBe(200)
  })

  it('enforces per-user mount isolation on AList mount endpoints (cannot read or patch another user mount)', async () => {
    // Owner creates a mount under their own namespace.
    role = 'owner'
    currentUser = OWNER
    const ownerCreate = await call('POST', '/api/music/drive/alist', { name: 'Owner AL', baseUrl: 'https://alist-owner.example.test', rootPath: '/', token: 'owner-alist-token' })
    expect(ownerCreate.status).toBe(201)
    const ownerMountId = ((await ownerCreate.json()) as { mount: { id: string } }).mount.id

    // Non-owner must not see the owner's mount in their list and cannot patch it cross-user.
    role = 'member'
    currentUser = USER
    const memberList = await call('GET', '/api/music/drive/alist')
    expect(memberList.status).toBe(200)
    expect(((await memberList.json()) as { mounts: unknown[] }).mounts).toEqual([])

    const crossPatch = await call('PATCH', '/api/music/drive/alist/' + encodeURIComponent(ownerMountId), { name: 'Hijacked' })
    expect([403, 404]).toContain(crossPatch.status)

    const crossListSub = await call('GET', '/api/music/drive/alist/' + encodeURIComponent(ownerMountId) + '/list?path=%2F')
    expect(crossListSub.status).toBeGreaterThanOrEqual(400)
    expect(crossListSub.status).toBeLessThan(500)
  })

  it('matches UI disabled state with server 403: non-owner CustomResolverPanel renders zero editable inputs', async () => {
    await initI18n()
    useMusicSettings.setState({ server: { ...DEFAULT_MUSIC_SETTINGS, customResolverUrl: 'https://owner.example.test/audio' } })
    useSession.setState({ user: { id: USER, role: 'member' } as unknown as NonNullable<ReturnType<typeof useSession.getState>['user']> })
    rendered = renderElement(createElement(CustomResolverPanel))
    expect(rendered.container.querySelector('input')).toBeNull()
    expect(rendered.container.textContent).toContain(musicText('music.custom.owner_only_note'))

    // The same member gets 403 from the server route for the exact action their UI disables.
    const res = await call('PUT', '/api/music/settings', { ...DEFAULT_MUSIC_SETTINGS, customResolverUrl: 'https://changed.example.test/audio' })
    expect(res.status).toBe(403)
  })
})
