/**
 * The music app's preferences, split by who owns them.
 *
 * `local` is this device: volume, mute, playback mode and rate, the equalizer curve and how lyrics
 * look. It is written to localStorage on every change, because losing a volume setting after a
 * reload is a worse trade than an occasional write.
 *
 * `server` is the account's music settings row, read and written through `/api/music/settings` with
 * the same shapes the worker stores. Edits are optimistic and debounced; a failed PUT is rolled back
 * so the panel never shows a setting the account does not have.
 *
 * The endpoints are the planned ones from the port; this module does not implement routes.
 */
import { create } from 'zustand'
import type { MusicMessageKey } from '@shared/music/i18n-keys'
import {
  DEFAULT_MUSIC_SETTINGS,
  type CustomResolverProfile,
  MUSIC_PLAY_MODES,
  MUSIC_PROVIDERS,
  MUSIC_STAGE_STYLES,
  type MusicPlayMode,
  type MusicProviderId,
  type MusicSettings,
  type MusicStageStyle,
} from '@shared/music/model'
import { isDownloadableQuality } from '@shared/music/format'
import { MAX_LYRIC_OFFSETS } from '@shared/music/constants'
import { IS_DEMO_MODE } from '../../../lib/runtime'
import type { RequestOptions } from '../../../lib/api'
import {
  DEFAULT_EQ_GAINS,
  DEFAULT_EQ_SETTINGS,
  musicEqualizer,
  sanitizeEqSettings,
  type EqSettings,
} from '../player/eq'
import { musicAudioEngine } from '../player/engine'
import {
  defaultEffectsSettings,
  musicEffects,
  sanitizeEffectsSettings,
  type EffectsSettings,
} from '../player/effects'
import {
  defaultNoiseSettings,
  musicAmbientNoise,
  sanitizeNoiseSettings,
  type MusicNoiseSettings,
} from '../player/ambient-noise'
import { musicApi } from '../api'

const STORAGE_KEY = IS_DEMO_MODE ? 'inkstone.demo.music.settings' : 'inkstone.music.settings'
const SAVE_DELAY_MS = 600

/** The rate ladder the player and the settings panel share. */
export const MUSIC_RATE_RANGE = { min: 0.25, max: 4, step: 0.05 } as const
export const MUSIC_VOLUME_RANGE = { min: 0, max: 1 } as const
export const MUSIC_CROSSFADE_RANGE = { min: 2, max: 12, step: 1 } as const
export const MUSIC_OFFLINE_LIMITS = [512, 1024, 2048, 4096] as const
export const DEFAULT_MUSIC_OFFLINE_LIMIT_MB = 1024

export const LYRIC_FONT_SIZE_RANGE = { min: 14, max: 40 } as const
export const LYRIC_LINE_HEIGHT_RANGE = { min: 1.2, max: 2.6 } as const

export interface MusicLyricPreferences {
  fontSize: number
  lineHeight: number
  showTranslation: boolean
  showRomanization?: boolean
  scriptVariant?: 'original' | 'simplified' | 'traditional'
  wordByWord: boolean
  align: 'left' | 'center'
  blurBackground: boolean
}

export const DEFAULT_LYRIC_PREFERENCES: MusicLyricPreferences = {
  fontSize: 20,
  lineHeight: 1.7,
  showTranslation: true,
  showRomanization: false,
  scriptVariant: 'original',
  wordByWord: true,
  align: 'center',
  blurBackground: true,
}

export interface MusicLocalPreferences {
  volume: number
  muted: boolean
  mode: MusicPlayMode
  rate: number
  transitionMode: 'gapless' | 'crossfade' | 'off'
  crossfadeSeconds: number
  /** Experimental beat/bar-aligned transitions when both tracks have a reliable analysis. */
  experimentalBeatTransition: boolean
  /** Whether network transcode variants may be used while the browser reports a cellular connection. */
  transcodeOnCellular: boolean
  offlineLimitMb: number
  eq: EqSettings
  effects: EffectsSettings
  noise: MusicNoiseSettings
  lyrics: MusicLyricPreferences
  stageStyle: MusicStageStyle
  stageSparks: boolean
  hotComments: boolean
  normalize: boolean
  preferredLyricsPane: 'lyrics' | 'stage'
  /** Preferred audio output device id; empty means the browser default. */
  audioOutputId: string
}

