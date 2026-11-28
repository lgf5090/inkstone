/** Owner-only YouTube API settings; the key is sealed and never returned. */
import { Hono } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { encryptYoutubeApiKey } from '../lib/crypto'
import { JSON_BODY_LIMITS, readJson } from '../lib/request'
import { requireOwner } from '../middleware/auth'
import { assertAttemptBudget, consumeAttemptBudget } from '../lib/throttle'
import { youtubeApiBase, youtubeDailyLimit } from './config'
import { youtubeImageBase } from './media'
import { YOUTUBE_SETTINGS_TEST_RATE_LIMIT } from './limits'
import { releaseYouTubeQuota, reserveYouTubeQuota, ytFetch } from './upstream'
import {
  inspectYouTubeApiKey,
  readStoredYouTubeSettings,
  resolveYouTubeLimits,
  saveStoredYouTubeSettings,
  type StoredYouTubeSettings,
} from './settings'
import type { YouTubeSettingsView } from '@shared/youtube/settings'

export const youtubeSettingsRoutes = new Hono<AppBindings>()

interface SettingsBody {
  apiKey?: unknown
  regionCode?: unknown
  dailyQuota?: unknown
}

function normalizeApiKey(value: unknown): string | null {
  if (value === null || value === '') return null
  if (typeof value !== 'string') throw ApiError.badRequest('apiKey must be a string or null')
  const trimmed = value.trim()
  if (trimmed.length < 8 || trimmed.length > 512 || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw ApiError.badRequest('apiKey must be 8 to 512 printable characters')
  }
  return trimmed
}

type MemberSettingsView = { canEdit: false; api: { configured: boolean } }
type OwnerSettingsView = YouTubeSettingsView & {
  api: YouTubeSettingsView['api'] & { error?: string | null }
}
type SettingsView = YouTubeSettingsView | OwnerSettingsView | MemberSettingsView

async function viewFor(
  env: AppBindings['Bindings'],
  stored: StoredYouTubeSettings | null,
  role: string,
): Promise<SettingsView> {
  const resolution = await inspectYouTubeApiKey(env, stored)
  if (role !== 'owner') return { canEdit: false, api: { configured: Boolean(resolution.apiKey) } }
  const vaultAvailable = Boolean(env.CREDENTIAL_VAULT)
  let region: string | null = stored?.region || (env.YOUTUBE_REGION_CODE ?? '').trim() || null
  if (region && !/^[A-Z]{2}$/.test(region)) region = null
  return {
    canEdit: true,
    api: {
      configured: Boolean(resolution.apiKey),
      source: resolution.source,
      hasStoredKey: Boolean(stored?.ciphertext),
      hasEnvKey: Boolean((env.YOUTUBE_API_KEY ?? '').trim()),
      region,
      dailyQuota: stored?.dailyQuota ?? youtubeDailyLimit(env),
      vaultAvailable,
      apiBase: youtubeApiBase(env),
      imageBase: youtubeImageBase(env),
      r2Available: Boolean(env.FILES),
      error: resolution.error,
    },
  }
}

async function currentView(env: AppBindings['Bindings'], db: D1Database, role: string): Promise<SettingsView> {
  return viewFor(env, await readStoredYouTubeSettings(db), role)
}

youtubeSettingsRoutes.get('/', async (c) => {
  return c.json(await currentView(c.env, c.env.DB, c.get('user').role))
})

youtubeSettingsRoutes.put('/', requireOwner, async (c) => {
  const body = await readJson<SettingsBody>(c, JSON_BODY_LIMITS.youtube)
  const stored = await readStoredYouTubeSettings(c.env.DB)
  let ciphertext = stored?.ciphertext ?? ''
  let region = stored?.region ?? ''
  let dailyQuota = stored?.dailyQuota ?? null

  if (Object.prototype.hasOwnProperty.call(body, 'apiKey')) {
    const apiKey = normalizeApiKey(body.apiKey)
    if (apiKey === null) {
      ciphertext = ''
    }
    else {
      if (!c.env.CREDENTIAL_VAULT) {
        throw new ApiError(503, 'server_misconfigured', 'CREDENTIAL_VAULT is not bound, so the API key cannot be stored safely')
      }
      ciphertext = await encryptYoutubeApiKey(c.env, apiKey)
    }
  }

  if (Object.prototype.hasOwnProperty.call(body, 'regionCode')) {
    if (body.regionCode === null || body.regionCode === '') {
      region = ''
    }
    else if (typeof body.regionCode === 'string' && /^[A-Za-z]{2}$/.test(body.regionCode.trim())) {
      region = body.regionCode.trim().toUpperCase()
    }
    else {
      throw ApiError.badRequest('regionCode must be two letters or null')
    }
  }

  if (Object.prototype.hasOwnProperty.call(body, 'dailyQuota')) {
    if (body.dailyQuota === null) {
      dailyQuota = null
    }
    else if (typeof body.dailyQuota === 'number' && Number.isSafeInteger(body.dailyQuota) && body.dailyQuota >= 1 && body.dailyQuota <= 1_000_000) {
      dailyQuota = body.dailyQuota
    }
    else {
      throw ApiError.badRequest('dailyQuota must be an integer between 1 and 1000000 or null')
    }
  }

  await saveStoredYouTubeSettings(c.env.DB, { ciphertext, region, dailyQuota })
  return c.json(await currentView(c.env, c.env.DB, c.get('user').role))
})

youtubeSettingsRoutes.post('/test', requireOwner, async (c) => {
  const body = await readJson<SettingsBody>(c, JSON_BODY_LIMITS.youtube)
  const keyOverride = Object.prototype.hasOwnProperty.call(body, 'apiKey')
    ? normalizeApiKey(body.apiKey) ?? undefined
    : undefined
  await assertAttemptBudget(() => consumeAttemptBudget(c.env.DB, [{
    key: `youtube-settings-test:${c.get('userId')}`,
    ...YOUTUBE_SETTINGS_TEST_RATE_LIMIT,
  }]), 'Too many YouTube connection tests')
  const { region } = await resolveYouTubeLimits(c.env, c.env.DB)
  const reservation = await reserveYouTubeQuota(c.env, c.env.DB, { search: 0, units: 1 })
  try {
    await ytFetch(c.env, c.env.DB, 'videos', {
      part: 'snippet',
      chart: 'mostPopular',
      maxResults: '1',
      regionCode: region ?? 'US',
    }, reservation, keyOverride)
  }
  finally {
    await releaseYouTubeQuota(c.env.DB, reservation)
  }
  return c.json({ ok: true })
})
