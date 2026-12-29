// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const dnsMock = vi.hoisted(() => ({
  resolvePublicHost: vi.fn(async (_host: string): Promise<string> => 'ok'),
}))

vi.mock('../src/worker/lib/host-guard', () => ({ resolvePublicHost: dnsMock.resolvePublicHost }))
vi.mock('../src/worker/lib/crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/worker/lib/crypto')>()
  return { ...actual, decryptMusicMountToken: async (_env: unknown, _id: string, token: string) => token }
})

import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { providerFetch } from '../src/worker/music/providers/http'
import { assertMusicOutboundTarget } from '../src/worker/music/outbound-guard'
import { resolveCustomSource } from '../src/worker/music/providers/custom/resolver'
import { assertAlistBaseUrlSafe, resolveAlistMount } from '../src/worker/music/cloud/alist'
import { fetchRelayableMusicSource } from '../src/worker/music/stream'
import { MusicStore } from '../src/worker/music/store'
import type { MusicTrack } from '../src/shared/music/model'
import { testBindings } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

const resolverTrack: MusicTrack = {
  id: 't-ssrf', provider: 'netease', providerId: '42', kind: 'song', title: 'Track',
  artists: [], album: '', albumId: '', coverUrl: '', coverKey: '', durationMs: 1000, format: 'mp3',
  bitrate: null, size: null, sha256: '', r2Key: null, source: 'netease', sourceQuality: '',
  createdAt: 0, updatedAt: 0,
}

