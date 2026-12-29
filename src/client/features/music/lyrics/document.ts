import { useCallback, useEffect, useRef, useState } from 'react'
import {
  findActiveLineIndex,
  mergeLyricTranslation,
  parseLyrics,
  type LyricLine,
} from '@shared/music/lyrics'
import type { MusicAiTranslatedLine } from '@shared/music/lyrics-ai'
import type { MusicTrack } from '@shared/music/model'
import type { MusicLyricResponse } from '@shared/music/api'
import { ApiError } from '../../../lib/api'
import { musicApi } from '../api'
import { musicAudioEngine } from '../player/engine'
import { alignRomanizationLines } from './chinese-variant'

export type MusicLyricStatus = 'idle' | 'loading' | 'ready' | 'error'
export type MusicLyricMatchStatus = 'idle' | 'loading' | 'error'

export interface MusicLyricDocument {
  lines: LyricLine[]
  /** Aligned romanization text for each lyric line (undefined where none matches). */
  romas: readonly (string | undefined)[]
  status: MusicLyricStatus
  error: string | null
  /** Whether the provider supplied a translation line of its own; the AI action only fills a gap. */
  providerTranslationIncomplete: boolean
  retry: () => void
  matchStatus: MusicLyricMatchStatus
  matchError: string | null
  matchLowConfidence?: boolean
  matchLyrics: () => Promise<void>
  /**
   * Merge translated lines into the current document. Lines the provider already translated are left
   * alone unless their timestamp is in `replace`, which is how a regenerated AI translation replaces
   * the previous AI one without touching the provider's.
   */
  mergeTranslation: (translated: readonly MusicAiTranslatedLine[], replace?: ReadonlySet<number>) => void
}

/**
 * The timed text a provider answer stands for.
 *
 * YRC carries per-word timing and is preferred when present; LRC is the fallback for tracks that only
 * have line timing. A provider may include both, and picking one here keeps the parser from seeing a
 * doubled document.
 */
export function lyricTextOf(answer: Pick<MusicLyricResponse, 'lrc' | 'yrc'>): string {
  return answer.yrc.trim() ? answer.yrc : answer.lrc
}

/** The active line at a position the offset has shifted; -1 before the first timed line. */
export function activeLyricLine(lines: readonly LyricLine[], positionMs: number, offsetMs: number): number {
  return findActiveLineIndex(lines, positionMs + offsetMs)
}

/**
 * Follow the audio element itself while a line is on screen.
 *
 * `timeupdate` arrives about four times a second, which is enough for a progress bar and far too
 * slow for a word that may last 120 ms. The store still owns the position for the rest of the app;
 * this hook samples the engine on animation frames and re-renders only when the active line changes.
 */
