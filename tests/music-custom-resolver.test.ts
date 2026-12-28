// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/worker/lib/host-guard', () => ({ resolvePublicHost: vi.fn(async () => 'ok') }))

import { DEFAULT_MUSIC_SETTINGS, type CustomResolverProfile, type MusicTrack } from '../src/shared/music/model'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import type { AppBindings, Env } from '../src/worker/env'
import { errorResponse } from '../src/worker/lib/errors'
import { MusicStore } from '../src/worker/music/store'
import { resolveCustomSource } from '../src/worker/music/providers/custom/resolver'
import { createMusicSourceResolver } from '../src/worker/music/providers/source'
import { musicSettingsRoutes } from '../src/worker/routes/music-settings'
import { testBindings } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

const OWNER = 'c'.repeat(26)
let role: 'owner' | 'member' = 'owner'
let db: D1Database
let sqlite: DatabaseSync

const app = new Hono<AppBindings>()
app.onError((err, c) => errorResponse(c, err))
app.use('/api/music/settings/*', async (c, next) => {
  c.set('userId', OWNER)
  c.set('user', { id: OWNER, username: OWNER, login: OWNER, name: OWNER, avatarUrl: '', role, createdAt: 0, settingsRaw: '{}' })
  await next()
})
app.route('/api/music/settings', musicSettingsRoutes)

function track(provider = 'netease'): MusicTrack {
  return {
    id: `${provider}:123`, provider, providerId: '123', kind: 'song', title: 'Sunny Song',
    artists: [{ id: 'a', name: 'Jay' }], album: 'Album', albumId: 'al1', coverUrl: '', coverKey: '',
    durationMs: 200_000, format: 'mp3', bitrate: 128_000, size: 1_000, sha256: '', r2Key: '',
    source: '', sourceQuality: '', fee: 0, gainDb: 0, peak: 0, loudnessSource: '', description: '',
    createdAt: 0, updatedAt: 0,
  } as unknown as MusicTrack
}

beforeEach(() => {
  role = 'owner'
  sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  db = makeD1(sqlite)
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    data: { url: 'https://cdn.example.com/stream.mp3?token=secret123', fmt: 'flac', br: 960000, size: 12_345_678 },
  })))
})