describe('P1-34 music outbound SSRF and redirect guards', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  beforeEach(() => {
    dnsMock.resolvePublicHost.mockReset()
    dnsMock.resolvePublicHost.mockResolvedValue('ok')
  })

  it('resolvePublicHost itself rejects A records pointing to loopback/private/link-local IPs', async () => {
    const realResolve = await vi.importActual<typeof import('../src/worker/lib/host-guard')>('../src/worker/lib/host-guard')
    for (const ip of ['127.0.0.1', '10.1.2.3', '169.254.169.254']) {
      const verdict = await realResolve.resolvePublicHost(`rebind-${ip}.example.com`, async () => [ip])
      expect(verdict).toBe('blocked')
    }
  })

  it('rejects non-public DNS verdicts on providerFetch before any fetch call', async () => {
    for (const verdict of ['blocked', 'unresolved', 'failed']) {
      dnsMock.resolvePublicHost.mockResolvedValueOnce(verdict)
      const fetchSpy = vi.fn()
      vi.stubGlobal('fetch', fetchSpy)
      await expect(providerFetch('https://rebind.example.com/api')).rejects.toThrow()
      expect(fetchSpy).not.toHaveBeenCalled()
    }
    const fetchOk = vi.fn(async () => new Response('ok', { status: 200 }))
    vi.stubGlobal('fetch', fetchOk)
    const ok = await providerFetch('https://public.example.com/api')
    expect(ok.status).toBe(200)
    expect(fetchOk).toHaveBeenCalledTimes(1)
  })

  it('rejects userinfo URLs and non-allowlisted HTTP while honoring exact allowlisted HTTP origins', async () => {
    const fetchSpy = vi.fn(async () => new Response('ok'))
    vi.stubGlobal('fetch', fetchSpy)
    await expect(providerFetch('https://user:pass@public.example.com/a')).rejects.toThrow(/username|password|credentials/i)
    await expect(providerFetch('http://public.example.com/a')).rejects.toThrow(/HTTPS/)
    expect(fetchSpy).not.toHaveBeenCalled()

    const allowed = await providerFetch('http://nas.local:8080/api', { allowedOrigins: 'http://nas.local:8080, https://other.example.com/' })
    expect(allowed.status).toBe(200)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  })

  it('blocks redirects to private-resolving or HTTP targets without issuing the second fetch', async () => {
    const privateTarget = vi.fn(async () => new Response(null, { status: 302, headers: { Location: 'https://rebind-cdn.example.com/a' } }))
    dnsMock.resolvePublicHost.mockImplementation(async (host: string) => host === 'rebind-cdn.example.com' ? 'blocked' : 'ok')
    vi.stubGlobal('fetch', privateTarget)
    await expect(providerFetch('https://origin.example.com/start')).rejects.toThrow()
    expect(privateTarget).toHaveBeenCalledTimes(1)

    dnsMock.resolvePublicHost.mockResolvedValue('ok')
    const httpTarget = vi.fn(async () => new Response(null, { status: 302, headers: { Location: 'http://cdn.example.com/a' } }))
    vi.stubGlobal('fetch', httpTarget)
    await expect(providerFetch('https://origin.example.com/start')).rejects.toThrow()
    expect(httpTarget).toHaveBeenCalledTimes(1)
  })

  it('follows public HTTPS redirects, strips headers and Subsonic auth params cross-origin, and caps hops', async () => {
    const seen: Array<{ url: string; cookie: string | null; auth: string | null }> = []
    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      seen.push({ url: String(input), cookie: headers.get('Cookie'), auth: headers.get('Authorization') })
      if (seen.length === 1) {
        return new Response(null, {
          status: 302,
          headers: { Location: 'https://cdn.other.example.com/rest/stream?u=bob&t=md5&s=salt&v=1.16.1&sign=public-signature' },
        })
      }
      return new Response('ok', { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)
    const res = await providerFetch('https://origin.example.com/rest/stream?u=bob&t=md5&s=salt', {
      headers: { Cookie: 'MUSIC_U=secret', Authorization: 'Bearer secret' },
    })
    expect(res.status).toBe(200)
    expect(seen).toHaveLength(2)
    expect(seen[1]!.cookie).toBeNull()
    expect(seen[1]!.auth).toBeNull()
    const secondUrl = new URL(seen[1]!.url)
    expect(secondUrl.searchParams.get('u')).toBeNull()
    expect(secondUrl.searchParams.get('t')).toBeNull()
    expect(secondUrl.searchParams.get('s')).toBeNull()
    expect(secondUrl.searchParams.get('sign')).toBe('public-signature')

    const many = vi.fn(async () => new Response(null, { status: 302, headers: { Location: '/next' } }))
    vi.stubGlobal('fetch', many)
    await expect(providerFetch('https://origin.example.com/loop')).rejects.toThrow(/too many/i)
    expect(many).toHaveBeenCalledTimes(5)
  })

  it('applies the same guard to custom resolver, Alist baseUrl and relayable stream URLs', async () => {
    dnsMock.resolvePublicHost.mockResolvedValue('blocked')
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)

    await expect(resolveCustomSource({
      track: resolverTrack,
      quality: 'exhigh',
      config: {
        url: 'https://resolver-rebind.example.com/resolve',
        method: 'GET',
        params: {},
        responseUrlPath: 'data.url',
        qualityMapping: {},
      },
    })).rejects.toThrow()
    expect(fetchSpy).not.toHaveBeenCalled()

    await expect(assertAlistBaseUrlSafe('https://alist-rebind.example.com/')).rejects.toThrow()
    expect(fetchSpy).not.toHaveBeenCalled()

    await expect(fetchRelayableMusicSource('https://relay-rebind.example.com/audio.mp3')).rejects.toThrow()
    expect(fetchSpy).not.toHaveBeenCalled()

    dnsMock.resolvePublicHost.mockResolvedValue('ok')
    const publicFetch = vi.fn(async () => Response.json({ data: { url: 'https://cdn.example.com/a.mp3' } }))
    vi.stubGlobal('fetch', publicFetch)
    const resolved = await resolveCustomSource({
      track: resolverTrack,
      quality: 'exhigh',
      config: {
        url: 'https://resolver-public.example.com/resolve',
        method: 'GET',
        params: {},
        responseUrlPath: 'data.url',
        qualityMapping: {},
      },
    })
    expect(resolved.url).toBe('https://cdn.example.com/a.mp3')
    expect(publicFetch).toHaveBeenCalledTimes(1)
  })

  it('blocks resolveAlistMount against a DNS-rebinding mount host before any fetch', async () => {
    const sqlite = new DatabaseSync(':memory:')
    try {
      for (const sql of SCHEMA_STATEMENTS) sqlite.exec(sql)
      const db = makeD1(sqlite)
      const env = testBindings(db)
      const store = new MusicStore(db, 'a'.repeat(26))
      const mount = await store.createMount({
        kind: 'alist', name: 'Rebind NAS', baseUrl: 'https://nas-rebind.example.com', rootPath: '/',
        secret: 'plain-token', status: 'active',
      })
      dnsMock.resolvePublicHost.mockResolvedValue('blocked')
      const fetchSpy = vi.fn()
      vi.stubGlobal('fetch', fetchSpy)
      await expect(resolveAlistMount(env, store, mount.id)).rejects.toThrow()
      expect(fetchSpy).not.toHaveBeenCalled()
    } finally {
      sqlite.close()
    }
  })

  it('exposes outbound target validation as a callable guard', async () => {
    await expect(assertMusicOutboundTarget('https://public.example.com/a')).resolves.toBeInstanceOf(URL)
  })
})
