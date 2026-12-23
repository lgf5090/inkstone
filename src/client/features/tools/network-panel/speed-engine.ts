/**
 * The speed test, as an object rather than a screen.
 *
 * A test is N loops transferring one request each, restarting when a stream or upload chunk ends, and
 * counting the bytes that actually moved. Downloads read the response stream; uploads post a reusable
 * random block to the deployment's upload endpoint. The reader owns fetch and the clock so the loop
 * can be driven with fakes in a test; arithmetic shared with the panel lives in the shared engine.
 *
 * None of this touches React. The panel subscribes through callbacks, which is what lets a test keep
 * running while another screen is open.
 */
import { CLIENT_HEADER } from '@shared/constants'
import {
  SpeedSeries,
  capWaitMs,
} from '@shared/tools/network-panel/engine'
import {
  NETWORK_PANEL_LIMITS,
  UPLOAD_PATH,
  type SpeedSeriesPoint,
  type StopReason,
  type TransferDirection,
} from '@shared/tools/network-panel/types'

export type SpeedEngineError = 'fetch_failed' | 'empty_response' | 'http_error'

export interface SpeedEngineConfig {
  threads: number
  /** `0` means no data ceiling. */
  maxBytes: number
  /** Bytes per second; `0` means no bandwidth ceiling. */
  maxSpeedBps: number
  /** Stops itself after this long; `0` or omitted means until stopped by the reader. */
  maxDurationMs?: number
  direction?: TransferDirection
  /** Bytes sent per upload request; defaults to the shared preferred chunk. */
  uploadChunkBytes?: number
}

export interface SpeedEngineSample {
  speedBps: number
  bytesUsed: number
  elapsedMs: number
  series: SpeedSeriesPoint[]
  /** Failed requests divided by attempted requests so far, in 0–1. */
  failureRate: number
}

export interface SpeedEngineOutcome {
  bytesUsed: number
  durationMs: number
  avgSpeedBps: number
  threads: number
  requests: number
  failedRequests: number
}

export interface SpeedEngineDeps {
  buildUrl: (thread: number, nonce: number) => string
  buildUploadUrl?: (thread: number, nonce: number) => string
  onProgress: (bytesUsed: number, elapsedMs: number) => void
  onSample: (sample: SpeedEngineSample) => void
  onStop: (outcome: SpeedEngineOutcome, reason: StopReason) => void
  onError: (error: SpeedEngineError) => void
  fetchImpl?: typeof fetch
  now?: () => number
  /** Wall clock used for chart timestamps; defaults to `Date.now`. */
  wallNow?: () => number
  sleep?: (ms: number) => Promise<void>
  /** Test hook for the upload payload; defaults to a random incompressible block. */
  createUploadBody?: (bytes: number) => Blob
}

const PROGRESS_INTERVAL_MS = 250
const FAILURE_LIMIT = 6
const RETRY_DELAY_MS = 400
/** A run only gives up after bytes have stopped arriving for this long, not after a burst of aborts. */
const STALL_MS = 5_000
const MAX_THREADS = 64

