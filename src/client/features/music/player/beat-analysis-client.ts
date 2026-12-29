/**
 * Decode a bounded audio prefix and offload beat/energy analysis to a Worker, caching the result
 * in IndexedDB. Failures are non-fatal: transitions fall back to plain crossfade.
 */
import type { MusicTrack } from '@shared/music/model'
import { logger } from '../logger'
import { analyzeBeatSamples, type BeatAnalysis } from './beat-analysis'
import { loadBeatAnalysis, saveBeatAnalysis } from './beat-analysis-cache'
import { streamUrlFor } from './runtime'

export const BEAT_ANALYSIS_MAX_BYTES = 6 * 1024 * 1024

interface WorkerReply {
  id: number
  ok: boolean
  result?: unknown
  error?: string
}

let worker: Worker | null = null
let nextId = 1
const pending = new Map<number, { resolve: (value: BeatAnalysis) => void; reject: (error: Error) => void }>()
const inFlight = new Map<string, Promise<BeatAnalysis | null>>()

function canUseWorker(): boolean {
  return typeof Worker !== 'undefined' && typeof URL !== 'undefined'
}

function ensureWorker(): Worker {
  if (worker) return worker
  const next = new Worker(new URL('./beat-analysis.worker.ts', import.meta.url), { type: 'module' })
  next.onmessage = (event: MessageEvent<WorkerReply>) => {
    const reply = event.data
    const request = pending.get(reply.id)
    if (!request) return
    pending.delete(reply.id)
    if (reply.ok) request.resolve(reply.result as BeatAnalysis)
    else request.reject(new Error(reply.error ?? 'Beat analysis worker failed'))
  }
  next.onerror = (event: ErrorEvent) => failWorker(event.message || 'Beat analysis worker error')
  next.onmessageerror = () => failWorker('Beat analysis worker could not deserialize a message')
  worker = next
  return next
}

function failWorker(message: string): void {
  for (const request of pending.values()) request.reject(new Error(message))
  pending.clear()
  worker?.terminate()
  worker = null
}

function analyzeInWorker(samples: Float32Array[], sampleRate: number): Promise<BeatAnalysis> {
  if (!canUseWorker()) return Promise.resolve(analyzeBeatSamples(samples, sampleRate))
  const id = nextId
  nextId += 1
  return new Promise<BeatAnalysis>((resolve, reject) => {
    pending.set(id, { resolve, reject })
    try {
      ensureWorker().postMessage({ id, kind: 'analyze', samples, sampleRate })
    } catch (error) {
      pending.delete(id)
      reject(error instanceof Error ? error : new Error(String(error)))
    }
  })
}

async function decodePrefix(track: MusicTrack): Promise<{ channels: Float32Array[]; sampleRate: number } | null> {
  let bytes: ArrayBuffer
  try {
    const response = await fetch(streamUrlFor(track), { headers: { Range: `bytes=0-${BEAT_ANALYSIS_MAX_BYTES - 1}` } })
    if (!response.ok) return null
    bytes = await response.arrayBuffer()
  } catch (error) {
    logger.debug('music/beat-analysis', '[inkstone] Beat analysis stream read failed:', error)
    return null
  }
  const scope = globalThis as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }
  const Context = scope.AudioContext ?? scope.webkitAudioContext
  if (!Context) return null
  let context: AudioContext | null = null
  try {
    context = new Context()
    const decoded = await context.decodeAudioData(bytes.slice(0))
    const channels: Float32Array[] = []
    for (let index = 0; index < Math.min(2, decoded.numberOfChannels); index += 1) {
      channels.push(decoded.getChannelData(index))
    }
    return { channels, sampleRate: decoded.sampleRate }
  } catch (error) {
    logger.debug('music/beat-analysis', '[inkstone] Beat analysis decode failed:', error)
    return null
  } finally {
    if (context && context.state !== 'closed') {
      void context.close().catch((error: unknown) => {
        // Closing an AudioContext that already failed to initialize is best-effort cleanup.
        logger.debug('music/beat-analysis', '[inkstone] Beat analysis AudioContext close failed:', error)
      })
    }
  }
}

export async function analyzeTrackBeats(track: MusicTrack): Promise<BeatAnalysis | null> {
  const cached = await loadBeatAnalysis(track.id, track.updatedAt)
  if (cached) return cached
  const key = `${track.id}:${track.updatedAt}`
  const existing = inFlight.get(key)
  if (existing) return existing
  const request = (async (): Promise<BeatAnalysis | null> => {
    const decoded = await decodePrefix(track)
    if (!decoded || decoded.channels.length === 0 || decoded.sampleRate <= 0) return null
    try {
      const analysis = await analyzeInWorker(decoded.channels, decoded.sampleRate)
      await saveBeatAnalysis(track.id, track.updatedAt, analysis)
      return analysis
    } catch (error) {
      // Worker failure falls back to analysing on the main thread; a failure there only skips effects.
      logger.warn('music/beat-analysis', '[inkstone] Beat analysis worker failed; running inline:', error)
      const analysis = analyzeBeatSamples(decoded.channels, decoded.sampleRate)
      await saveBeatAnalysis(track.id, track.updatedAt, analysis)
      return analysis
    }
  })()
  inFlight.set(key, request)
  try {
    return await request
  } finally {
    inFlight.delete(key)
  }
}