export function useActiveLyricLine(
  lines: readonly LyricLine[],
  positionMs: number,
  offsetMs: number,
  playing: boolean,
): number {
  const fallback = positionMs + offsetMs
  const fallbackRef = useRef(fallback)
  fallbackRef.current = fallback
  const [liveIndex, setLiveIndex] = useState<number | null>(null)

  useEffect(() => {
    setLiveIndex(null)
    if (!playing || typeof requestAnimationFrame !== 'function') return
    let frame = 0
    let last = findActiveLineIndex(lines, fallbackRef.current)
    const tick = (): void => {
      const engineMs = musicAudioEngine.currentTimeMs()
      if (musicAudioEngine.hasSource() && Number.isFinite(engineMs) && engineMs >= 0) {
        const next = findActiveLineIndex(lines, engineMs + offsetMs)
        if (next !== last) {
          last = next
          setLiveIndex(next)
        }
      }
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [lines, offsetMs, playing])

  return playing && liveIndex !== null ? liveIndex : findActiveLineIndex(lines, fallback)
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Read and merge one track's lyric.
 *
 * The effect clears the previous document before loading the next one. Keeping the old lines visible
 * while a new request is in flight would highlight a line the new track never had.
 */
export function useTrackLyrics(track: MusicTrack | null): MusicLyricDocument {
  const [lines, setLines] = useState<LyricLine[]>([])
  const [romas, setRomas] = useState<readonly (string | undefined)[]>([])
  const [status, setStatus] = useState<MusicLyricStatus>('idle')
  const [error, setError] = useState<string | null>(null)
  const [providerTranslationIncomplete, setProviderTranslationIncomplete] = useState(false)
  const [matchStatus, setMatchStatus] = useState<MusicLyricMatchStatus>('idle')
  const [matchError, setMatchError] = useState<string | null>(null)
  const [matchLowConfidence, setMatchLowConfidence] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const trackId = track?.id ?? null
  const trackIdRef = useRef<string | null>(trackId)
  trackIdRef.current = trackId
  const matchBusyRef = useRef(false)
  const isPodcast = track?.kind === 'podcast'
  const canMatch = Boolean(trackId && track && track.provider !== 'netease' && track.kind === 'song')

  const applyLyric = useCallback((answer: MusicLyricResponse) => {
    const parsed = parseLyrics(lyricTextOf(answer))
    const next = parsed.ok ? mergeLyricTranslation(parsed.data.lines, answer.tlyric) : []
    setLines(next)
    setRomas(alignRomanizationLines(next, answer.roma))
    setStatus('ready')
    setError(parsed.ok ? null : parsed.error)
    const timed = next.filter((line) => line.startTime >= 0 && line.fullText.trim())
    setProviderTranslationIncomplete(timed.some((line) => !line.translation))
  }, [])

  useEffect(() => {
    matchBusyRef.current = false
    setMatchStatus('idle')
    setMatchError(null)
    setMatchLowConfidence(false)
    if (!trackId || isPodcast) {
      setLines([])
      setRomas([])
      setStatus(isPodcast ? 'ready' : 'idle')
      setError(null)
      setProviderTranslationIncomplete(false)
      return
    }
    let active = true
    setLines([])
    setRomas([])
    setStatus('loading')
    setError(null)
    setProviderTranslationIncomplete(false)
    musicApi.lyrics(trackId)
      .then((answer) => {
        if (!active) return
        applyLyric(answer)
      })
      .catch((reason: unknown) => {
        if (!active) return
        // A provider without a lyric answers 404. That is an empty result, not a broken panel.
        if (reason instanceof ApiError && reason.status === 404) {
          setLines([])
          setRomas([])
          setStatus('ready')
          setError(null)
          return
        }
        setLines([])
        setRomas([])
        setStatus('error')
        setError(describe(reason))
      })
    return () => {
      active = false
    }
  }, [applyLyric, isPodcast, reloadKey, trackId])

  const retry = useCallback(() => {
    setMatchStatus('idle')
    setMatchError(null)
    setReloadKey((value) => value + 1)
  }, [])

  const matchLyrics = useCallback(async (): Promise<void> => {
    const requestedTrackId = trackId
    if (!requestedTrackId || !canMatch || matchBusyRef.current) return
    matchBusyRef.current = true
    setMatchStatus('loading')
    setMatchError(null)
    setMatchLowConfidence(false)
    try {
      const answer = await musicApi.matchLyrics(requestedTrackId)
      if (trackIdRef.current !== requestedTrackId) return
      applyLyric(answer)
      setMatchStatus('idle')
    } catch (reason) {
      if (trackIdRef.current !== requestedTrackId) return
      setMatchStatus('error')
      setMatchLowConfidence(reason instanceof ApiError && reason.code === 'music_lyric_match_low_confidence')
      setMatchError(describe(reason))
    } finally {
      if (trackIdRef.current === requestedTrackId) matchBusyRef.current = false
    }
  }, [applyLyric, canMatch, trackId])

  /**
   * Attach AI translations by timestamp, falling back to line order when the counts agree.
   *
   * The rounded timestamp is the same join `mergeLyricTranslation` uses: LRC carries centiseconds, so
   * a provider line at 1002 ms and its cached translation at 1000 ms are the same line.
   */
  const mergeTranslation = useCallback((translated: readonly MusicAiTranslatedLine[], replace?: ReadonlySet<number>) => {
    if (!translated.length) return
    const byTime = new Map<number, string>()
    for (const line of translated) byTime.set(Math.round(line.startTime / 100) * 100, line.text)
    setLines((previous) => {
      const timed = previous.filter((line) => line.startTime >= 0 && line.fullText.trim())
      let timedIndex = 0
      return previous.map((line) => {
        if (line.startTime < 0 || !line.fullText.trim()) return line
        const index = timedIndex++
        const at = Math.round(line.startTime / 100) * 100
        const text = byTime.get(at) ?? (translated.length === timed.length ? translated[index]?.text : undefined)
        if (!text) return line
        if (line.translation && !replace?.has(at)) return line
        return { ...line, translation: text }
      })
    })
  }, [])

  return {
    lines,
    romas,
    status,
    error,
    providerTranslationIncomplete,
    retry,
    matchStatus,
    matchError,
    matchLowConfidence,
    matchLyrics,
    mergeTranslation,
  }
}

