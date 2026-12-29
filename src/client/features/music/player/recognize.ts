/**
 * Browser audio capture and sample conversion for song recognition.
 *
 * Reuses the shared Netease AFP producer (`buildAfpFingerprint`) untouched: this module only turns
 * WebAudio PCM, a decoded stream or a local file into mono 16 kHz `Int16Array` samples, then hands the
 * resulting fingerprint to `POST /api/music/recognize`.
 */
import { AfpError, buildAfpFingerprint } from '@shared/music/afp'
import { logger } from '../logger'

export const TARGET_SAMPLE_RATE = 16_000
/** 12 s is one of the AFP duration buckets, so no padding or re-clipping is needed. */
export const RECOGNIZE_CLIP_SECONDS = 12
/** Hard ceiling on bytes buffered from a remote stream before decode (12 MB). */
export const MAX_STREAM_BYTES = 12 * 1024 * 1024

export type RecognizePipelineErrorCode =
  | 'unsupported_mic'
  | 'mic_denied'
  | 'mic_failed'
  | 'stream_failed'
  | 'decode_failed'
  | 'clip_too_short'
  | 'no_features'
  | 'invalid_fingerprint'

export class RecognizePipelineError extends Error {
  constructor(readonly code: RecognizePipelineErrorCode) {
    super(code)
    this.name = 'RecognizePipelineError'
  }
}

type SampleChannel = Float32Array | Float64Array
type SampleInput = SampleChannel | readonly SampleChannel[]

function isChannelList(value: SampleInput): value is readonly SampleChannel[] {
  return Array.isArray(value)
}

function clampInt16(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(-32_768, Math.min(32_767, Math.round(value * 32_767)))
}

/**
 * Downmix any number of channels to mono and linearly resample to 16 kHz Int16 PCM.
 *
 * Pure math with no WebAudio dependency so Workers tests and the browser share identical behavior.
 */
export function resampleToMono16k(input: SampleInput, sourceSampleRate: number): Int16Array {
  if (!Number.isFinite(sourceSampleRate) || sourceSampleRate <= 0) {
    throw new Error('Source sample rate must be a positive number')
  }
  const channels: readonly SampleChannel[] = isChannelList(input) ? input : [input]
  const channelCount = channels.length
  const length = channelCount === 0 ? 0 : (channels[0]?.length ?? 0)
  if (length === 0 || channelCount === 0) return new Int16Array(0)

  const mono = new Float64Array(length)
  for (const channel of channels) {
    for (let i = 0; i < length; i += 1) mono[i] += (channel[i] ?? 0) / channelCount
  }

  if (sourceSampleRate === TARGET_SAMPLE_RATE) {
    const direct = new Int16Array(length)
    for (let i = 0; i < length; i += 1) direct[i] = clampInt16(mono[i]!)
    return direct
  }

  const ratio = sourceSampleRate / TARGET_SAMPLE_RATE
  const outLength = Math.round(length / ratio)
  const out = new Int16Array(outLength)
  for (let i = 0; i < outLength; i += 1) {
    const position = i * ratio
    const left = Math.min(Math.floor(position), length - 1)
    const right = Math.min(left + 1, length - 1)
    const fraction = position - left
    out[i] = clampInt16(mono[left]! + (mono[right]! - mono[left]!) * fraction)
  }
  return out
}

export interface RecognizeFingerprintInput {
  fingerprint: string
  /** Matches the AFP clip bucket in milliseconds so the server bucket and upstream duration agree. */
  durationMs: number
}

/** Mirrors server `isValidRecognizeFingerprint` without importing server provider modules. */
function isValidAfpString(value: string): boolean {
  if (value.length < 64 || value.length > 128 * 1024 || value.length % 4 !== 0) return false
  return /^[A-Za-z0-9+/]+={0,2}$/.test(value)
}