export function defaultLocalPreferences(): MusicLocalPreferences {
  return {
    volume: 1,
    muted: false,
    mode: 'order',
    rate: 1,
    transitionMode: 'gapless',
    crossfadeSeconds: 6,
    experimentalBeatTransition: false,
    transcodeOnCellular: false,
    offlineLimitMb: DEFAULT_MUSIC_OFFLINE_LIMIT_MB,
    eq: { ...DEFAULT_EQ_SETTINGS, gains: [...DEFAULT_EQ_GAINS] },
    effects: defaultEffectsSettings(),
    noise: defaultNoiseSettings(),
    lyrics: { ...DEFAULT_LYRIC_PREFERENCES },
    stageStyle: 'classic',
    stageSparks: false,
    hotComments: false,
    normalize: false,
    preferredLyricsPane: 'lyrics',
    audioOutputId: '',
  }
}

export const DEFAULT_MUSIC_LOCAL_PREFERENCES: MusicLocalPreferences = defaultLocalPreferences()

export const MUSIC_SETTINGS_ERROR_KEYS = {
  load: 'music.settings.error.load',
  save: 'music.settings.error.save',
} as const

export interface MusicSettingsState {
  local: MusicLocalPreferences
  server: MusicSettings
  serverLoaded: boolean
  serverStatus: 'idle' | 'loading' | 'saving' | 'error'
  serverError: MusicMessageKey | null
  serverErrorDetail: string | null
  setLocal: (patch: Partial<MusicLocalPreferences>) => void
  setVolume: (volume: number) => void
  setMuted: (muted: boolean) => void
  setMode: (mode: MusicPlayMode) => void
  setRate: (rate: number) => void
  setEq: (patch: Partial<EqSettings>) => void
  setEffects: (patch: Partial<EffectsSettings>) => void
  setNoise: (patch: Partial<MusicNoiseSettings>) => void
  setLyrics: (patch: Partial<MusicLyricPreferences>) => void
  resetLocal: () => void
  loadServer: () => Promise<void>
  saveServer: (patch: Partial<MusicSettings>) => void
  flushServer: () => Promise<void>
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, value))
}

