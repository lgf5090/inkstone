// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChatStreamEvent } from '@shared/assistant'
import { streamAssistantTurn } from './stream'

afterEach(() => {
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
