import type { MusicTrack } from '@shared/music/model'
import {
  recognizeMatchScore,
  recognizeQueryFor,
  type MusicRecognizeCandidate,
  type MusicRecognizeMeta,
} from '@shared/music/recognize'
import type { Env } from '../env'
import { createMinuteBudget } from '../lib/rate-limit'
import { MUSIC_SOURCE_IDS, musicSourceCapabilities, musicSourceEnabled, type MusicSourceId } from './providers/capabilities'
import { musicProviderFor } from './providers/account'
import { logger } from '../lib/logger'

const RECOGNIZE_BUDGET = 6
const RECOGNIZE_BUDGET_MESSAGE = 'Too many recognition attempts. Try again in a minute.'
const spendRecognizeBudget = createMinuteBudget(RECOGNIZE_BUDGET, RECOGNIZE_BUDGET_MESSAGE)

export function recognitionEnabled(env: Env): boolean {
  const raw = env.MUSIC_ENABLE_RECOGNITION?.trim().toLowerCase()
  return raw !== '0' && raw !== 'false'
}

export function spendRecognitionBudget(userId: string): void {
  spendRecognizeBudget(userId)
}

export const RECOGNIZE_MATCH_URL = 'https://interface.music.163.com/api/music/audio/match'
export const RECOGNIZE_SUPPORTED_BUCKETS = [2, 3, 4, 6, 9, 12, 15] as const
export const RECOGNIZE_MAX_FINGERPRINT_CHARS = 128 * 1024

export class MusicRecognizeError extends Error {
  constructor(readonly code: 'invalid_fingerprint' | 'upstream_failed' | 'no_source') {
    super(code)
    this.name = 'MusicRecognizeError'
  }
}

export interface RecognizedNeteaseHit {
  meta: MusicRecognizeMeta
  directId: string | null
  durationMs: number
}

function strictFormEncode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*\-_.~]/g, (char) => {
    const hex = char.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')
    return `%${hex}`
  })
}

export function recognizeBucketSec(durationMs: number): number | null {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return null
  const seconds = durationMs / 1000
  let best: number | null = null
  for (const bucket of RECOGNIZE_SUPPORTED_BUCKETS) {
    if (best === null || Math.abs(bucket - seconds) < Math.abs(best - seconds)) best = bucket
  }
  return best
}

export function isValidRecognizeFingerprint(value: string): boolean {
  if (value.length < 64 || value.length > RECOGNIZE_MAX_FINGERPRINT_CHARS) return false
  if (value.length % 4 !== 0) return false
  return /^[A-Za-z0-9+/]+={0,2}$/.test(value)
}