/** Compute the AFP fingerprint and the exact supported duration bucket for its clip. */
export function fingerprintFromMonoSamples(samples16k: Int16Array): RecognizeFingerprintInput & { bucketSec: number; peakCount: number } {
  let built
  try {
    built = buildAfpFingerprint(samples16k)
  } catch (error) {
    if (error instanceof AfpError) {
      throw new RecognizePipelineError(error.code === 'afp_too_short' ? 'clip_too_short' : 'no_features')
    }
    throw error
  }
  if (!isValidAfpString(built.fingerprint)) throw new RecognizePipelineError('invalid_fingerprint')
  return {
    fingerprint: built.fingerprint,
    durationMs: built.bucketSec * 1000,
    bucketSec: built.bucketSec,
    peakCount: built.peakCount,
  }
}

/** Pick a centered clip of up to `RECOGNIZE_CLIP_SECONDS` from a decoded AudioBuffer and fingerprint it. */
export function fingerprintFromAudioBuffer(buffer: AudioBuffer): RecognizeFingerprintInput {
  const rate = buffer.sampleRate
  const clipLength = Math.min(Math.round(RECOGNIZE_CLIP_SECONDS * rate), buffer.length)
  const start = Math.max(0, Math.floor((buffer.length - clipLength) / 2))
  const channels: SampleChannel[] = []
  for (let ch = 0; ch < buffer.numberOfChannels; ch += 1) {
    channels.push(buffer.getChannelData(ch).subarray(start, start + clipLength))
  }
  return fingerprintFromMonoSamples(resampleToMono16k(channels, rate))
}

interface AudioContextConstructorLike {
  new (options?: { sampleRate?: number }): AudioContext
}

function audioContextConstructor(): AudioContextConstructorLike | null {
  const scope = globalThis as unknown as {
    AudioContext?: AudioContextConstructorLike
    webkitAudioContext?: AudioContextConstructorLike
  }
  return scope.AudioContext ?? scope.webkitAudioContext ?? null
}

/** Create an AudioContext preferring 16 kHz, falling back to the browser default rate. */
function createAudioContext(prefer16k: boolean): AudioContext {
  const Ctor = audioContextConstructor()
  if (!Ctor) throw new RecognizePipelineError(prefer16k ? 'unsupported_mic' : 'decode_failed')
  if (prefer16k) {
    try {
      return new Ctor({ sampleRate: TARGET_SAMPLE_RATE })
    } catch {
      // Some browsers reject custom sample rates; fall back to the device rate and resample in JS.
    }
  }
  return new Ctor()
}

async function closeContextQuietly(context: AudioContext): Promise<void> {
  try {
    if (context.state !== 'closed') await context.close()
  } catch (error) {
    // Closing a failed or already-closed AudioContext is best-effort cleanup; tracks are already stopped.
    logger.warn('music/recognize', '[inkstone] AudioContext close failed during cleanup:', error)
  }
}

function disconnectQuietly(node: { disconnect: () => void }): void {
  try {
    node.disconnect()
  } catch (error) {
    // Nodes may already be disconnected by a prior teardown path; best-effort graph cleanup.
    logger.debug('music/recognize', '[inkstone] AudioNode disconnect skipped:', error)
  }
}

/** Decode complete or prefix-encoded audio bytes via WebAudio and fingerprint a 12 s mid segment. */
export async function fingerprintFromAudioBytes(bytes: ArrayBuffer): Promise<RecognizeFingerprintInput> {
  const context = createAudioContext(false)
  try {
    const decoded = await context.decodeAudioData(bytes.slice(0))
    return fingerprintFromAudioBuffer(decoded)
  } catch (error) {
    if (error instanceof RecognizePipelineError) throw error
    throw new RecognizePipelineError('decode_failed')
  } finally {
    await closeContextQuietly(context)
  }
}

