/**
 * The measurement loop, driven by a stream the test owns.
 *
 * A fake reader and a fake clock are the whole surface: what is pinned is the contract the panel
 * relies on — one request per thread, a cap that stops the run, a failure streak that gives up, and a
 * stop that reports what actually arrived.
 */
import { describe, expect, it, vi } from 'vitest'
import { CLIENT_HEADER } from '@shared/constants'
import { createSpeedEngine, type SpeedEngineDeps, type SpeedEngineOutcome, type SpeedEngineSample } from './speed-engine'
import type { StopReason } from '@shared/tools/network-panel/types'

function endlessResponse(chunkBytes: number, limit = 400): Response {
  let produced = 0
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (produced >= limit) {
        controller.close()
        return
      }
      produced += 1
      controller.enqueue(new Uint8Array(chunkBytes))
    },
  })
  return new Response(body, { status: 200, headers: { 'Content-Type': 'application/octet-stream' } })
}

function harness(
  fetchImpl: typeof fetch,
  now: () => number,
  sleep: (ms: number) => Promise<void> = async () => {},
  extra: Partial<SpeedEngineDeps> = {},
) {
  const stops: Array<{ reason: StopReason; outcome: SpeedEngineOutcome }> = []
  const samples: SpeedEngineSample[] = []
  const errors: string[] = []
  const buildUrl = vi.fn((thread: number, nonce: number) => `/api/tools/network-panel/download?t=${thread}&n=${nonce}`)
  const engine = createSpeedEngine({
    fetchImpl,
    buildUrl,
    now,
    sleep,
    onProgress: () => {},
    onSample: (sample) => samples.push(sample),
    onStop: (outcome, reason) => stops.push({ reason, outcome }),
    onError: (error) => errors.push(error),
    ...extra,
  })
  return { engine, stops, samples, errors, buildUrl }
}