function isPlayMode(value: unknown): value is MusicPlayMode {
  return typeof value === 'string' && (MUSIC_PLAY_MODES as readonly string[]).includes(value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function cloneDefaults(): MusicLocalPreferences {
  const defaults = defaultLocalPreferences()
  return {
    ...defaults,
    eq: { ...defaults.eq, gains: [...defaults.eq.gains] },
    effects: sanitizeEffectsSettings(defaults.effects),
    noise: sanitizeNoiseSettings(defaults.noise),
    lyrics: { ...defaults.lyrics },
  }
}

function readLyrics(value: unknown): MusicLyricPreferences {
  if (!isRecord(value)) return { ...DEFAULT_LYRIC_PREFERENCES }
  return {
    fontSize: clamp(
      typeof value.fontSize === 'number' ? value.fontSize : DEFAULT_LYRIC_PREFERENCES.fontSize,
      LYRIC_FONT_SIZE_RANGE.min,
      LYRIC_FONT_SIZE_RANGE.max,
    ),
    lineHeight: clamp(
      typeof value.lineHeight === 'number' ? value.lineHeight : DEFAULT_LYRIC_PREFERENCES.lineHeight,
      LYRIC_LINE_HEIGHT_RANGE.min,
      LYRIC_LINE_HEIGHT_RANGE.max,
    ),
    showTranslation: typeof value.showTranslation === 'boolean' ? value.showTranslation : DEFAULT_LYRIC_PREFERENCES.showTranslation,
    showRomanization: typeof value.showRomanization === 'boolean' ? value.showRomanization : DEFAULT_LYRIC_PREFERENCES.showRomanization,
    scriptVariant: value.scriptVariant === 'simplified' || value.scriptVariant === 'traditional' || value.scriptVariant === 'original'
      ? value.scriptVariant
      : DEFAULT_LYRIC_PREFERENCES.scriptVariant,
    wordByWord: typeof value.wordByWord === 'boolean' ? value.wordByWord : DEFAULT_LYRIC_PREFERENCES.wordByWord,
    align: value.align === 'left' ? 'left' : 'center',
    blurBackground: typeof value.blurBackground === 'boolean' ? value.blurBackground : DEFAULT_LYRIC_PREFERENCES.blurBackground,
  }
}

function readLocal(value: unknown): MusicLocalPreferences {
  const defaults = cloneDefaults()
  if (!isRecord(value)) return defaults
  return {
    volume: clamp(
      typeof value.volume === 'number' ? value.volume : defaults.volume,
      MUSIC_VOLUME_RANGE.min,
      MUSIC_VOLUME_RANGE.max,
    ),
    muted: typeof value.muted === 'boolean' ? value.muted : defaults.muted,
    mode: isPlayMode(value.mode) ? value.mode : defaults.mode,
    rate: clamp(
      typeof value.rate === 'number' ? value.rate : defaults.rate,
      MUSIC_RATE_RANGE.min,
      MUSIC_RATE_RANGE.max,
    ),
    transitionMode: oneOf(value.transitionMode, ['gapless', 'crossfade', 'off'] as const, defaults.transitionMode),
    crossfadeSeconds: Math.trunc(clamp(
      typeof value.crossfadeSeconds === 'number' ? value.crossfadeSeconds : defaults.crossfadeSeconds,
      MUSIC_CROSSFADE_RANGE.min,
      MUSIC_CROSSFADE_RANGE.max,
    )),
    experimentalBeatTransition: booleanOr(value.experimentalBeatTransition, defaults.experimentalBeatTransition),
    transcodeOnCellular: booleanOr(value.transcodeOnCellular, defaults.transcodeOnCellular),
    offlineLimitMb: MUSIC_OFFLINE_LIMITS.find((limit) => limit === value.offlineLimitMb) ?? defaults.offlineLimitMb,
    eq: sanitizeEqSettings(value.eq),
    effects: sanitizeEffectsSettings(value.effects),
    noise: sanitizeNoiseSettings(value.noise),
    lyrics: readLyrics(value.lyrics),
    stageStyle: oneOf(value.stageStyle, MUSIC_STAGE_STYLES, defaults.stageStyle),
    stageSparks: booleanOr(value.stageSparks, defaults.stageSparks),
    hotComments: booleanOr(value.hotComments, defaults.hotComments),
    normalize: booleanOr(value.normalize, defaults.normalize),
    preferredLyricsPane: value.preferredLyricsPane === 'stage' ? 'stage' : 'lyrics',
    audioOutputId: typeof value.audioOutputId === 'string' ? value.audioOutputId : '',
  }
}

function loadLocal(): MusicLocalPreferences {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    return raw ? readLocal(JSON.parse(raw)) : cloneDefaults()
  } catch {
    // A corrupt record or a browser that forbids storage: the defaults are a usable player.
    return cloneDefaults()
  }
}

function writeLocal(local: MusicLocalPreferences): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(local))
  } catch {
    // Private mode and a full quota both land here. The setting still applies for this session;
    // only the next launch forgets it.
  }
}

function applyEq(eq: EqSettings): void {
  musicEqualizer.setEnabled(eq.enabled)
  musicEqualizer.setLeveling(eq.leveling)
  musicEqualizer.setGains(eq.gains)
}

function applyEffects(effects: EffectsSettings): void {
  musicEffects.setSettings(effects)
  musicEqualizer.refreshEffects()
}