afterEach(() => {
  sqlite.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('custom resolver profiles & security (FG-16 / SRC-11)', () => {
  it('expands provider/platform placeholders and prefers formatPath over URL suffix', async () => {
    const source = await resolveCustomSource({
      track: track('qq'),
      quality: 'lossless',
      config: {
        url: 'https://resolver.example.com/api/{provider}/{id}',
        method: 'GET',
        params: { platform: '{platform}', br: '{quality}' },
        responseUrlPath: 'data.url',
        qualityMapping: { lossless: 'flac' },
        formatPath: 'data.fmt',
        bitratePath: 'data.br',
        sizePath: 'data.size',
      },
    })
    expect(source.format).toBe('flac')
    expect(source.bitrate).toBe(960000)
    expect(source.size).toBe(12_345_678)
    const fetchMock = vi.mocked(fetch)
    const calledUrl = String(fetchMock.mock.calls[0]?.[0])
    expect(calledUrl).toContain('/api/qq/123')
    expect(calledUrl).toContain('platform=qq')
    expect(calledUrl).toContain('br=flac')
  })

  it('enforces HTTPS:443 by default and allows only exact allowlisted insecure origin with custom port', async () => {
    await expect(resolveCustomSource({
      track: track(), quality: 'exhigh',
      config: { url: 'http://192.168.1.10:8080/api', method: 'GET', params: {}, responseUrlPath: 'data.url', qualityMapping: {} },
    })).rejects.toMatchObject({ code: 'invalid_resolver' })

    await expect(resolveCustomSource({
      track: track(), quality: 'exhigh',
      config: { url: 'https://resolver.example.com:8443/api', method: 'GET', params: {}, responseUrlPath: 'data.url', qualityMapping: {} },
    })).rejects.toMatchObject({ code: 'invalid_resolver' })

    const allowed = await resolveCustomSource({
      track: track(), quality: 'exhigh',
      config: { url: 'http://192.168.1.10:8080/api', method: 'GET', params: {}, responseUrlPath: 'data.url', qualityMapping: {} },
      allowedInsecureOrigin: 'http://192.168.1.10:8080',
    })
    expect(allowed.url).toBe('https://cdn.example.com/stream.mp3?token=secret123')

    await expect(resolveCustomSource({
      track: track(), quality: 'exhigh',
      config: { url: 'http://192.168.1.10:9999/api', method: 'GET', params: {}, responseUrlPath: 'data.url', qualityMapping: {} },
      allowedInsecureOrigin: 'http://192.168.1.10:8080',
    })).rejects.toMatchObject({ code: 'invalid_resolver' })
  })

  it('falls back across enabled profiles filtered by platform and quality map', async () => {
    const fetchMock = vi.mocked(fetch)
    fetchMock
      .mockResolvedValueOnce(new Response('bad gateway', { status: 502 }))
      .mockResolvedValueOnce(Response.json({ play_url: 'https://cdn.example.com/second.flac', ext: 'flac' }))
    const settings = {
      ...DEFAULT_MUSIC_SETTINGS,
      customResolverEnabled: false,
      sourcePriority: ['custom', 'official'] as Array<'official' | 'custom'>,
      customResolverProfiles: [
        { id: 'p1', name: 'QQ only', enabled: true, platforms: ['qq'], urlTemplate: 'https://p1.example.com', method: 'GET', urlPath: 'play_url' },
        { id: 'p2', name: 'Broken', enabled: true, platforms: ['all'], urlTemplate: 'https://p2.example.com', method: 'GET', urlPath: 'data.url' },
        { id: 'p3', name: 'Fallback', enabled: true, platforms: ['netease'], urlTemplate: 'https://p3.example.com', method: 'GET', urlPath: 'play_url', formatPath: 'ext' },
      ] as CustomResolverProfile[],
    }
    const resolver = createMusicSourceResolver(track('netease'), settings)
    expect(resolver.customAllowed).toBe(true)
    expect(resolver.customFirst).toBe(true)
    const resolved = await resolver.resolveCustom('lossless')
    expect(resolved?.url).toBe('https://cdn.example.com/second.flac')
    expect(resolved?.format).toBe('flac')
    // p1 skipped (platform qq); p2 and p3 called
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('returns 403 for non-owner resolver edits (both save and test) and allows unchanged settings saves', async () => {
    await new MusicStore(db, OWNER).saveSettings(DEFAULT_MUSIC_SETTINGS)
    role = 'member'
    const forbiddenSave = await app.request('/api/music/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...DEFAULT_MUSIC_SETTINGS, customResolverProfiles: [{ id: 'x1', name: 'X', enabled: true, platforms: ['all'], urlTemplate: 'https://x.example.com', method: 'GET', urlPath: 'url' }] }),
    }, testBindings(db))
    expect(forbiddenSave.status).toBe(403)

    const normalSave = await app.request('/api/music/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...DEFAULT_MUSIC_SETTINGS, cacheLyrics: false }),
    }, testBindings(db))
    expect(normalSave.status).toBe(200)

    role = 'owner'
    const profile: CustomResolverProfile = {
      id: 'tp1', name: 'Test profile', enabled: true, platforms: ['all'],
      urlTemplate: 'https://resolver.example.com/api?id={id}', method: 'GET', urlPath: 'data.url', formatPath: 'data.fmt',
    }
    const ownerForbidden = await (async () => {
      role = 'member'
      const res = await app.request('/api/music/settings/sources/test', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ profile }),
      }, testBindings(db))
      role = 'owner'
      return res.status
    })()
    expect(ownerForbidden).toBe(403)

    const tested = await app.request('/api/music/settings/sources/test', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ profile }),
    }, testBindings(db))
    const testedBody = (await tested.json()) as { ok: boolean; host?: string; format?: string; message?: string }
    expect(tested.status).toBe(200)
    expect(testedBody.ok).toBe(true)
    expect(testedBody.host).toBe('cdn.example.com')
    expect(testedBody.format).toBe('flac')
    expect(JSON.stringify(testedBody)).not.toContain('secret123')
  })
})