/** Fetch a bounded prefix of a track stream URL (same-origin proxy) and fingerprint it. */
export async function fingerprintFromStreamUrl(url: string): Promise<RecognizeFingerprintInput> {
  let response: Response
  try {
    response = await fetch(url, { headers: { Range: `bytes=0-${MAX_STREAM_BYTES - 1}` } })
  } catch {
    throw new RecognizePipelineError('stream_failed')
  }
  if (!response.ok) throw new RecognizePipelineError('stream_failed')

  const body = response.body
  if (!body) {
    const whole = new Uint8Array(await response.arrayBuffer())
    return fingerprintFromAudioBytes(whole.slice(0, MAX_STREAM_BYTES).buffer as ArrayBuffer)
  }

  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value && value.byteLength > 0) {
        const remaining = MAX_STREAM_BYTES - total
        const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value
        chunks.push(slice)
        total += slice.byteLength
        if (total >= MAX_STREAM_BYTES) {
          try {
            await reader.cancel('recognize byte budget reached')
          } catch (error) {
            logger.debug('music/recognize', '[inkstone] Stream reader cancel skipped:', error)
          }
          break
        }
      }
    }
  } catch (error) {
    try {
      await reader.cancel('recognize read failed')
    } catch (cancelError) {
      logger.debug('music/recognize', '[inkstone] Stream reader cancel after error skipped:', cancelError)
    }
    if (error instanceof RecognizePipelineError) throw error
    throw new RecognizePipelineError('stream_failed')
  }

  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return fingerprintFromAudioBytes(merged.buffer as ArrayBuffer)
}

export function microphoneSupported(): boolean {
  return typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia)
}

export interface MicrophoneCaptureHandle {
  /** Resolves with 16 kHz mono PCM on natural completion, or null when cancelled. */
  done: Promise<Int16Array | null>
  /** Stops every MediaStreamTrack, disconnects nodes and closes the AudioContext; idempotent. */
  cancel: () => Promise<void>
}

/**
 * Capture ambient PCM from an already-permitted MediaStream for `durationSec` seconds.
 *
 * The caller owns requesting `getUserMedia` (user gesture only); this helper guarantees the stream
 * tracks and AudioContext are released on completion, cancel or processor failure alike.
 */
export function startMicrophoneCapture(
  stream: MediaStream,
  durationSec: number,
  onProgress: (ratio: number, seconds: number) => void,
): MicrophoneCaptureHandle {
  const context = createAudioContext(true)
  const source = context.createMediaStreamSource(stream)
  const processor = context.createScriptProcessor(4096, 1, 1)
  const targetSamples = Math.ceil(durationSec * context.sampleRate)
  const chunks: Float32Array[] = []
  let collected = 0
  let settled = false
  let resolveDone!: (value: Int16Array | null) => void
  const done = new Promise<Int16Array | null>((resolve) => { resolveDone = resolve })

  const cleanup = async (): Promise<void> => {
    processor.onaudioprocess = null
    disconnectQuietly(processor)
    disconnectQuietly(source)
    for (const track of stream.getTracks()) {
      track.stop()
    }
    await closeContextQuietly(context)
  }

  const finish = async (): Promise<void> => {
    if (settled) return
    settled = true
    try {
      const pcm = new Float32Array(collected)
      let offset = 0
      for (const chunk of chunks) {
        pcm.set(chunk, offset)
        offset += chunk.length
      }
      const samples16k = resampleToMono16k(pcm, context.sampleRate)
      await cleanup()
      resolveDone(samples16k)
    } catch (error) {
      await cleanup()
      logger.warn('music/recognize', '[inkstone] Microphone capture failed:', error)
      throw error
    }
  }

  const cancel = async (): Promise<void> => {
    if (settled) return
    settled = true
    await cleanup()
    resolveDone(null)
  }

  processor.onaudioprocess = (event: AudioProcessingEvent) => {
    if (settled) return
    const input = event.inputBuffer.getChannelData(0)
    const copy = new Float32Array(input.length)
    copy.set(input)
    chunks.push(copy)
    collected += copy.length
    const ratio = Math.min(1, collected / targetSamples)
    onProgress(ratio, Math.min(durationSec, collected / context.sampleRate))
    if (collected >= targetSamples) {
      void finish().catch((error: unknown) => {
        // The promise chain only surfaces bugs; audio release already ran in finish's cleanup.
        logger.warn('music/recognize', '[inkstone] Microphone capture finish error:', error)
        resolveDone(null)
      })
    }
  }

  source.connect(processor)
  processor.connect(context.destination)

  return { done, cancel }
}