function applyNoise(noise: MusicNoiseSettings): void {
  musicAmbientNoise.setSettings(noise)
}

function mergeLocal(current: MusicLocalPreferences, patch: Partial<MusicLocalPreferences>): MusicLocalPreferences {
  const next: MusicLocalPreferences = {
    ...current,
    ...patch,
    eq: patch.eq ? sanitizeEqSettings({ ...current.eq, ...patch.eq }) : current.eq,
    noise: patch.noise ? sanitizeNoiseSettings({ ...current.noise, ...patch.noise }) : current.noise,
    lyrics: patch.lyrics ? readLyrics({ ...current.lyrics, ...patch.lyrics }) : current.lyrics,
  }
  next.volume = clamp(next.volume, MUSIC_VOLUME_RANGE.min, MUSIC_VOLUME_RANGE.max)
  next.rate = clamp(next.rate, MUSIC_RATE_RANGE.min, MUSIC_RATE_RANGE.max)
  next.transitionMode = oneOf(next.transitionMode, ['gapless', 'crossfade', 'off'] as const, current.transitionMode)
  next.crossfadeSeconds = Math.trunc(clamp(next.crossfadeSeconds, MUSIC_CROSSFADE_RANGE.min, MUSIC_CROSSFADE_RANGE.max))
  next.offlineLimitMb = MUSIC_OFFLINE_LIMITS.find((limit) => limit === next.offlineLimitMb) ?? current.offlineLimitMb
  if (!isPlayMode(next.mode)) next.mode = current.mode
  next.stageStyle = oneOf(next.stageStyle, MUSIC_STAGE_STYLES, current.stageStyle)
  next.preferredLyricsPane = next.preferredLyricsPane === 'stage' ? 'stage' : 'lyrics'
  return next
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? value as T : fallback
}

