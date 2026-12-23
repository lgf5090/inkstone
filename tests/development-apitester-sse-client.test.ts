// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defaultRequest } from '../src/shared/development/api-tester/state'
import { executeRequest } from '../src/client/features/development/api-tester/lib/relay-client'

function ndjson(frames: unknown[], chunks: number[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  const bytes = encoder.encode(frames.map((frame) => `${JSON.stringify(frame)}\n`).join(''))
  return new ReadableStream<Uint8Array>({
    start(controller) {
      let offset = 0
      for (const size of chunks) {
        controller.enqueue(bytes.slice(offset, offset + size))
        offset += size
      }
      if (offset < bytes.length) controller.enqueue(bytes.slice(offset))
      controller.close()
    },
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('client SSE streaming', () => {
  it('uses the stream relay when Accept asks for text/event-stream and reports partial bodies', async () => {
    const meta = {
      status: 200,
      statusText: 'OK',
      headers: [{ key: 'content-type', value: 'text/event-stream' }],
      contentType: 'text/event-stream',
      sizeBytes: 0,
      durationMs: 10,
      body: null,
      bodyB64: null,
      redirected: false,
      url: 'https://api.example.com/events',
      cookies: [],
      timing: { ttfbMs: 10, downloadMs: 0, totalMs: 10 },
    }
    const body = ndjson([
      { type: 'meta', response: meta },
      { type: 'chunk', text: 'data: a\n\n', sizeBytes: 9 },
      { type: 'chunk', text: 'data: b\n\n', sizeBytes: 18 },
      { type: 'end', sizeBytes: 18, durationMs: 40, timing: { ttfbMs: 10, downloadMs: 30, totalMs: 40 } },
    ], [7, 13, 17, 11, 9])
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(body, {
      headers: { 'content-type': 'application/x-ndjson' },
    }))
    vi.stubGlobal('fetch', fetchMock)
    const partials: string[] = []
    const config = {
      ...defaultRequest(),
      url: 'https://api.example.com/events',
      headers: [{ id: 'h', key: 'Accept', value: 'text/event-stream', enabled: true }],
    }
    const result = await executeRequest(config, {
      variables: [],
      followRedirects: true,
      timeoutMs: 5000,
      kind: 'rest',
      onStream: (partial) => {
        expect(partial.streaming).toBe(true)
        partials.push(partial.body)
      },
    })
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/development/api-tester/proxy/stream')
    expect(partials).toEqual(['', 'data: a\n\n', 'data: a\n\ndata: b\n\n'])
    expect(result.body).toBe('data: a\n\ndata: b\n\n')
    expect(result.sizeBytes).toBe(18)
    expect(result.timing?.totalMs).toBe(40)
    expect(result.streaming).toBeUndefined()
  })

  })