describe('speed engine', () => {
  it('stops itself at the data ceiling and reports the bytes it counted', async () => {
    const { engine, stops } = harness(
      (async () => endlessResponse(64)) as typeof fetch,
      () => 0,
    )
    engine.start({ threads: 1, maxBytes: 128, maxSpeedBps: 0 })
    await vi.waitFor(() => expect(stops).toHaveLength(1), { timeout: 2_000 })
    expect(stops[0]).toMatchObject({ reason: 'data_cap' })
    expect(stops[0]!.outcome.bytesUsed).toBeGreaterThanOrEqual(128)
    expect(engine.isRunning()).toBe(false)
  })

  it('raises a thread count while running and asks it for its own stream', async () => {
    const { engine, buildUrl } = harness(
      (async () => endlessResponse(8)) as typeof fetch,
      () => 0,
    )
    engine.start({ threads: 1, maxBytes: 0, maxSpeedBps: 0 })
    engine.updateThreads(2)
    await vi.waitFor(() => expect(buildUrl.mock.calls.some(([, nonce]) => nonce >= 1)).toBe(true), { timeout: 2_000 })
    const threads = buildUrl.mock.calls.map(([thread]) => thread)
    expect(threads).toContain(1)
    engine.stop('manual')
  })

  it('ends a manual stop with the elapsed time it measured', async () => {
    let clock = 1_000
    const { engine, stops } = harness(
      (async () => endlessResponse(64)) as typeof fetch,
      () => (clock += 500),
    )
    engine.start({ threads: 1, maxBytes: 0, maxSpeedBps: 0 })
    engine.stop('manual')
    expect(stops).toHaveLength(1)
    expect(stops[0]!.reason).toBe('manual')
    expect(stops[0]!.outcome.durationMs).toBeGreaterThan(0)
    expect(engine.isRunning()).toBe(false)
  })

  it('gives up after attempts keep failing and no bytes have arrived', async () => {
    let clock = 0
    const { engine, stops, errors } = harness(
      (async () => new Response(null, { status: 503 })) as typeof fetch,
      () => clock,
      async (ms) => { clock += ms },
    )
    engine.start({ threads: 1, maxBytes: 0, maxSpeedBps: 0 })
    await vi.waitFor(() => expect(stops).toHaveLength(1), { timeout: 3_000 })
    expect(stops[0]!.reason).toBe('failed')
    expect(errors).toEqual(['http_error'])
    expect(clock).toBeGreaterThanOrEqual(5_000)
  })

  it('retries a transient failure without surfacing an error or stopping', async () => {
    let calls = 0
    const { engine, stops, errors } = harness(
      (async () => {
        calls += 1
        if (calls <= 2) throw new TypeError('connection reset')
        return endlessResponse(64)
      }) as typeof fetch,
      () => 0,
    )
    engine.start({ threads: 1, maxBytes: 256, maxSpeedBps: 0 })
    await vi.waitFor(() => expect(stops).toHaveLength(1), { timeout: 2_000 })
    expect(stops[0]!.reason).toBe('data_cap')
    expect(errors).toEqual([])
  })

  it('does not count the aborts a manual stop performs', async () => {
    const { engine, stops, errors } = harness(
      (async () => endlessResponse(64)) as typeof fetch,
      () => 0,
    )
    engine.start({ threads: 2, maxBytes: 0, maxSpeedBps: 0 })
    await vi.waitFor(() => expect(engine.isRunning()).toBe(true), { timeout: 1_000 })
    engine.stop('manual')
    expect(stops[0]!.reason).toBe('manual')
    expect(errors).toEqual([])
  })

  it('does not turn a burst of failed threads into a failed run while bytes keep arriving', async () => {
    let failures = 0
    const { engine, stops, errors } = harness(
      (async (input: RequestInfo | URL) => {
        // Yield to the timer queue so the test runner can observe the loop.
        await new Promise((resolve) => setTimeout(resolve, 0))
        if (String(input).includes('t=1')) {
          failures += 1
          throw new TypeError('connection reset')
        }
        return endlessResponse(64)
      }) as typeof fetch,
      () => 0,
    )
    engine.start({ threads: 2, maxBytes: 0, maxSpeedBps: 0 })
    await vi.waitFor(() => expect(failures).toBeGreaterThanOrEqual(8), { timeout: 2_000 })
    expect(engine.isRunning()).toBe(true)
    expect(errors).toEqual([])
    engine.stop('manual')
    await vi.waitFor(() => expect(stops).toHaveLength(1), { timeout: 1_000 })
    expect(stops[0]!.reason).toBe('manual')
  })

  it('holds the counted bytes under the bandwidth ceiling', async () => {
    let clock = 0
    const { engine, stops } = harness(
      (async () => endlessResponse(64 * 1024)) as typeof fetch,
      () => clock,
      async (ms) => { clock += ms },
    )
    engine.start({ threads: 2, maxBytes: 400_000, maxSpeedBps: 32_000 })
    await vi.waitFor(() => expect(stops).toHaveLength(1), { timeout: 3_000 })
    const outcome = stops[0]!.outcome
    const average = (outcome.bytesUsed / Math.max(1, outcome.durationMs)) * 1000
    expect(average).toBeLessThanOrEqual(32_000 * 1.05)
    expect(outcome.bytesUsed).toBeGreaterThanOrEqual(400_000)
  })

  it('treats a stream with no body as a failure rather than a zero-byte success', async () => {
    let clock = 0
    const { engine, stops, errors } = harness(
      (async () => new Response(null, { status: 204 })) as typeof fetch,
      () => clock,
      async (ms) => { clock += ms },
    )
    engine.start({ threads: 1, maxBytes: 0, maxSpeedBps: 0 })
    await vi.waitFor(() => expect(stops).toHaveLength(1), { timeout: 3_000 })
    expect(stops[0]!.reason).toBe('failed')
    expect(errors).toEqual(['empty_response'])
    expect(engine.isRunning()).toBe(false)
  })

  it('stamps chart samples with the wall clock, not the monotonic one', async () => {
    const wall = 1_700_000_000_000
    const { engine, samples } = harness(
      (async () => {
        // Yield to the macrotask queue so the sampling interval can fire between responses.
        await new Promise((resolve) => setTimeout(resolve, 0))
        return endlessResponse(64)
      }) as typeof fetch,
      () => 0,
      async () => {},
      { wallNow: () => wall },
    )
    engine.start({ threads: 1, maxBytes: 0, maxSpeedBps: 0 })
    await vi.waitFor(() => expect(samples.length).toBeGreaterThan(0), { timeout: 2_500 })
    engine.stop('manual')
    const lastSeries = samples[samples.length - 1]!.series
    expect(lastSeries.length).toBeGreaterThan(0)
    expect(lastSeries[lastSeries.length - 1]!.t).toBe(wall / 1000)
  })

  it('stops itself when the configured duration is reached', async () => {
    const { engine, stops } = harness(
      (async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
        return endlessResponse(64)
      }) as typeof fetch,
      () => 0,
    )
    engine.start({ threads: 1, maxBytes: 0, maxSpeedBps: 0, maxDurationMs: 30 })
    await vi.waitFor(() => expect(stops).toHaveLength(1), { timeout: 2_000 })
    expect(stops[0]!.reason).toBe('duration')
    expect(engine.isRunning()).toBe(false)
  })

  it('retires removed threads immediately and starts only the added ones', async () => {
    const { engine, buildUrl } = harness(
      (async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
        return endlessResponse(8)
      }) as typeof fetch,
      () => 0,
    )
    engine.start({ threads: 3, maxBytes: 0, maxSpeedBps: 0 })
    await vi.waitFor(() => expect(buildUrl.mock.calls.some(([thread]) => thread === 2)).toBe(true), { timeout: 2_000 })
    engine.updateThreads(1)
    await new Promise((resolve) => setTimeout(resolve, 30))
    const callsForRetired = buildUrl.mock.calls.filter(([thread]) => thread >= 1).length
    const threadTwoBefore = buildUrl.mock.calls.filter(([thread]) => thread === 2).length
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(buildUrl.mock.calls.filter(([thread]) => thread >= 1)).toHaveLength(callsForRetired)
    engine.updateThreads(3)
    await vi.waitFor(
      () => expect(buildUrl.mock.calls.filter(([thread]) => thread === 2).length).toBeGreaterThan(threadTwoBefore),
      { timeout: 2_000 },
    )
    engine.stop('manual')
  })

  it('uploads reusable chunks to the upload endpoint and counts the sent bytes', async () => {
    const chunkBytes = 64 * 1024
    const calls: Array<{ url: string; init?: RequestInit }> = []
    const uploadFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init })
      return new Response(JSON.stringify({ data: { received: chunkBytes } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }) as unknown as typeof fetch
    const { engine, stops } = harness(
      uploadFetch,
      () => 0,
      async () => {},
      { createUploadBody: () => new Blob([new Uint8Array(chunkBytes)]) },
    )
    engine.start({
      threads: 1,
      maxBytes: chunkBytes * 3,
      maxSpeedBps: 0,
      direction: 'upload',
      uploadChunkBytes: chunkBytes,
    })
    await vi.waitFor(() => expect(stops).toHaveLength(1), { timeout: 2_000 })
    expect(stops[0]).toMatchObject({ reason: 'data_cap' })
    expect(stops[0]!.outcome.bytesUsed).toBe(chunkBytes * 3)
    expect(stops[0]!.outcome.requests).toBeGreaterThanOrEqual(3)
    expect(stops[0]!.outcome.failedRequests).toBe(0)
    expect(calls[0]!.url).toContain('/api/tools/network-panel/upload')
    expect(calls[0]!.init?.method).toBe('POST')
    expect((calls[0]!.init?.headers as Record<string, string>)[CLIENT_HEADER]).toBe('1')
    expect((calls[0]!.init?.body as Blob).size).toBe(chunkBytes)
  })

  it('counts failed requests in the outcome', async () => {
    let calls = 0
    const { engine, stops } = harness(
      (async () => {
        calls += 1
        if (calls <= 2) throw new TypeError('connection reset')
        return endlessResponse(64)
      }) as typeof fetch,
      () => 0,
    )
    engine.start({ threads: 1, maxBytes: 256, maxSpeedBps: 0 })
    await vi.waitFor(() => expect(stops).toHaveLength(1), { timeout: 2_000 })
    expect(stops[0]!.outcome.failedRequests).toBe(2)
    expect(stops[0]!.outcome.requests).toBeGreaterThanOrEqual(3)
  })
})