function booleanOr(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function textOr(value: unknown, fallback: string, max = 2048): string {
  return typeof value === 'string' ? value.slice(0, max) : fallback
}

function stringMap(value: unknown, maxEntries: number): Record<string, string> {
  if (!isRecord(value)) return {}
  const out: Record<string, string> = {}
  for (const [key, entry] of Object.entries(value).slice(0, maxEntries)) {
    if (typeof entry === 'string') out[key.slice(0, 120)] = entry.slice(0, 2048)
  }
  return out
}

/**
 * Merge an account row over the defaults, keeping only values the shape allows.
 *
 * The Worker is the only writer of this row, but a backup restored from another version can hold
 * settings this build does not know. Valid values survive; everything else falls back.
 */
/** Keep the last MAX_LYRIC_OFFSETS keys (most recently written), never truncating away the tail. */
function lyricOffsetsOr(raw: unknown): Record<string, number> {
  if (!isRecord(raw)) return {}
  const valid: Array<[string, number]> = []
  for (const [key, value] of Object.entries(raw)) {
    if (!key || key.length > 200 || typeof value !== 'number' || !Number.isFinite(value)) continue
    valid.push([key, Math.min(10_000, Math.max(-10_000, Math.round(value)))])
  }
  return Object.fromEntries(valid.slice(-MAX_LYRIC_OFFSETS))
}

function customProfilesOr(raw: unknown): CustomResolverProfile[] {
  if (!Array.isArray(raw)) return []
  const out: CustomResolverProfile[] = []
  const seen = new Set<string>()
  for (const entry of raw) {
    if (out.length >= 20 || !isRecord(entry)) continue
    if (typeof entry.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(entry.id) || seen.has(entry.id)) continue
    if (typeof entry.name !== 'string' || !entry.name.trim() || typeof entry.urlTemplate !== 'string' || !entry.urlTemplate.trim()) continue
    seen.add(entry.id)
    const platforms = Array.isArray(entry.platforms)
      ? entry.platforms.filter((p): p is string => typeof p === 'string' && p.length > 0).slice(0, 20)
      : []
    out.push({
      id: entry.id,
      name: entry.name.trim().slice(0, 80),
      enabled: booleanOr(entry.enabled, true),
      platforms: platforms.length > 0 ? platforms : ['all'],
      urlTemplate: entry.urlTemplate.trim().slice(0, 2000),
      method: entry.method === 'POST' ? 'POST' : 'GET',
      ...(typeof entry.paramsTemplate === 'string' ? { paramsTemplate: entry.paramsTemplate.slice(0, 4000) } : {}),
      urlPath: typeof entry.urlPath === 'string' && entry.urlPath.trim() ? entry.urlPath.trim().slice(0, 120) : 'data.url',
      ...(typeof entry.formatPath === 'string' && entry.formatPath ? { formatPath: entry.formatPath.slice(0, 120) } : {}),
      ...(typeof entry.bitratePath === 'string' && entry.bitratePath ? { bitratePath: entry.bitratePath.slice(0, 120) } : {}),
      ...(typeof entry.sizePath === 'string' && entry.sizePath ? { sizePath: entry.sizePath.slice(0, 120) } : {}),
      ...(isRecord(entry.qualityMap) ? { qualityMap: stringMap(entry.qualityMap, 100) } : {}),
      timeoutMs: Math.min(15_000, Math.max(3_000, Math.round(
        typeof entry.timeoutMs === 'number' && Number.isFinite(entry.timeoutMs) ? entry.timeoutMs : 10_000,
      ))),
    })
  }
  return out
}

export function normalizeMusicSettings(value: unknown): MusicSettings {
  const input = isRecord(value) ? value : {}
  const defaults = DEFAULT_MUSIC_SETTINGS
  const quality = isDownloadableQuality(input.quality as string) ? input.quality as MusicSettings['quality'] : defaults.quality
  const sourcePriority = Array.isArray(input.sourcePriority)
    ? input.sourcePriority.filter((entry): entry is 'official' | 'custom' => entry === 'official' || entry === 'custom')
    : []
  const sourceQualities = (raw: unknown): Partial<Record<MusicProviderId, MusicSettings['quality']>> => {
    if (!isRecord(raw)) return {}
    const out: Partial<Record<MusicProviderId, MusicSettings['quality']>> = {}
    for (const [key, entry] of Object.entries(raw)) {
      if ((MUSIC_PROVIDERS as readonly string[]).includes(key) && typeof entry === 'string' && isDownloadableQuality(entry)) {
        out[key as MusicProviderId] = entry as MusicSettings['quality']
      }
    }
    return out
  }
  return {
    quality,
    transcodeQuality: oneOf(input.transcodeQuality, ['off', 'compact', 'standard', 'high'] as const, defaults.transcodeQuality),
    downloadQuality: isDownloadableQuality(input.downloadQuality as string)
      ? input.downloadQuality as MusicSettings['downloadQuality']
      : defaults.downloadQuality,
    sourceQuality: sourceQualities(input.sourceQuality),
    downloadQualityBySource: sourceQualities(input.downloadQualityBySource),
    downloadFormat: oneOf(input.downloadFormat, ['auto', 'mp3', 'flac', 'm4a'] as const, defaults.downloadFormat),
    downloadConcurrency: Math.trunc(clamp(
      typeof input.downloadConcurrency === 'number' ? input.downloadConcurrency : defaults.downloadConcurrency,
      1,
      5,
    )),
    downloadNameFormat: textOr(input.downloadNameFormat, defaults.downloadNameFormat, 200),
    autoPlay: booleanOr(input.autoPlay, defaults.autoPlay),
    singleTrackMode: oneOf(input.singleTrackMode, ['replace', 'append'] as const, defaults.singleTrackMode),
    pureMode: booleanOr(input.pureMode, defaults.pureMode),
    sourcePriority: sourcePriority.length > 0 ? [...new Set(sourcePriority)] : [...defaults.sourcePriority],
    cacheLyrics: booleanOr(input.cacheLyrics, defaults.cacheLyrics),
    customResolverEnabled: booleanOr(input.customResolverEnabled, defaults.customResolverEnabled),
    customResolverUrl: textOr(input.customResolverUrl, defaults.customResolverUrl),
    customResolverMethod: oneOf(input.customResolverMethod, ['GET', 'POST'] as const, defaults.customResolverMethod),
    customResolverResponsePath: textOr(input.customResolverResponsePath, defaults.customResolverResponsePath, 512),
    customResolverParams: stringMap(input.customResolverParams, 50),
    customResolverQualityMap: stringMap(input.customResolverQualityMap, 100),
    cloudWebdavTargetId: textOr(input.cloudWebdavTargetId, defaults.cloudWebdavTargetId, 64),
    cloudWebdavDir: textOr(input.cloudWebdavDir, defaults.cloudWebdavDir, 512),
    customResolverProfiles: customProfilesOr(input.customResolverProfiles ?? defaults.customResolverProfiles),
    lyricOffsets: lyricOffsetsOr(input.lyricOffsets ?? defaults.lyricOffsets),
    downloadIncludeLyrics: booleanOr(input.downloadIncludeLyrics, defaults.downloadIncludeLyrics ?? false),
    downloadIncludeCover: booleanOr(input.downloadIncludeCover, defaults.downloadIncludeCover ?? false),
    downloadZipBundle: booleanOr(input.downloadZipBundle, defaults.downloadZipBundle ?? false),
    storageQuotaBytes: Math.max(0, Math.trunc(
      typeof input.storageQuotaBytes === 'number' && Number.isFinite(input.storageQuotaBytes)
        ? input.storageQuotaBytes
        : defaults.storageQuotaBytes,
    )),
  }
}

function defaultServerSettings(): MusicSettings {
  return {
    ...DEFAULT_MUSIC_SETTINGS,
    sourcePriority: [...DEFAULT_MUSIC_SETTINGS.sourcePriority],
    customResolverParams: {},
    customResolverQualityMap: {},
  }
}

function settingsRequest(options: RequestOptions = {}): ReturnType<typeof musicApi.settings> {
  return musicApi.settings(options)
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export const useMusicSettings = create<MusicSettingsState>((set, get) => {
  let saveTimer: ReturnType<typeof setTimeout> | null = null
  let loadRevision = 0
  let inFlight: Promise<void> | null = null
  let confirmed = defaultServerSettings()
  let saveFailure: { key: MusicMessageKey; detail: string } | null = null
  const pending: Array<Partial<MusicSettings>> = []

  const applyPending = (): MusicSettings => normalizeMusicSettings(
    pending.reduce((settings, patch) => ({ ...settings, ...patch }), confirmed),
  )

  const commit = (): Promise<void> => {
    if (inFlight) return inFlight.then(() => commit())
    if (!get().serverLoaded || pending.length === 0) return Promise.resolve()
    const patches = pending.slice()
    const settings = get().server
    set({ serverStatus: 'saving' })
    const request = (async () => {
      try {
        const answer = await settingsRequest({ method: 'PUT', body: { settings } })
        confirmed = normalizeMusicSettings(answer.settings ?? settings)
        pending.splice(0, patches.length)
        set({
          server: applyPending(),
          serverStatus: pending.length > 0 ? 'saving' : 'idle',
          serverError: saveFailure?.key ?? null,
          serverErrorDetail: saveFailure?.detail ?? null,
        })
      } catch (error) {
        pending.splice(0, patches.length)
        const hasPending = pending.length > 0
        saveFailure = { key: MUSIC_SETTINGS_ERROR_KEYS.save, detail: describe(error) }
        set({
          server: applyPending(),
          serverStatus: hasPending ? 'saving' : 'error',
          serverError: saveFailure.key,
          serverErrorDetail: saveFailure.detail,
        })
      } finally {
        inFlight = null
      }
    })()
    inFlight = request
    return request.then(() => pending.length > 0 ? commit() : undefined)
  }

  const local = loadLocal()
  applyEq(local.eq)
  applyEffects(local.effects)
  applyNoise(local.noise)

  return {
    local,
    server: defaultServerSettings(),
    serverLoaded: false,
    serverStatus: 'loading',
    serverError: null,
    serverErrorDetail: null,

    setLocal(patch) {
      const previous = get().local
      const next = mergeLocal(previous, patch)
      set({ local: next })
      if (next.eq !== previous.eq) applyEq(next.eq)
      if (next.effects !== previous.effects) applyEffects(next.effects)
      if (next.noise !== previous.noise) applyNoise(next.noise)
      writeLocal(next)
    },

    setVolume(volume) {
      get().setLocal({
        volume: clamp(volume, MUSIC_VOLUME_RANGE.min, MUSIC_VOLUME_RANGE.max),
        muted: volume > 0 ? false : get().local.muted,
      })
    },

    setMuted(muted) {
      get().setLocal({ muted })
    },

    setMode(mode) {
      get().setLocal({ mode })
    },

    setRate(rate) {
      const next = clamp(rate, MUSIC_RATE_RANGE.min, MUSIC_RATE_RANGE.max)
      musicAudioEngine.setRate(next)
      get().setLocal({ rate: next })
    },

    setEq(patch) {
      const eq = sanitizeEqSettings({ ...get().local.eq, ...patch })
      set({ local: { ...get().local, eq } })
      applyEq(eq)
      if (eq.enabled || eq.leveling || get().local.effects.enabled) musicAudioEngine.enableEqualizer()
      writeLocal(get().local)
    },

    setEffects(patch) {
      const effects = sanitizeEffectsSettings({ ...get().local.effects, ...patch })
      set({ local: { ...get().local, effects } })
      applyEffects(effects)
      if (effects.enabled) musicAudioEngine.enableEqualizer()
      writeLocal(get().local)
    },

    setNoise(patch) {
      const noise = sanitizeNoiseSettings({ ...get().local.noise, ...patch })
      set({ local: { ...get().local, noise } })
      applyNoise(noise)
      writeLocal(get().local)
    },

    setLyrics(patch) {
      const lyrics = readLyrics({ ...get().local.lyrics, ...patch })
      set({ local: { ...get().local, lyrics } })
      writeLocal(get().local)
    },

    resetLocal() {
      const next = cloneDefaults()
      set({ local: next })
      applyEq(next.eq)
      applyEffects(next.effects)
      applyNoise(next.noise)
      writeLocal(next)
    },

    async loadServer() {
      if (saveTimer) {
        clearTimeout(saveTimer)
        saveTimer = null
      }
      if (inFlight || pending.length > 0) await commit()
      const startedAt = ++loadRevision
      saveFailure = null
      set({ serverLoaded: false, serverStatus: 'loading', serverError: null, serverErrorDetail: null })
      try {
        const answer = await settingsRequest()
        if (startedAt !== loadRevision) return
        const server = normalizeMusicSettings(answer.settings)
        confirmed = server
        set({
          server,
          serverLoaded: true,
          serverStatus: 'idle',
          serverError: null,
          serverErrorDetail: null,
        })
      } catch (error) {
        if (startedAt !== loadRevision) return
        set({
          serverStatus: 'error',
          serverError: MUSIC_SETTINGS_ERROR_KEYS.load,
          serverErrorDetail: describe(error),
        })
      }
    },

    saveServer(patch) {
      if (!get().serverLoaded) return
      const before = get().server
      saveFailure = null
      pending.push(patch)
      set({
        server: normalizeMusicSettings({ ...before, ...patch }),
        serverStatus: 'saving',
        serverError: null,
        serverErrorDetail: null,
      })
      if (saveTimer) clearTimeout(saveTimer)
      saveTimer = setTimeout(() => {
        saveTimer = null
        void commit()
      }, SAVE_DELAY_MS)
    },

    flushServer() {
      if (saveTimer) {
        clearTimeout(saveTimer)
        saveTimer = null
      }
      return commit()
    },
  }
})
