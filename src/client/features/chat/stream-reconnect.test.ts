// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChatStreamEvent } from '@shared/assistant'
import { StreamDisconnectedError, streamAssistantTurn } from './stream'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('assistant stream reconnect', () => {
  it('resumes from the persisted event id after the live stream breaks', async () => {
    const encoder = new TextEncoder()
    const start: ChatStreamEvent = { type: 'start', conversationId: 'c1', runToken: 42, runId: 42 }
    const requests: { url: string, cursor: string | null }[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input)
      requests.push({ url, cursor: new Headers(init?.headers).get('Last-Event-ID') })
      if (init?.method === 'POST') {
        let sent = false
        return new Response(new ReadableStream<Uint8Array>({
          pull(controller) {
            if (!sent) {
              sent = true
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(start)}\nid: 1\n\n`))
            } else {
              controller.error(new Error('connection lost'))
            }
          },
        }), { headers: { 'content-type': 'text/event-stream' } })
      }
      return new Response(JSON.stringify({
        events: [
          { seq: 2, event: { type: 'text', delta: 'resumed' } },
          { seq: 3, event: { type: 'done', finalMessage: { id: 'a1' } } },
        ],
        done: true,
      }), { headers: { 'content-type': 'application/json' } })
    }))
    const events: ChatStreamEvent[] = []

    await streamAssistantTurn({ conversationId: 'c1', message: 'hello' }, (event) => events.push(event), new AbortController().signal)

    expect(events.map((event) => event.type)).toEqual(['start', 'text', 'done'])
    expect(requests[1]).toEqual({ url: '/api/assistant/chat/runs/c1/42/events', cursor: '1' })
  })

  it('replays when the live stream closes without a terminal event', async () => {
    const encoder = new TextEncoder()
    const start: ChatStreamEvent = { type: 'start', conversationId: 'c1', runToken: 42, runId: 42 }
    const requests: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input)
      requests.push(url)
      if (init?.method === 'POST') {
        let sent = false
        return new Response(new ReadableStream<Uint8Array>({
          pull(controller) {
            if (!sent) {
              sent = true
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(start)}\nid: 1\n\n`))
            } else {
              controller.close()
            }
          },
        }), { headers: { 'content-type': 'text/event-stream' } })
      }
      return new Response(JSON.stringify({
        events: [
          { seq: 2, event: { type: 'text', delta: 'resumed' } },
          { seq: 3, event: { type: 'done', finalMessage: { id: 'a1' } } },
        ],
        done: true,
      }), { headers: { 'content-type': 'application/json' } })
    }))
    const events: ChatStreamEvent[] = []

    await streamAssistantTurn({ conversationId: 'c1', message: 'hello' }, (event) => events.push(event), new AbortController().signal)

    expect(events.map((event) => event.type)).toEqual(['start', 'text', 'done'])
    expect(requests[1]).toBe('/api/assistant/chat/runs/c1/42/events')
  })

  it('settles when replay returns the run error', async () => {
    const encoder = new TextEncoder()
    const start: ChatStreamEvent = { type: 'start', conversationId: 'c1', runToken: 42, runId: 42 }
    const requests: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input)
      requests.push(url)
      if (init?.method === 'POST') {
        let sent = false
        return new Response(new ReadableStream<Uint8Array>({
          pull(controller) {
            if (!sent) {
              sent = true
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(start)}\nid: 1\n\n`))
            } else {
              controller.error(new Error('connection lost'))
            }
          },
        }), { headers: { 'content-type': 'text/event-stream' } })
      }
      return new Response(JSON.stringify({
        events: [{ seq: 2, event: { type: 'error', error: 'provider failed' } }],
        done: true,
      }), { headers: { 'content-type': 'application/json' } })
    }))
    const events: ChatStreamEvent[] = []

    await streamAssistantTurn({ conversationId: 'c1', message: 'hello' }, (event) => events.push(event), new AbortController().signal)

    expect(events.map((event) => event.type)).toEqual(['start', 'error'])
    expect(requests).toHaveLength(2)
  })
})

/** A live stream that sent its start frame and then broke, leaving the turn to replay. */
function brokenLiveStream(): Response {
  const encoder = new TextEncoder()
  const start: ChatStreamEvent = { type: 'start', conversationId: 'c1', runToken: 42, runId: 42 }
  let sent = false
  return new Response(new ReadableStream<Uint8Array>({
    pull(controller) {
      if (!sent) {
        sent = true
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(start)}\nid: 1\n\n`))
      } else {
        controller.error(new Error('connection lost'))
      }
    },
  }), { headers: { 'content-type': 'text/event-stream' } })
}