function stringField(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function httpsCover(raw: string): string {
  return raw.startsWith('http://') ? `https://${raw.slice(7)}` : raw
}

export function parseRecognizeUpstream(payload: unknown): RecognizedNeteaseHit | null {
  if (!payload || typeof payload !== 'object') throw new MusicRecognizeError('upstream_failed')
  const root = payload as Record<string, unknown>
  if (Number(root.code) !== 200) throw new MusicRecognizeError('upstream_failed')
  const data = root.data && typeof root.data === 'object' ? root.data as Record<string, unknown> : {}
  const results = Array.isArray(data.result) ? data.result : []
  const first = results[0] && typeof results[0] === 'object' ? results[0] as Record<string, unknown> : null
  const song = first?.song && typeof first.song === 'object' ? first.song as Record<string, unknown> : null
  if (!song) return null
  const title = stringField(song.name)
  if (!title) return null
  const artists = Array.isArray(song.artists)
    ? song.artists
      .map((item) => (item && typeof item === 'object' ? stringField((item as Record<string, unknown>).name) : ''))
      .filter(Boolean)
    : []
  const album = song.album && typeof song.album === 'object' ? song.album as Record<string, unknown> : {}
  const cover = httpsCover(stringField(album.picUrl) || stringField(album.blurPicUrl))
  const id = Number(song.id)
  const duration = Number(song.duration)
  return {
    meta: { title, artist: artists.join(' / '), album: stringField(album.name), cover },
    directId: Number.isFinite(id) && id > 0 ? String(Math.trunc(id)) : null,
    durationMs: Number.isFinite(duration) && duration > 0 ? Math.trunc(duration) : 0,
  }
}

export async function requestNeteaseRecognition(
  fingerprint: string,
  bucketSec: number,
  fetchImpl: typeof fetch = fetch,
): Promise<RecognizedNeteaseHit | null> {
  const body = [
    `sessionId=${strictFormEncode(crypto.randomUUID())}`,
    'algorithmCode=shazam_v2',
    `duration=${bucketSec}`,
    `rawdata=${strictFormEncode(fingerprint)}`,
    'times=2',
    'decrypt=1',
  ].join('&')
  let response: Response
  try {
    response = await fetchImpl(RECOGNIZE_MATCH_URL, {
      method: 'POST',
      headers: {
        Accept: '*/*',
        'Accept-Language': 'zh-CN,zh-TW;q=0.9,zh;q=0.8',
        'Cache-Control': 'no-cache',
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        Pragma: 'no-cache',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      },
      body,
      signal: AbortSignal.timeout(10_000),
    })
  } catch (error) {
    logger.warn('music/recognize-afp', '[inkstone] Netease recognition request failed:', error)
    throw new MusicRecognizeError('upstream_failed')
  }
  if (!response.ok) throw new MusicRecognizeError('upstream_failed')
  let payload: unknown
  try {
    payload = await response.json()
  } catch (error) {
    logger.warn('music/recognize-afp', '[inkstone] Netease recognition response was not JSON:', error)
    throw new MusicRecognizeError('upstream_failed')
  }
  return parseRecognizeUpstream(payload)
}

function candidateArtist(track: MusicTrack): string {
  return track.artists.map((artist) => artist.name).join(' / ')
}

export async function matchRecognizedSources(
  env: Env,
  userId: string,
  meta: MusicRecognizeMeta,
  directNeteaseId: string | null,
): Promise<MusicRecognizeCandidate[]> {
  const { query, fallback } = recognizeQueryFor(meta)
  const sources = MUSIC_SOURCE_IDS.filter((source) => (
    musicSourceEnabled(env, source) && musicSourceCapabilities(source).search
  ))
  const settled = await Promise.allSettled(sources.map(async (source) => {
    const provider = await musicProviderFor(env, userId, { source })
    let result = await provider.search({ type: 'song', keywords: query, limit: 10, offset: 0 })
    if (result.tracks.length === 0 && fallback && fallback !== query) {
      result = await provider.search({ type: 'song', keywords: fallback, limit: 10, offset: 0 })
    }
    const tracks = [...result.tracks]
    if (source === 'netease' && directNeteaseId && !tracks.some((track) => track.providerId === directNeteaseId)) {
      try {
        const direct = await provider.songDetail([directNeteaseId])
        if (direct[0]) tracks.unshift(direct[0])
      } catch (error) {
        // The direct track lookup is optional; search results below still answer the request.
        logger.debug('music/recognize-afp', '[inkstone] Recognition direct track lookup failed:', error)
      }
    }
    return tracks.map((track) => ({
      source,
      track,
      score: recognizeMatchScore(meta.title, meta.artist, track.title, candidateArtist(track)),
    }))
  }))
  const merged = settled.flatMap((entry) => entry.status === 'fulfilled' ? entry.value : [])
  if (merged.length === 0 && settled.length > 0 && settled.every((entry) => entry.status === 'rejected')) {
    throw new MusicRecognizeError('no_source')
  }
  merged.sort((a, b) => b.score - a.score)
  const perSource = new Map<MusicSourceId, number>()
  const picked: MusicRecognizeCandidate[] = []
  for (const candidate of merged) {
    const seen = perSource.get(candidate.source as MusicSourceId) ?? 0
    if (seen >= 4) continue
    perSource.set(candidate.source as MusicSourceId, seen + 1)
    picked.push(candidate)
    if (picked.length >= 12) break
  }
  return picked
}