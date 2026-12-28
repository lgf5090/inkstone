/**
 * Music preferences, plus the owner's custom resolver coordinates.
 *
 * Settings are one JSON document per account because they are only ever read as a whole. Every field
 * is rebuilt from `DEFAULT_MUSIC_SETTINGS` on the way in, so a stored document written by an older
 * build (or edited by hand) cannot leave the client with a missing property. `storageQuotaBytes` is
 * display-only and is always the server constant, never a client value.
 *
 * The resolver is configuration, not code: it stores a URL, HTTP method, parameters, a response path
 * and a quality map. Nothing here executes a script, and only the owner may change it because the
 * worker will later make outbound requests on those coordinates.
 */
import { Hono } from 'hono'
import { MUSIC_LIMITS } from '@shared/music/constants'
import type { CustomResolverProfile, MusicSettings, MusicTrack } from '@shared/music/model'
import { resolveCustomSource } from '../music/providers/custom/resolver'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { readJson } from '../lib/request'
import { requireOwner } from '../middleware/auth'
import { MusicStore } from '../music/store'
import { markMusicRouteDeprecated } from '../music/deprecation'
import { normalizeMusicSettings, recordOf } from '../music/settings'

const SETTINGS_BODY_LIMIT = MUSIC_LIMITS.settingsMaxBytes
const SOURCES_BODY_LIMIT = MUSIC_LIMITS.settingsMaxBytes

interface MusicSources {
  enabled: boolean
  url: string
  method: 'GET' | 'POST'
  params: Record<string, string>
  responsePath: string
  qualityMap: Record<string, string>
  profiles: CustomResolverProfile[]
}

function sourcesOf(settings: MusicSettings): MusicSources {
  return {
    enabled: settings.customResolverEnabled,
    url: settings.customResolverUrl,
    method: settings.customResolverMethod,
    params: settings.customResolverParams,
    responsePath: settings.customResolverResponsePath,
    qualityMap: settings.customResolverQualityMap,
    profiles: settings.customResolverProfiles ?? [],
  }
}

async function loadSettings(store: MusicStore): Promise<MusicSettings> {
  const settings = normalizeMusicSettings(await store.getSettings())
  // Display-only, and always the constant this deployment enforces rather than a client value.
  settings.storageQuotaBytes = MUSIC_LIMITS.quotaBytes
  return settings
}

/**
 * Merge the resolver patch onto the stored document, then run the whole thing through the normal
 * settings guard. Patching the subset instead of writing it as its own row keeps one source of truth
 * for the resolver coordinates: `settings` and `sources` can never disagree.
 */
function mergeSources(current: MusicSettings, patchValue: unknown): MusicSettings {
  const patch = recordOf(patchValue, 'Sources')
  return normalizeMusicSettings({
    ...current,
    customResolverEnabled: patch.enabled ?? current.customResolverEnabled,
    customResolverUrl: patch.url ?? current.customResolverUrl,
    customResolverMethod: patch.method ?? current.customResolverMethod,
    customResolverParams: patch.params ?? current.customResolverParams,
    customResolverResponsePath: patch.responsePath ?? current.customResolverResponsePath,
    customResolverQualityMap: patch.qualityMap ?? current.customResolverQualityMap,
    customResolverProfiles: patch.profiles ?? current.customResolverProfiles,
  })
}

export const musicSettingsRoutes = new Hono<AppBindings>()

musicSettingsRoutes.get('/', async (c) => {
  const store = new MusicStore(c.env.DB, c.get('userId'))
  return c.json({ settings: await loadSettings(store) })
})

musicSettingsRoutes.put('/', async (c) => {
  const body = await readJson<Record<string, unknown>>(c, SETTINGS_BODY_LIMIT)
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const current = await loadSettings(store)
  const settings = normalizeMusicSettings(body.settings ?? body)
  // The resolver makes the worker fetch an arbitrary endpoint. The dedicated /sources route is
  // owner-only; this general document must not become the side door around that guard.
  if (c.get('user')?.role !== 'owner') {
    const requestedResolver = JSON.stringify([
      settings.customResolverEnabled,
      settings.customResolverUrl,
      settings.customResolverMethod,
      settings.customResolverParams,
      settings.customResolverResponsePath,
      settings.customResolverQualityMap,
      settings.customResolverProfiles ?? [],
    ])
    const currentResolver = JSON.stringify([
      current.customResolverEnabled,
      current.customResolverUrl,
      current.customResolverMethod,
      current.customResolverParams,
      current.customResolverResponsePath,
      current.customResolverQualityMap,
      current.customResolverProfiles ?? [],
    ])
    if (requestedResolver !== currentResolver) {
      throw ApiError.forbidden('Only the owner can modify custom music resolver settings')
    }
    settings.customResolverEnabled = current.customResolverEnabled
    settings.customResolverUrl = current.customResolverUrl
    settings.customResolverMethod = current.customResolverMethod
    settings.customResolverParams = current.customResolverParams
    settings.customResolverResponsePath = current.customResolverResponsePath
    settings.customResolverQualityMap = current.customResolverQualityMap
    settings.customResolverProfiles = current.customResolverProfiles
  }
  const saved = await store.saveSettings(settings)
  return c.json({
    settings: { ...saved, storageQuotaBytes: MUSIC_LIMITS.quotaBytes },
  })
})