describe('assistant stream replay bounds', () => {
  it('gives up after a bounded number of failed attempts and backs off between them', async () => {
    vi.useFakeTimers()
    const attempts: number[] = []
    vi.stubGlobal('fetch', vi.fn(async (_input: string | URL, init?: RequestInit) => {
      if (init?.method === 'POST') return brokenLiveStream()
      attempts.push(Date.now())
      throw new TypeError('Failed to fetch')
    }))
    const events: ChatStreamEvent[] = []
    const settling = streamAssistantTurn({ conversationId: 'c1', message: 'hello' }, (event) => events.push(event), new AbortController().signal)
    const outcome = settling.then(() => null, (error: unknown) => error)
    for (let step = 0; step < 20; step += 1) await vi.advanceTimersByTimeAsync(5_000)
    const failure = await outcome

    expect(failure).toBeInstanceOf(StreamDisconnectedError)
    expect(attempts, 'the replay did not stop at its failure budget').toHaveLength(10)
    const gaps = attempts.slice(1).map((at, index) => at - attempts[index]!)
    expect(gaps.slice(0, 5), 'the replay did not back off while the network was down').toEqual([500, 1_000, 2_000, 4_000, 5_000])
    expect(gaps[5], 'the backoff did not stay capped').toBe(5_000)
    expect(events.map((event) => event.type), 'a failed replay must not invent a terminal frame').toEqual(['start'])
  })

  it('ends the turn at the deadline when the run never reports a terminal frame', async () => {
    vi.useFakeTimers()
    let polls = 0
    vi.stubGlobal('fetch', vi.fn(async (_input: string | URL, init?: RequestInit) => {
      if (init?.method === 'POST') return brokenLiveStream()
      polls += 1
      return new Response(JSON.stringify({ events: [], done: false }), { headers: { 'content-type': 'application/json' } })
    }))
    const events: ChatStreamEvent[] = []
    const settling = streamAssistantTurn({ conversationId: 'c1', message: 'hello' }, (event) => events.push(event), new AbortController().signal)
    const outcome = settling.then(() => null, (error: unknown) => error)
    for (let step = 0; step < 45; step += 1) await vi.advanceTimersByTimeAsync(5_000)
    const failure = await outcome

    expect(failure).toBeInstanceOf(StreamDisconnectedError)
    // 3 minutes at the 500ms poll pace: the replay kept asking, and then stopped on its own.
    expect(polls).toBeGreaterThanOrEqual(300)
    expect(polls).toBeLessThanOrEqual(400)
  })

  it('cancels the reader and falls into replay when a single frame never ends', async () => {
    const encoder = new TextEncoder()
    const start: ChatStreamEvent = { type: 'start', conversationId: 'c1', runToken: 42, runId: 42 }
    let cancelled = false
    vi.stubGlobal('fetch', vi.fn(async (_input: string | URL, init?: RequestInit) => {
      if (init?.method === 'POST') {
        let sent = 0
        return new Response(new ReadableStream<Uint8Array>({
          pull(controller) {
            sent += 1
            if (sent === 1) controller.enqueue(encoder.encode(`data: ${JSON.stringify(start)}\nid: 1\n\n`))
            else controller.enqueue(encoder.encode('x'.repeat(4 * 1024 * 1024 + 1)))
          },
          cancel() {
            cancelled = true
          },
        }), { headers: { 'content-type': 'text/event-stream' } })
      }
      return new Response(JSON.stringify({
        events: [{ seq: 2, event: { type: 'text', delta: 'resumed after the cap' } }, { seq: 3, event: { type: 'done' } }],
        done: true,
      }), { headers: { 'content-type': 'application/json' } })
    }))
    const events: ChatStreamEvent[] = []

    await streamAssistantTurn({ conversationId: 'c1', message: 'hello' }, (event) => events.push(event), new AbortController().signal)

    expect(events.map((event) => event.type)).toEqual(['start', 'text', 'done'])
    expect(events[1]).toEqual({ type: 'text', delta: 'resumed after the cap' })
    expect(cancelled, 'the oversized frame left the reader open').toBe(true)
  })
})