export function createSpeedEngine(deps: SpeedEngineDeps) {
  const fetchImpl = deps.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init))
  const now = deps.now ?? (() => performance.now())
  const wallNow = deps.wallNow ?? (() => Date.now())
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const makeUploadBody = deps.createUploadBody ?? defaultUploadBody
  const series = new SpeedSeries()
  const controllersByThread = new Map<number, AbortController>()
  const loopTokens = new Map<number, number>()

  let running = false
  let threads = 0
  let bytesUsed = 0
  let startedAt = 0
  let lastEmit = 0
  let lastSampleAt = 0
  let lastSampleBytes = 0
  let consecutiveFailures = 0
  let lastBytesAt = 0
  let lastFailure: SpeedEngineError = 'fetch_failed'
  let nonce = 0
  let sampleTimer = 0
  let durationTimer = 0
  let loopSeq = 0
  let requests = 0
  let failedRequests = 0
  let uploadBody: Blob | null = null
  let config: Required<Omit<SpeedEngineConfig, 'direction'>> & { direction: TransferDirection } = {
    threads: 0,
    maxBytes: 0,
    maxSpeedBps: 0,
    maxDurationMs: 0,
    direction: 'download',
    uploadChunkBytes: NETWORK_PANEL_LIMITS.uploadChunkBytes,
  }

  const failureRate = () => (requests > 0 ? failedRequests / requests : 0)

  const progress = (force: boolean) => {
    const at = now()
    if (!force && at - lastEmit < PROGRESS_INTERVAL_MS) return
    lastEmit = at
    deps.onProgress(bytesUsed, Math.max(0, at - startedAt))
  }

  const sample = () => {
    const at = now()
    const deltaMs = at - lastSampleAt
    const speedBps = deltaMs > 0 ? ((bytesUsed - lastSampleBytes) / deltaMs) * 1000 : 0
    lastSampleAt = at
    lastSampleBytes = bytesUsed
    series.push(wallNow() / 1000, Math.max(0, speedBps))
    deps.onSample({
      speedBps: Math.max(0, speedBps),
      bytesUsed,
      elapsedMs: Math.max(0, at - startedAt),
      series: series.snapshot(),
      failureRate: failureRate(),
    })
  }

  /**
   * A thread that could not fetch is a retry, not an event.
   *
   * Eight threads failing together (a hidden tab, a connection reset, a burst of aborts) can reach the
   * failure streak without the link being down, so a run only becomes a failure when attempts keep
   * failing *and* no bytes have arrived for {@link STALL_MS}. That is also the only moment the banner
   * is told about it.
   */
  const noteFailure = (error: SpeedEngineError) => {
    if (!running) return
    failedRequests += 1
    lastFailure = error
    consecutiveFailures += 1
    if (consecutiveFailures >= FAILURE_LIMIT && now() - lastBytesAt >= STALL_MS) {
      deps.onError(lastFailure)
      stop('failed')
    }
  }

  const markProgress = () => {
    lastBytesAt = now()
    consecutiveFailures = 0
  }

  const isCurrent = (index: number, token: number) =>
    running && loopTokens.get(index) === token && index < config.threads

  function startLoop(index: number) {
    const token = ++loopSeq
    loopTokens.set(index, token)
    void loop(index, token)
  }

  async function loop(index: number, token: number) {
    while (isCurrent(index, token)) {
      if (config.maxDurationMs > 0 && now() - startedAt >= config.maxDurationMs) {
        stop('duration')
        return
      }
      if (config.maxBytes > 0 && bytesUsed >= config.maxBytes) {
        stop('data_cap')
        return
      }
      const controller = new AbortController()
      controllersByThread.set(index, controller)
      let reader: ReadableStreamDefaultReader<Uint8Array> | null = null
      let timedOut = false
      let timeout = 0
      /** An idle timeout, re-armed by every chunk: a throttled stream may legitimately take minutes. */
      const armTimeout = () => {
        window.clearTimeout(timeout)
        timeout = window.setTimeout(() => {
          timedOut = true
          controller.abort()
        }, STALL_MS)
      }
      const clearIdleTimeout = () => {
        window.clearTimeout(timeout)
        timeout = 0
      }
      armTimeout()
      try {
        if (config.direction === 'upload') {
          const remaining = config.maxBytes > 0 ? Math.max(1, config.maxBytes - bytesUsed) : config.uploadChunkBytes
          const chunkBytes = Math.max(1, Math.min(config.uploadChunkBytes, remaining))
          while (isCurrent(index, token) && config.maxSpeedBps > 0) {
            const wait = capWaitMs(config.maxSpeedBps, bytesUsed + chunkBytes, Math.max(0, now() - startedAt))
            if (wait <= 0) break
            clearIdleTimeout()
            await sleep(wait)
          }
          if (!isCurrent(index, token)) return
          armTimeout()
          uploadBody ??= makeUploadBody(config.uploadChunkBytes)
          const chunk = chunkBytes === uploadBody.size ? uploadBody : uploadBody.slice(0, chunkBytes)
          const uploadUrl = deps.buildUploadUrl
            ? deps.buildUploadUrl(index, nonce++)
            : `${UPLOAD_PATH}?_np=${nonce++}-${index}`
          requests += 1
          const response = await fetchImpl(
            uploadUrl,
            {
              method: 'POST',
              body: chunk,
              headers: { [CLIENT_HEADER]: '1', 'Content-Type': 'application/octet-stream' },
              cache: 'no-store',
              credentials: 'same-origin',
              referrerPolicy: 'no-referrer',
              signal: controller.signal,
            },
          )
          if (!response.ok) {
            noteFailure('http_error')
            await sleep(RETRY_DELAY_MS)
            if (!running) return
            continue
          }
          await response.text()
          if (!isCurrent(index, token)) return
          clearIdleTimeout()
          bytesUsed += chunkBytes
          markProgress()
          progress(false)
          if (config.maxBytes > 0 && bytesUsed >= config.maxBytes) {
            stop('data_cap')
            return
          }
          continue
        }

        requests += 1
        const response = await fetchImpl(deps.buildUrl(index, nonce++), {
          cache: 'no-store',
          credentials: 'same-origin',
          referrerPolicy: 'no-referrer',
          signal: controller.signal,
        })
        if (!response.ok) {
          noteFailure('http_error')
          await sleep(RETRY_DELAY_MS)
          if (!running) return
          continue
        }
        if (!response.body) {
          noteFailure('empty_response')
          await sleep(RETRY_DELAY_MS)
          if (!running) return
          continue
        }
        let received = 0
        reader = response.body.getReader()
        while (isCurrent(index, token)) {
          const { value, done } = await reader.read()
          if (done) break
          if (!value || value.length === 0) continue
          received += value.length
          armTimeout()
          // The browser delivers bytes in whatever sizes it likes, so a chunk can be far larger than one
          // second's budget. Waiting once per chunk is not a cap: the loop re-asks until the shared
          // budget covers the whole chunk, and only then counts the bytes it just accepted. The idle
          // timeout is paused while the loop is deliberately sleeping, or a low cap would abort itself.
          while (isCurrent(index, token) && config.maxSpeedBps > 0) {
            const wait = capWaitMs(config.maxSpeedBps, bytesUsed + value.length, Math.max(0, now() - startedAt))
            if (wait <= 0) break
            clearIdleTimeout()
            await sleep(wait)
          }
          if (!isCurrent(index, token)) return
          armTimeout()
          bytesUsed += value.length
          markProgress()
          progress(false)
          if (config.maxBytes > 0 && bytesUsed >= config.maxBytes) {
            stop('data_cap')
            return
          }
        }
        // A server that answers with an empty stream would otherwise be re-requested in a hot loop.
        if (received === 0) {
          await sleep(RETRY_DELAY_MS)
          if (!running) return
        }
      } catch {
        if (!running) return
        // A stop, a thread retirement or a page unload aborts the request on purpose; none of those are
        // evidence that the address is unreachable.
        if (controller.signal.aborted && !timedOut) return
        noteFailure('fetch_failed')
        await sleep(RETRY_DELAY_MS)
        if (!running) return
      } finally {
        window.clearTimeout(timeout)
        if (controllersByThread.get(index) === controller) controllersByThread.delete(index)
        if (reader) {
          try {
            await reader.cancel()
          } catch {
            // A reader whose stream is already closed refuses the cancel; the loop is done either way.
          }
        }
      }
    }
    if (loopTokens.get(index) === token) loopTokens.delete(index)
  }

  function stop(reason: StopReason) {
    if (!running) return
    running = false
    window.clearInterval(sampleTimer)
    window.clearTimeout(durationTimer)
    sampleTimer = 0
    durationTimer = 0
    for (const controller of controllersByThread.values()) controller.abort()
    controllersByThread.clear()
    loopTokens.clear()
    const durationMs = Math.max(0, now() - startedAt)
    const avgSpeedBps = durationMs > 0 ? (bytesUsed / durationMs) * 1000 : 0
    progress(true)
    deps.onStop(
      {
        bytesUsed,
        durationMs,
        avgSpeedBps,
        threads: Math.max(1, threads),
        requests,
        failedRequests,
      },
      reason,
    )
  }

  return {
    start(next: SpeedEngineConfig) {
      if (running) return
      config = {
        threads: Math.max(1, Math.min(MAX_THREADS, Math.floor(next.threads))),
        maxBytes: Math.max(0, Math.floor(next.maxBytes)),
        maxSpeedBps: Math.max(0, Math.floor(next.maxSpeedBps)),
        maxDurationMs: Math.max(0, Math.floor(next.maxDurationMs ?? 0)),
        direction: next.direction === 'upload' ? 'upload' : 'download',
        uploadChunkBytes: Math.max(
          64 * 1024,
          Math.min(NETWORK_PANEL_LIMITS.uploadBodyMax, Math.floor(next.uploadChunkBytes ?? NETWORK_PANEL_LIMITS.uploadChunkBytes)),
        ),
      }
      running = true
      threads = config.threads
      bytesUsed = 0
      consecutiveFailures = 0
      nonce = 0
      requests = 0
      failedRequests = 0
      uploadBody = null
      loopTokens.clear()
      controllersByThread.clear()
      series.reset()
      startedAt = now()
      lastBytesAt = startedAt
      lastEmit = 0
      lastSampleAt = startedAt
      lastSampleBytes = 0
      for (let index = 0; index < threads; index += 1) startLoop(index)
      progress(true)
      sampleTimer = window.setInterval(sample, 1000)
      if (config.maxDurationMs > 0) {
        durationTimer = window.setTimeout(() => {
          if (running) stop('duration')
        }, config.maxDurationMs)
      }
    },

    /** The slider: adding threads starts loops, removing them retires the extra loops immediately. */
    updateThreads(next: number) {
      const clamped = Math.max(1, Math.min(MAX_THREADS, Math.floor(next)))
      const previous = threads
      threads = clamped
      config.threads = clamped
      if (!running || clamped === previous) return
      if (clamped < previous) {
        for (let index = clamped; index < previous; index += 1) {
          loopTokens.delete(index)
          const controller = controllersByThread.get(index)
          controllersByThread.delete(index)
          controller?.abort()
        }
        return
      }
      for (let index = previous; index < clamped; index += 1) startLoop(index)
    },

    stop,
    isRunning: () => running,
  }
}

function defaultUploadBody(size: number): Blob {
  const bytes = new Uint8Array(size)
  const cryptoApi = globalThis.crypto
  if (cryptoApi && typeof cryptoApi.getRandomValues === 'function') {
    cryptoApi.getRandomValues(bytes)
  } else {
    for (let index = 0; index < bytes.length; index += 1) bytes[index] = (index * 31 + 7) & 0xff
  }
  return new Blob([bytes], { type: 'application/octet-stream' })
}