musicSettingsRoutes.post('/sources/test', requireOwner, async (c) => {
  const body = await readJson<Record<string, unknown>>(c, SOURCES_BODY_LIMIT)
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const current = await loadSettings(store)
  const profile = normalizeMusicSettings({
    ...current,
    customResolverProfiles: [body.profile],
  }).customResolverProfiles?.[0]
  if (!profile) throw ApiError.badRequest('A valid resolver profile is required')
  const track: MusicTrack = {
    id: 'netease:resolver-test',
    provider: 'netease',
    providerId: typeof body.id === 'string' && body.id.trim() ? body.id.trim().slice(0, 128) : 'resolver-test',
    kind: 'song',
    title: typeof body.title === 'string' && body.title.trim() ? body.title.trim().slice(0, 200) : 'resolver-test',
    artists: [{ id: 'test-artist', name: typeof body.artist === 'string' && body.artist.trim() ? body.artist.trim().slice(0, 200) : 'test-artist' }],
    album: '',
    durationMs: 180_000,
    format: 'mp3',
  } as unknown as MusicTrack
  const started = Date.now()
  try {
    const source = await resolveCustomSource({
      track,
      quality: typeof body.quality === 'string' ? body.quality : 'exhigh',
      config: {
        url: profile.urlTemplate,
        method: profile.method,
        params: (() => {
          try {
            const parsed = profile.paramsTemplate ? JSON.parse(profile.paramsTemplate) as Record<string, unknown> : {}
            return Object.fromEntries(Object.entries(parsed).filter(([, v]) => typeof v === 'string')) as Record<string, string>
          } catch {
            return {}
          }
        })(),
        responseUrlPath: profile.urlPath || 'data.url',
        qualityMapping: profile.qualityMap ?? {},
        ...(profile.formatPath ? { formatPath: profile.formatPath } : {}),
        ...(profile.bitratePath ? { bitratePath: profile.bitratePath } : {}),
        ...(profile.sizePath ? { sizePath: profile.sizePath } : {}),
        ...(profile.timeoutMs ? { timeoutMs: profile.timeoutMs } : {}),
      },
      ...(c.env.MUSIC_ALLOW_INSECURE_RESOLVER_ORIGIN ? { allowedInsecureOrigin: c.env.MUSIC_ALLOW_INSECURE_RESOLVER_ORIGIN } : {}),
    })
    return c.json({
      ok: true,
      host: new URL(source.url).host,
      format: source.format,
      elapsedMs: Date.now() - started,
    })
  } catch (error) {
    const code = typeof (error as { code?: unknown })?.code === 'string' ? (error as { code: string }).code : 'source_unavailable'
    const rawMessage = error instanceof Error ? error.message : String(error)
    const message = rawMessage.replace(/https?:\/\/[^\s?]+\?\S+/g, '$1').slice(0, 200)
    return c.json({ ok: false, code, message, elapsedMs: Date.now() - started })
  }
})

musicSettingsRoutes.get('/sources', requireOwner, async (c) => {
  const store = new MusicStore(c.env.DB, c.get('userId'))
  return c.json({ sources: sourcesOf(await loadSettings(store)) })
})

musicSettingsRoutes.put('/sources', requireOwner, async (c) => {
  const body = await readJson<Record<string, unknown>>(c, SOURCES_BODY_LIMIT)
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const current = await loadSettings(store)
  const settings = mergeSources(current, body.sources ?? body)
  return c.json({ sources: sourcesOf(await store.saveSettings(settings)) })
})

function sourceOverrideKey(value: string | undefined): string {
  const key = (value ?? '').trim()
  if (!key || key.length > 256) throw ApiError.badRequest('A valid track key is required')
  return key
}

musicSettingsRoutes.get('/source-overrides/:trackKey', async (c) => {
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const override = await store.getSourceOverride(sourceOverrideKey(c.req.param('trackKey')))
  return c.json({ override })
})

musicSettingsRoutes.put('/source-overrides/:trackKey', async (c) => {
  const body = await readJson<Record<string, unknown>>(c, 8 * 1024)
  if (body.source !== 'official' && body.source !== 'custom') {
    throw ApiError.badRequest('The source must be official or custom')
  }
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const override = await store.saveSourceOverride({
    trackKey: sourceOverrideKey(c.req.param('trackKey')),
    source: body.source,
    config: {},
  })
  return c.json({ override })
})

musicSettingsRoutes.delete('/source-overrides/:trackKey', async (c) => {
  markMusicRouteDeprecated(c, '/api/music/settings/source-overrides/{trackKey}')
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const removed = await store.deleteSourceOverride(sourceOverrideKey(c.req.param('trackKey')))
  return c.json({ removed })
})
