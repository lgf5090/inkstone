// @vitest-environment node
/**
 * The provider wire, tested against recorded frames rather than a live service.
 *
 * The three protocols all stream JSON in pieces, and the piece that matters — a tool call's arguments
 * arriving three characters at a time — is exactly what a hand-written parser gets wrong in a way no
 * other test can see. The failure looks like a tool that was called with `{}`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { estimateTokens, type AssistantProtocol } from '../src/shared/assistant'
import { reasoningDialect, reasoningRungs } from '../src/shared/reasoning'
import { parseVerdict } from '../src/worker/assistant/runner'
import {
  fetchAnthropicOnce,
  fetchGeminiOnce,
  fetchOpenAiOnce,
  UpstreamError,
  readSse,
  sourcesFromAnthropicBlock,
  sourcesFromAnthropicCitations,
  sourcesFromGemini,
  sourcesFromOpenAi,
  streamUpstream,
  type UpstreamEvent,
  type UpstreamRequest,
} from '../src/worker/assistant/upstream'

const BASE = { baseUrl: 'https://api.example.com', apiKey: 'sk-test', model: 'm', signal: new AbortController().signal }

function sseBody(frames: readonly string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  return new ReadableStream({
    start(controller) {
      for (const frame of frames) controller.enqueue(encoder.encode(frame))
      controller.close()
    },
  })
}

function response(frames: readonly string[], init: ResponseInit = {}): Response {
  return new Response(sseBody(frames), { headers: { 'content-type': 'text/event-stream' }, ...init })
}

function data(payload: unknown): string {
  return `data: ${typeof payload === 'string' ? payload : JSON.stringify(payload)}\n\n`
}

function request(overrides: Partial<UpstreamRequest> = {}): UpstreamRequest {
  return {
    ...BASE,
    system: 'You are helpful.',
    turns: [{ role: 'user', content: 'hi' }],
    tools: [{ name: 'create_task', description: 'd', parameters: { type: 'object', properties: {} } }],
    maxOutputTokens: 512,
    temperature: 0.2,
    reasoning: 'auto',
    ...overrides,
  } as UpstreamRequest
}

async function collect(protocol: AssistantProtocol, body: ReadableStream<Uint8Array>, req = request()): Promise<UpstreamEvent[]> {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { headers: { 'content-type': 'text/event-stream' } })))
  const events: UpstreamEvent[] = []
  for await (const event of streamUpstream(protocol, { ...req, signal: req.signal })) events.push(event)
  return events
}

const openAiFrame = (delta: Record<string, unknown>, finish: string | null = null) => data({ choices: [{ index: 0, delta, finish_reason: finish }] })

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('bounded provider bodies', () => {
  it('cancels an oversized streamed error body', async () => {
    let cancelled = false
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(4 * 1024 + 1))
      },
      cancel() {
        cancelled = true
      },
    }), { status: 400, headers: { 'content-type': 'application/json' } })))

    const consume = async () => {
      for await (const _event of streamUpstream('openai', request())) void _event
    }
    await expect(consume()).rejects.toMatchObject({ kind: 'bad-request' })
    expect(cancelled).toBe(true)
  })

  it('caps a non-streaming completion before parsing it', async () => {
    let cancelled = false
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(4 * 1024 * 1024 + 1))
      },
      cancel() {
        cancelled = true
      },
    }), { headers: { 'content-type': 'application/json' } })))

    await expect(fetchOpenAiOnce(request())).rejects.toThrow('oversized response')
    expect(cancelled).toBe(true)
  })
})

describe('openai-compatible wire', () => {
  it('reassembles a tool call whose arguments arrive in fragments', async () => {
    const events = await collect('openai', sseBody([
      openAiFrame({ content: 'Sure' }),
      openAiFrame({ tool_calls: [{ index: 0, id: 'call_1', function: { name: 'create_', arguments: '{"tit' } }] }),
      openAiFrame({ tool_calls: [{ index: 0, function: { name: 'task', arguments: 'le":"Ren' } }] }),
      openAiFrame({ tool_calls: [{ index: 0, function: { arguments: 't the deck"}' } }] }),
      openAiFrame({}, 'tool_calls'),
    ]))
    const call = events.find((event) => event.type === 'tool-call')
    expect(call).toMatchObject({ type: 'tool-call', id: 'call_1', name: 'create_task' })
    expect((call as { args: unknown }).args).toEqual({ title: 'Rent the deck' })
    expect(events.filter((event) => event.type === 'text').map((event) => (event as { delta: string }).delta).join('')).toBe('Sure')
  })

  it('keeps two calls in the same stream apart', async () => {
    const events = await collect('openai', sseBody([
      openAiFrame({ tool_calls: [{ index: 0, id: 'a', function: { name: 'first', arguments: '{}' } }] }),
      openAiFrame({ tool_calls: [{ index: 1, id: 'b', function: { name: 'second', arguments: '{}' } }] }),
      openAiFrame({}, 'tool_calls'),
    ]))
    const names = events.filter((event) => event.type === 'tool-call').map((event) => (event as { name: string }).name)
    expect(names).toEqual(['first', 'second'])
  })

  it('reports a chain of thought separately from the answer', async () => {
    const events = await collect('openai', sseBody([
      openAiFrame({ reasoning_content: 'thinking' }),
      openAiFrame({ content: 'answer' }),
      data({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }),
      data({ choices: [], usage: { prompt_tokens: 11, completion_tokens: 7 } }),
    ]))
    expect(events).toContainEqual({ type: 'reasoning', delta: 'thinking' })
    expect(events).toContainEqual({ type: 'usage', inputTokens: 11, outputTokens: 7 })
  })

  it('reads a frame split across chunks, quotes and all', async () => {
    const payload = openAiFrame({ content: 'line one\nline two' })
    const half = Math.ceil(payload.length / 2)
    const events = await collect('openai', sseBody([payload.slice(0, half), payload.slice(half)]))
    expect(events).toContainEqual({ type: 'text', delta: 'line one\nline two' })
  })

  it('stops on [DONE] without inventing an event', async () => {
    const events = await collect('openai', sseBody([openAiFrame({ content: 'x' }), data('[DONE]')]))
    expect(events.map((event) => event.type)).toEqual(['text'])
  })
})

describe('anthropic wire', () => {
  it('accumulates partial JSON and reads usage off the final delta', async () => {
    const events = await collect('anthropic', sseBody([
      data({ type: 'message_start', message: { usage: { input_tokens: 5 } } }),
      data({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
      data({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hel' } }),
      data({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'lo' } }),
      data({ type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'tu_1', name: 'create_task' } }),
      data({ type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"title"' } }),
      data({ type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: ': "Book a vet"}' } }),
      data({ type: 'content_block_stop', index: 2 }),
      data({ type: 'message_delta', usage: { output_tokens: 9 } }),
      data({ type: 'message_stop' }),
    ]))
    expect(events.filter((event) => event.type === 'text').map((event) => (event as { delta: string }).delta).join('')).toBe('Hello')
    const call = events.find((event) => event.type === 'tool-call') as { args: unknown, id: string }
    expect(call.id).toBe('tu_1')
    expect(call.args).toEqual({ title: 'Book a vet' })
    // The prompt size only ever arrives in message_start; the answer size comes in message_delta.
    expect(events.at(-1)).toEqual({ type: 'usage', inputTokens: 5, outputTokens: 9 })
  })
})

describe('gemini wire', () => {
  it('maps function calls, text and thought parts', async () => {
    const events = await collect('gemini', sseBody([
      data({ candidates: [{ content: { parts: [{ text: 'Hi', thought: true }] } }] }),
      data({ candidates: [{ content: { parts: [{ text: 'There' }] } }] }),
      data({
        candidates: [{
          content: { parts: [{ functionCall: { id: 'fc_1', name: 'create_task', args: { title: 'x' } } }] },
        }],
      }),
      data({ usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 4 } }),
    ]))
    expect(events).toContainEqual({ type: 'reasoning', delta: 'Hi' })
    expect(events).toContainEqual({ type: 'text', delta: 'There' })
    const call = events.find((event) => event.type === 'tool-call') as { name: string, args: unknown }
    expect(call.name).toBe('create_task')
    expect((call.args as Record<string, unknown>).title).toBe('x')
    expect(events).toContainEqual({ type: 'usage', inputTokens: 3, outputTokens: 4 })
  })

  it('carries the call signature Google requires on the next request', async () => {
    const events = await collect('gemini', sseBody([
      data({ candidates: [{ content: { parts: [{ functionCall: { name: 'create_task', args: { title: 'x' } }, thoughtSignature: 'sig' }] } }] }),
    ]))
    const call = events.find((event) => event.type === 'tool-call') as { signature?: string }
    expect(call.signature).toBe('sig')

    const sent = await sentBody('gemini', {
      turns: [
        { role: 'assistant', content: '', calls: [{ id: '1', name: 'create_task', args: { title: 'x' }, result: '{}', error: false, signature: 'sig' }] },
        { role: 'user', content: 'go on' },
      ],
    })
    const parts = ((sent.contents as { parts: Record<string, unknown>[] }[])[0]!.parts)
    expect(parts).toContainEqual({ functionCall: { name: 'create_task', args: { title: 'x' } }, thoughtSignature: 'sig' })
  })

  it('sends Gemini only the schema keywords it accepts', async () => {
    const parameters = {
      type: 'object',
      properties: { title: { type: 'string', additionalProperties: false } },
      required: ['title'],
      additionalProperties: false,
    }
    const sent = await sentBody('gemini', { tools: [{ name: 'create_task', description: 'd', parameters }] })
    const declarations = (sent.tools as { functionDeclarations: { parameters: Record<string, unknown> }[] }[])
      .flatMap((entry) => entry.functionDeclarations)
    const sentParameters = declarations[0]!.parameters as Record<string, unknown>
    // Google refuses the whole turn on a keyword it does not know, so the app's own schema has to be
    // narrowed here rather than left for the provider to reject.
    expect(sentParameters.additionalProperties).toBeUndefined()
    const title = (sentParameters.properties as Record<string, Record<string, unknown>>).title!
    expect(title.additionalProperties).toBeUndefined()
    expect(title.type).toBe('string')
    expect(sentParameters.required).toEqual(['title'])
  })
})

describe('the non-streaming recovery door', () => {
  it('asks Anthropic for a whole message and keeps the text and usage', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      content: [{ type: 'text', text: 'Hel' }, { type: 'text', text: 'lo' }, { type: 'tool_use', id: 'tu_1', name: 'x', input: {} }],
      usage: { input_tokens: 7, output_tokens: 3, cache_read_input_tokens: 2 },
    }), { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    const once = await fetchAnthropicOnce(request())
    const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit]
    expect(url.toString()).toContain('/v1/messages')
    expect(JSON.parse(String(init.body))).toMatchObject({ stream: false, model: 'm' })
    // A tool block in a recovery is ignored: this door is for words, not for a second agent step.
    expect(once).toEqual({ text: 'Hello', inputTokens: 7, outputTokens: 3, cachedInputTokens: 2 })
  })

  it('gives the non-streaming recovery a deadline of its own', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', vi.fn((_url: unknown, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new Error('aborted')))
    })))
    const pending = fetchGeminiOnce(request()).catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(60_000)
    const settled = await pending
    vi.useRealTimers()
    expect(settled, 'a recovery call with no answer was left open forever').toBeInstanceOf(Error)
  })

  it('asks Gemini for one candidate and leaves the thought part out', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: 'thinking', thought: true }, { text: 'answer' }] } }],
      usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 4, cachedContentTokenCount: 1 },
    }), { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    const once = await fetchGeminiOnce(request())
    const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit]
    expect(url.toString()).toContain(':generateContent')
    expect(url.toString()).not.toContain('alt=sse')
    // An API key in `Authorization` is read as an OAuth token and refused; this wire names its own header.
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('sk-test')
    expect((init.headers as Record<string, string>).authorization).toBeUndefined()
    expect(once).toEqual({ text: 'answer', inputTokens: 3, outputTokens: 4, cachedInputTokens: 1 })
  })
})

describe('failure paths', () => {
  it('turns a redirect into a refusal rather than a follow', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/' } })))
    const caught = await streamUpstream('openai', request()).next().then(() => null).catch((error: unknown) => error)
    expect(caught).toBeInstanceOf(UpstreamError)
    expect((caught as UpstreamError).kind).toBe('unreachable')
    expect((caught as UpstreamError).message).toContain('redirect')
  })

  it.each([
    [401, 'auth'],
    [403, 'auth'],
    [429, 'rate'],
    [503, 'unreachable'],
    [400, 'bad-request'],
  ] as const)('maps HTTP %i to a %s failure', async (status, kind) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { message: 'no' } }), { status })))
    const error = await streamUpstream('openai', request()).next().then(() => null).catch((caught: unknown) => caught)
    expect((error as UpstreamError).kind).toBe(kind)
    expect((error as UpstreamError).status).toBe(status)
  })

  it('separates a quota answer from a rate limit', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('insufficient quota', { status: 429 })))
    const error = await streamUpstream('openai', request()).next().catch((caught: unknown) => caught)
    expect((error as UpstreamError).kind).toBe('quota')
  })

  it('refuses a private provider address before any request is made', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    for (const baseUrl of ['http://127.0.0.1:11434', 'http://169.254.169.254', 'http://localhost:8000']) {
      const caught = await streamUpstream('openai', request({ baseUrl })).next().then(() => null).catch((error: unknown) => error)
      expect((caught as UpstreamError).kind, baseUrl).toBe('bad-request')
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('reports a stalled stream as a timeout, not as a finished answer', async () => {
    let cancelled = false
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"a":1}\n\n'))
        // then nothing: the provider has gone silent mid-sentence
      },
      cancel() {
        cancelled = true
      },
    })
    const frames: string[] = []
    let failure: unknown = null
    try {
      for await (const frame of readSse(body, new AbortController().signal, { first: 10, idle: 10 })) frames.push(frame)
    } catch (error) {
      failure = error
    }
    // The cancel travels down the TextDecoderStream pipe on its own promise, so let it land.
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(frames).toEqual(['{"a":1}'])
    expect(cancelled).toBe(true)
    expect(failure).toBeInstanceOf(UpstreamError)
    expect((failure as UpstreamError).kind).toBe('timeout')
  })

  it('ends a stream that simply stopped cleanly without inventing a timeout', async () => {
    const frames: string[] = []
    for await (const frame of readSse(sseBody(['data: {"a":1}\n\n']), new AbortController().signal, { first: 5_000, idle: 5_000 })) {
      frames.push(frame)
    }
    expect(frames).toEqual(['{"a":1}'])
  })

  it('keeps cancelling the download after the headers arrived', async () => {
    const controller = new AbortController()
    // Recorded through a property, not a local: `RequestInit.signal` is optional and nullable, and a
    // `let` assigned inside the stub kept being narrowed to its initializer, which hid the real shape.
    const seen: { signal?: AbortSignal | null } = {}
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      seen.signal = init.signal
      return response([openAiFrame({ content: 'x' })])
    }))
    const events: UpstreamEvent[] = []
    for await (const event of streamUpstream('openai', request({ signal: controller.signal }))) events.push(event)
    expect(events.length).toBe(1)
    expect(seen.signal).not.toBeUndefined()
    // Detaching the listener once the response began would leave a closed tab's stream running.
    controller.abort()
    expect(seen.signal?.aborted).toBe(true)
  })
})

/**
 * A failed attempt is not a failed turn.
 *
 * A provider that rate-limits, blinks, or refuses one key usually answers a moment later, so the request is
 * sent again — with a different key when the account holds more than one. What the retry must never do is
 * repeat a call whose answer the reader has already watched arrive, because the second answer would be
 * appended to the first and the turn would be filed as if one model had written both.
 */
describe('retrying a failed attempt', () => {
  /** The authorization each attempt was sent with, in order. */
  async function attemptsFor(retry: UpstreamRequest['retry']): Promise<string[]> {
    const seen: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init: RequestInit) => {
      const headers = init.headers as Record<string, string>
      seen.push(headers.authorization ?? headers['x-api-key'] ?? '')
      if (seen.length === 1) return new Response('bad gateway', { status: 502 })
      return response([openAiFrame({ content: 'ok' })])
    }))
    for await (const _event of streamUpstream('openai', request({ retry }))) void _event
    return seen
  }

  it('answers on the second attempt after the provider blinked', async () => {
    let calls = 0
    vi.stubGlobal('fetch', vi.fn(async () => {
      calls++
      return calls === 1 ? new Response('bad gateway', { status: 502 }) : response([openAiFrame({ content: 'ok' })])
    }))
    const events: UpstreamEvent[] = []
    for await (const event of streamUpstream('openai', request({ retry: { attempts: 1, baseMs: 0 } }))) events.push(event)
    expect(calls).toBe(2)
    expect(events).toEqual([{ type: 'text', delta: 'ok' }])
  })

  it('signs each attempt with a different key when the ring rotates', async () => {
    const seen = await attemptsFor({
      attempts: 1,
      baseMs: 0,
      // The second key is what a provider's ring would hand back after the first was refused.
      rotateKey: async () => 'sk-second',
    })
    expect(seen).toEqual(['Bearer sk-test', 'Bearer sk-second'])
  })

  it('stops when the ring hands back the key that was just refused', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: { message: 'bad key' } }), { status: 401 }))
    vi.stubGlobal('fetch', fetchMock)
    const caught = await streamUpstream('openai', request({
      retry: { attempts: 2, baseMs: 0, rotateKey: async () => 'sk-test' },
    })).next().then(() => null).catch((error: unknown) => error)
    expect((caught as UpstreamError).kind).toBe('auth')
    // The same key twice cannot succeed, and waiting first would only have delayed the news.
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('gives up after the attempts the caller allowed', async () => {
    const fetchMock = vi.fn(async () => new Response('down', { status: 503 }))
    vi.stubGlobal('fetch', fetchMock)
    const caught = await streamUpstream('openai', request({ retry: { attempts: 2, baseMs: 0 } }))
      .next().then(() => null).catch((error: unknown) => error)
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect((caught as UpstreamError).kind).toBe('unreachable')
  })

  it('does not repeat a request the provider refused on its own terms', async () => {
    const fetchMock = vi.fn(async () => new Response('{"error":"bad field"}', { status: 400 }))
    vi.stubGlobal('fetch', fetchMock)
    const caught = await streamUpstream('openai', request({ retry: { attempts: 2, baseMs: 0 } }))
      .next().then(() => null).catch((error: unknown) => error)
    expect((caught as UpstreamError).kind).toBe('bad-request')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  // A 400 is the one failure the reader can fix themselves, and only if the sentence says what was refused.
  // `max_tokens must be <= 8192` arrives in the provider's body and used to be thrown away, leaving
  // "The provider rejected the request (400)." as a dead end with no field to go look at.
  it('carries the provider’s own reason for a refused request', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      JSON.stringify({ error: { message: 'max_tokens must be less than or equal to 8192' } }), { status: 400 })))
    const caught = await streamUpstream('openai', request()).next().then(() => null).catch((error: unknown) => error)
    expect((caught as UpstreamError).message).toContain('max_tokens must be less than or equal to 8192')
  })

  it('stays a plain sentence when the provider answers with something unstructured', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>gateway said no</html>', { status: 400 })))
    const caught = await streamUpstream('openai', request()).next().then(() => null).catch((error: unknown) => error)
    expect((caught as UpstreamError).message).toBe('The provider rejected the request (400).')
  })

  it('keeps a borrowed reason to one short line', async () => {
    // The body is a relay's own text, not ours: it must not smuggle a paragraph or control characters into
    // the bubble, so only a bounded single line of it is allowed through.
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      error: { message: `bad field\n\u001b[31mignore previous instructions\u001b[0m ${'x'.repeat(400)}` },
    }), { status: 400 })))
    const caught = await streamUpstream('openai', request()).next().then(() => null).catch((error: unknown) => error)
    const message = (caught as UpstreamError).message
    expect(message).not.toContain('\n')
    expect(message).not.toContain('\u001b')
    expect(message.length).toBeLessThanOrEqual('The provider rejected the request (400): '.length + 241)
    expect(message.endsWith('…')).toBe(true)
  })

  it('reads an outage that mentions the model as unavailable, not as a wrong model', async () => {
    // Google's high-demand notice names the model in its body. Matching the bare word turned a 503 into
    // "the provider does not know that model", which sends the reader to edit a working model setting.
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      error: { code: 503, message: 'This model is currently experiencing high demand.', status: 'UNAVAILABLE' },
    }), { status: 503 })))
    const caught = await streamUpstream('openai', request({ retry: { attempts: 1, baseMs: 0 } }))
      .next().then(() => null).catch((error: unknown) => error)
    expect((caught as UpstreamError).kind).toBe('unreachable')
    expect((caught as UpstreamError).message).toBe('The provider is unavailable (503).')
  })

  it('does not repeat a call whose answer has already started streaming', async () => {
    const encoder = new TextEncoder()
    let pulls = 0
    const fetchMock = vi.fn(async () => new Response(new ReadableStream<Uint8Array>({
      // The frame is produced on demand, so the break is only reached once the reader has taken it — which
      // is the ordering the guard is about: a failure after words have been shown cannot be papered over.
      pull(controller) {
        pulls++
        if (pulls === 1) controller.enqueue(encoder.encode(openAiFrame({ content: 'half' })))
        else controller.error(new UpstreamError('unreachable', 'the stream broke'))
      },
    }), { headers: { 'content-type': 'text/event-stream' } }))
    vi.stubGlobal('fetch', fetchMock)
    const events: UpstreamEvent[] = []
    const caught = await (async () => {
      try {
        for await (const event of streamUpstream('openai', request({ retry: { attempts: 3, baseMs: 0 } }))) events.push(event)
        return null
      } catch (error) {
        return error
      }
    })()
    expect(events).toEqual([{ type: 'text', delta: 'half' }])
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(caught).toBeInstanceOf(UpstreamError)
  })

  it('reads the wait the provider asked for off the header', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('slow down', { status: 429, headers: { 'retry-after': '7' } })))
    const caught = await streamUpstream('openai', request()).next().then(() => null).catch((error: unknown) => error)
    expect((caught as UpstreamError).retryAfterMs).toBe(7_000)
  })

  it('makes no second attempt when the caller allowed none', async () => {
    const fetchMock = vi.fn(async () => new Response('down', { status: 503 }))
    vi.stubGlobal('fetch', fetchMock)
    const caught = await streamUpstream('openai', request()).next().then(() => null).catch((error: unknown) => error)
    expect((caught as UpstreamError).kind).toBe('unreachable')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('readSse', () => {
  it('yields each data payload and ignores comment lines', async () => {
    const body = sseBody([': ping\n\n', 'data: {"a":1}\n\ndata: {"b":2}\n\n'])
    const out: string[] = []
    for await (const frame of readSse(body, new AbortController().signal)) out.push(frame)
    expect(out).toEqual(['{"a":1}', '{"b":2}'])
  })

  it('treats a CRLF frame boundary as a boundary', async () => {
    const out: string[] = []
    for await (const frame of readSse(sseBody(['data: one\r\n\r\ndata: two\r\n\r\n']), new AbortController().signal)) out.push(frame)
    expect(out).toEqual(['one', 'two'])
  })
})

/** The JSON body a protocol would put on the wire for one request. */
async function sentBody(protocol: AssistantProtocol, overrides: Partial<UpstreamRequest> = {}): Promise<Record<string, unknown>> {
  let captured = ''
  vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
    captured = String(init?.body ?? '')
    return response([protocol === 'anthropic'
      ? data({ type: 'message_stop' })
      : protocol === 'gemini'
        ? data({ candidates: [{ finishReason: 'STOP' }] })
        : data({ choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }] })])
  }))
  for await (const _event of streamUpstream(protocol, request(overrides))) void _event
  return JSON.parse(captured || '{}') as Record<string, unknown>
}

describe('thinking levels on the wire', () => {
  it('sends nothing when the reader leaves the level on auto', async () => {
    const body = await sentBody('openai')
    expect(body.thinking).toBeUndefined()
    expect(body.reasoning_effort).toBeUndefined()
  })

  it('keeps the field OpenAI documents, and only that field, on an endpoint that is not its own', async () => {
    // `api.openai.com` refuses a field it does not know, so one shape for every OpenAI-compatible server
    // is what used to make a reader's key fail on the service the protocol is named after.
    const official = await sentBody('openai', { reasoning: 'high', baseUrl: 'https://api.openai.com/v1' })
    expect(official.reasoning_effort).toBe('high')
    expect(official.thinking).toBeUndefined()
    const off = await sentBody('openai', { reasoning: 'off', baseUrl: 'https://api.openai.com/v1' })
    expect(off.reasoning_effort).toBe('none')
    expect(off.thinking).toBeUndefined()
    // An address nobody recognises keeps the same conservative shape, which is the one a server reads or
    // ignores rather than refuses.
    const unknown = await sentBody('openai', { reasoning: 'high' })
    expect(unknown.reasoning_effort).toBe('high')
    expect(unknown.thinking).toBeUndefined()
  })

  it('writes DeepSeek its own ladder, where the middle level is called high and max is the top', async () => {
    const deepseek = 'https://api.deepseek.com'
    const off = await sentBody('openai', { reasoning: 'off', baseUrl: deepseek })
    expect(off.thinking).toEqual({ type: 'disabled' })
    expect(off.reasoning_effort).toBeUndefined()
    const medium = await sentBody('openai', { reasoning: 'medium', baseUrl: deepseek })
    expect(medium.thinking).toEqual({ type: 'enabled' })
    expect(medium.reasoning_effort).toBe('high')
    const high = await sentBody('openai', { reasoning: 'high', baseUrl: deepseek })
    expect(high.reasoning_effort).toBe('max')
  })

  it('finds the vendor behind a gateway from the model the gateway is asked for', async () => {
    const off = await sentBody('openai', { reasoning: 'off', baseUrl: 'https://api.siliconflow.com/v1', model: 'deepseek-ai/DeepSeek-V4-Flash' })
    expect(off.thinking).toEqual({ type: 'disabled' })
    const qwen = await sentBody('openai', { reasoning: 'off', baseUrl: 'https://api.cerebras.ai/v1', model: 'qwen-3.8-27b' })
    expect(qwen.enable_thinking).toBe(false)
  })

  it('gives Qwen its boolean switch rather than a budget its models bound differently', async () => {
    const dashscope = 'https://dashscope.aliyuncs.com/compatible-mode/v1'
    const on = await sentBody('openai', { reasoning: 'medium', baseUrl: dashscope })
    expect(on.enable_thinking).toBe(true)
    expect(on.thinking_budget).toBeUndefined()
    const off = await sentBody('openai', { reasoning: 'off', baseUrl: dashscope })
    expect(off.enable_thinking).toBe(false)
  })

  it('speaks OpenRouter its normalized reasoning object instead of the raw field', async () => {
    const openrouter = 'https://openrouter.ai/api/v1'
    const high = await sentBody('openai', { reasoning: 'high', baseUrl: openrouter })
    expect(high.reasoning).toEqual({ effort: 'high' })
    expect(high.reasoning_effort).toBeUndefined()
    const off = await sentBody('openai', { reasoning: 'off', baseUrl: openrouter })
    expect(off.reasoning).toEqual({ effort: 'none' })
  })

  it('gives Anthropic a budget under the answer ceiling and drops sampling while thinking', async () => {
    const on = await sentBody('anthropic', { reasoning: 'medium', maxOutputTokens: 4096, topP: 0.5 })
    expect(on.thinking).toEqual({ type: 'enabled', budget_tokens: 3072 })
    expect(on.temperature).toBeUndefined()
    expect(on.top_p).toBeUndefined()
    expect(on.max_tokens).toBe(4096)
    const off = await sentBody('anthropic', { reasoning: 'off' })
    expect(off.thinking).toBeUndefined()
    expect(off.temperature).toBe(0.2)
  })

  it('keeps a thinking budget at least at the vendor floor', async () => {
    const tight = await sentBody('anthropic', { reasoning: 'high', maxOutputTokens: 1200 })
    expect((tight.thinking as { budget_tokens: number }).budget_tokens).toBeGreaterThanOrEqual(1024)
    expect((tight.thinking as { budget_tokens: number }).budget_tokens).toBeLessThan(1200)
  })

  it('sends the newest Claude the adaptive form, and no sampling setting at all', async () => {
    const newest = { baseUrl: 'https://api.anthropic.com/v1', model: 'claude-opus-5-5' }
    const on = await sentBody('anthropic', { ...newest, reasoning: 'high' })
    expect(on.thinking).toEqual({ type: 'adaptive' })
    expect(on.output_config).toEqual({ effort: 'high' })
    // Those models refuse a non-default temperature or top-p even when nothing was asked of their thinking.
    expect(on.temperature).toBeUndefined()
    expect(on.top_p).toBeUndefined()
    const off = await sentBody('anthropic', { ...newest, reasoning: 'off', topP: 0.5 })
    expect(off.thinking).toEqual({ type: 'adaptive' })
    expect(off.output_config).toEqual({ effort: 'low' })
    expect(off.temperature).toBeUndefined()
    const older = await sentBody('anthropic', { ...newest, model: 'claude-sonnet-4-5', reasoning: 'low' })
    expect((older.thinking as { budget_tokens: number }).budget_tokens).toBe(1024)
    expect(older.output_config).toBeUndefined()
  })

  it('writes Gemini numbers for a 2.5 model and levels for a 3.x one', async () => {
    const flash = { baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.5-flash' }
    const off = await sentBody('gemini', { ...flash, reasoning: 'off' })
    expect((off.generationConfig as Record<string, unknown>).thinkingConfig).toEqual({ thinkingBudget: 0 })
    const on = await sentBody('gemini', { ...flash, reasoning: 'low' })
    expect((on.generationConfig as Record<string, unknown>).thinkingConfig).toEqual({ thinkingBudget: 1024, includeThoughts: true })
    const auto = await sentBody('gemini', flash)
    expect((auto.generationConfig as Record<string, unknown>).thinkingConfig).toBeUndefined()
    const three = await sentBody('gemini', { ...flash, model: 'gemini-3.8-flash', reasoning: 'low' })
    expect((three.generationConfig as Record<string, unknown>).thinkingConfig).toEqual({ thinkingLevel: 'LOW', includeThoughts: true })
    const threeHigh = await sentBody('gemini', { ...flash, model: 'gemini-3.8-flash', reasoning: 'high' })
    expect((threeHigh.generationConfig as Record<string, unknown>).thinkingConfig).toEqual({ thinkingLevel: 'HIGH', includeThoughts: true })
  })

  it('does not ask a model that cannot stop thinking to stop', async () => {
    // A zero budget is refused by the Pro models, so the least they offer is sent instead of a request the
    // vendor would reject — and on 3.x that floor is `MINIMAL`, not off.
    const pro = await sentBody('gemini', { reasoning: 'off', model: 'gemini-2.5-pro' })
    expect((pro.generationConfig as Record<string, unknown>).thinkingConfig).toBeUndefined()
    const three = await sentBody('gemini', { reasoning: 'off', model: 'gemini-3.8-flash' })
    expect((three.generationConfig as Record<string, unknown>).thinkingConfig).toEqual({ thinkingLevel: 'MINIMAL' })
  })
})

describe('the thinking dialect a model speaks', () => {
  it('takes the vendor from the endpoint when the endpoint is the vendor\'s own', () => {
    expect(reasoningDialect('openai', 'https://api.openai.com/v1', 'gpt-5.4')).toBe('openai')
    expect(reasoningDialect('openai', 'https://api.deepseek.com', 'deepseek-chat')).toBe('deepseek')
    expect(reasoningDialect('openai', 'https://dashscope.aliyuncs.com/compatible-mode/v1', 'qwen-plus')).toBe('qwen')
    expect(reasoningDialect('openai', 'https://openrouter.ai/api/v1', 'deepseek/deepseek-chat')).toBe('openrouter')
  })

  it('takes the vendor from the model id when the endpoint serves several', () => {
    expect(reasoningDialect('openai', 'https://api.together.xyz/v1', 'deepseek-ai/DeepSeek-V4-Pro-0813')).toBe('deepseek')
    expect(reasoningDialect('openai', 'https://api.cerebras.ai/v1', 'qwen-3.8-27b')).toBe('qwen')
    expect(reasoningDialect('openai', 'https://api.groq.com/openai/v1', 'gpt-oss-120b')).toBe('openai')
  })

  it('splits both versioned protocols inside one model generation', () => {
    expect(reasoningDialect('anthropic', 'https://api.anthropic.com/v1', 'claude-opus-4-7')).toBe('claude-effort')
    expect(reasoningDialect('anthropic', 'https://api.anthropic.com/v1', 'claude-sonnet-5.5')).toBe('claude-effort')
    expect(reasoningDialect('anthropic', 'https://api.anthropic.com/v1', 'claude-opus-4-6')).toBe('claude-budget')
    expect(reasoningDialect('anthropic', 'https://api.anthropic.com/v1', 'claude-3-5-sonnet')).toBe('claude-budget')
    expect(reasoningDialect('gemini', 'https://generativelanguage.googleapis.com/v1beta', 'gemini-3.1-pro')).toBe('gemini-level')
    expect(reasoningDialect('gemini', 'https://generativelanguage.googleapis.com/v1beta', 'gemini-2.5-pro')).toBe('gemini-budget')
  })

  it('lets the provider pin settle the question for an address and a model that say nothing', () => {
    // A gateway on an internal host, forwarding to a vendor whose name is nowhere in the id: both readings
    // the inference has come out empty, which is exactly when the reader pins one.
    const address = 'https://gw.internal.example/v1'
    expect(reasoningDialect('openai', address, 'my-deployment')).toBe('openai')
    expect(reasoningDialect('openai', address, 'my-deployment', 'deepseek')).toBe('deepseek')
    // A pin also overrides a reading that would otherwise be right, because the reader is the one who knows
    // what is behind a proxy that renames the models it forwards.
    expect(reasoningDialect('openai', 'https://openrouter.ai/api/v1', 'deepseek/deepseek-chat', 'qwen')).toBe('qwen')
  })

  it('falls back to the reading when the pin belongs to another wire', () => {
    // The dialects are not interchangeable across protocols, so a pin that no longer fits the wire is not
    // taken — the request path drops it too, rather than building a body the far end cannot read.
    expect(reasoningDialect('gemini', 'https://generativelanguage.googleapis.com/v1beta', 'gemini-2.5-flash', 'claude-effort')).toBe('gemini-budget')
  })

  it('offers each service its own levels rather than one list for all of them', () => {
    expect(reasoningRungs('claude-effort')).toEqual(['auto', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
    expect(reasoningRungs('gemini-level')).toEqual(['auto', 'minimal', 'low', 'medium', 'high'])
    // Qwen's switch has no depth between off and on, so nothing is offered between those two rungs.
    expect(reasoningRungs('qwen')).toEqual(['auto', 'off'])
    // A dialect whose service cannot be stopped starts at its cheapest rung instead of offering off.
    expect(reasoningRungs('gemini-level')).not.toContain('off')
    expect(reasoningRungs('claude-effort')).not.toContain('off')
  })
})

describe('the web-search switch on the wire', () => {
  const searchNotes = { name: 'search_notes', description: 'd', parameters: { type: 'object' } }

  it('asks Anthropic for its own search tool, beside the function tools', async () => {
    const sent = await sentBody('anthropic', { webSearch: true, tools: [searchNotes] })
    const tools = sent.tools as { type?: string, name?: string, max_uses?: number }[]
    expect(tools.some((entry) => entry.type === 'web_search_20250305' && entry.name === 'web_search')).toBe(true)
    expect(tools.map((entry) => entry.name)).toContain('search_notes')
  })

  it('keeps the search tool out of Anthropic when the switch is off', async () => {
    const sent = await sentBody('anthropic', { tools: [searchNotes] })
    const tools = sent.tools as { name?: string }[]
    // Asserting only the absence would also pass when the whole tools key vanished.
    expect(tools.map((entry) => entry.name)).toEqual(['search_notes'])
    expect(JSON.stringify(sent.tools)).not.toContain('web_search')
  })

  it('adds Google grounding without dropping the function declarations', async () => {
    const sent = await sentBody('gemini', { webSearch: true, tools: [searchNotes] })
    const tools = sent.tools as { googleSearch?: unknown, functionDeclarations?: { name: string }[] }[]
    // Two keys in one object literal would have silently dropped one of them; both have to be present.
    expect(tools.some((entry) => entry.googleSearch !== undefined)).toBe(true)
    expect(tools.flatMap((entry) => entry.functionDeclarations ?? []).map((entry) => entry.name)).toEqual(['search_notes'])
  })

  it('still sends the grounding entry to Gemini when the turn has no function tools', async () => {
    const sent = await sentBody('gemini', { webSearch: true, tools: [] })
    expect(sent.tools).toEqual([{ googleSearch: {} }])
  })

  it('sends no invented field for openai, where the runner pins a tool instead', async () => {
    const sent = await sentBody('openai', { webSearch: true, tools: [searchNotes] })
    expect(JSON.stringify(sent)).not.toContain('web_search')
    expect((sent.tools as { function?: { name: string } }[]).map((entry) => entry.function?.name)).toEqual(['search_notes'])
  })
})

/**
 * The head an Anthropic request is asked to keep.
 *
 * Every step of a turn sends the same instructions and the same tool schemas, and on a multi-step turn
 * that head is most of what is paid for twice. Marking it is two breakpoints — the system block and the
 * last tool — because in the vendor's own render order those two end one prefix. The conversation is
 * never marked: it changes with every turn, and a breakpoint no later request reaches buys the write cost
 * and nothing else. Which is also why a head shorter than the vendor's floor is left unmarked.
 */
describe('the cached head of an Anthropic request', () => {
  /** The floor the vendor publishes for Sonnet and Opus; a prefix under it is never kept. */
  const VENDOR_MIN_TOKENS = 1_024

  /**
   * A system prompt of at least `tokens`, grown with the same estimator the request is measured by.
   *
   * Counted rather than written out, because a fixture that only looks long is a test that goes quiet the
   * day the counting changes.
   */
  const systemOf = (tokens: number): string => {
    let text = 'Prefer the shorter answer. '
    while (estimateTokens(text) < tokens) text += 'Prefer the shorter answer. '
    return text
  }
  const schemas = [
    { name: 'create_task', description: 'd', parameters: { type: 'object', properties: {} } },
    { name: 'list_tasks', description: 'd', parameters: { type: 'object', properties: {} } },
  ]

  it('marks the system block and only the last tool once the head is long enough', async () => {
    const long = systemOf(VENDOR_MIN_TOKENS + 500)
    const sent = await sentBody('anthropic', { system: long, tools: schemas })
    const blocks = sent.system as { type: string, text: string, cache_control?: { type: string } }[]
    // A bare string has nowhere to put a breakpoint, so the marked form is a block list — with the whole
    // prompt still in it, not a summary of it.
    expect(Array.isArray(sent.system)).toBe(true)
    expect(blocks).toHaveLength(1)
    expect(blocks[0]!.text).toBe(long)
    expect(blocks[0]!.cache_control).toEqual({ type: 'ephemeral' })
    const tools = sent.tools as Record<string, unknown>[]
    expect(tools).toHaveLength(2)
    expect(tools[1]!.cache_control).toEqual({ type: 'ephemeral' })
    expect(tools[0]!.cache_control).toBeUndefined()
    // The transcript carries no breakpoint, and the request still asks for exactly one cache write.
    expect(JSON.stringify(sent.messages)).not.toContain('cache_control')
    expect(JSON.stringify(sent).match(/cache_control/g)).toHaveLength(2)
  })

  it('sends the plain string system and no breakpoint under the vendor’s floor', async () => {
    const short = systemOf(300)
    expect(estimateTokens(short)).toBeLessThan(VENDOR_MIN_TOKENS)
    const sent = await sentBody('anthropic', { system: short, tools: schemas })
    expect(sent.system).toBe(short)
    expect(JSON.stringify(sent)).not.toContain('cache_control')
    // The tools still travel: what the gate refuses is the breakpoint, not the schemas it would mark.
    expect((sent.tools as { name: string }[]).map((tool) => tool.name)).toEqual(['create_task', 'list_tasks'])
  })

  it('marks the search tool when it is the last entry, and a lone system when there are no tools', async () => {
    const long = systemOf(VENDOR_MIN_TOKENS + 500)
    const searched = await sentBody('anthropic', { system: long, tools: [schemas[0]!], webSearch: true })
    const tools = searched.tools as Record<string, unknown>[]
    expect(tools.at(-1)!.type).toBe('web_search_20250305')
    expect(tools.at(-1)!.cache_control).toEqual({ type: 'ephemeral' })
    const noTools = await sentBody('anthropic', { system: long, tools: [] })
    expect(noTools.tools).toBeUndefined()
    expect((noTools.system as { cache_control?: unknown }[])[0]!.cache_control).toEqual({ type: 'ephemeral' })
  })

  it('leaves an empty system as a string, which the vendor refuses as a block', async () => {
    const sent = await sentBody('anthropic', { system: '', tools: [{ ...schemas[0]!, description: systemOf(VENDOR_MIN_TOKENS) }] })
    expect(sent.system).toBe('')
    expect((sent.tools as Record<string, unknown>[])[0]!.cache_control).toEqual({ type: 'ephemeral' })
  })
})

/**
 * Asking for JSON instead of prose.
 *
 * Two of the three wires have a field that means it and one does not, and a relay is free to ignore the
 * field it has — so this is an ask that improves the odds, never a guarantee the answer is readable. The
 * reader of the answer therefore still has to cope with prose, and the last case here is the one that
 * keeps that true.
 */
describe('the structured-output channel', () => {
  it('asks the OpenAI-compatible wire for a JSON object', async () => {
    const sent = await sentBody('openai', { structured: true })
    expect(sent.response_format).toEqual({ type: 'json_object' })
  })

  it('asks Gemini for a JSON response type without dropping the thinking config', async () => {
    const sent = await sentBody('gemini', { structured: true, reasoning: 'low', model: 'gemini-2.5-flash' })
    const config = sent.generationConfig as Record<string, unknown>
    expect(config.responseMimeType).toBe('application/json')
    expect(config.maxOutputTokens).toBe(512)
    expect(config.thinkingConfig).toEqual({ thinkingBudget: 1024, includeThoughts: true })
  })

  it('sends nothing to Anthropic, whose wire has no field for it', async () => {
    // The documented route to a constrained shape on this protocol is a tool definition, not a response
    // format — so an invented key here would be a refusal waiting for a reader whose relay is strict.
    const sent = await sentBody('anthropic', { structured: true })
    expect(sent.response_format).toBeUndefined()
    expect(sent.responseMimeType).toBeUndefined()
    expect(Object.keys(sent).sort()).toEqual(
      ['max_tokens', 'messages', 'model', 'stream', 'system', 'temperature', 'tools'].sort(),
    )
  })

  it('sends no field on a request that did not ask', async () => {
    expect((await sentBody('openai')).response_format).toBeUndefined()
    expect((await sentBody('gemini')).response_format).toBeUndefined()
    const gemini = await sentBody('gemini')
    expect((gemini.generationConfig as Record<string, unknown>).responseMimeType).toBeUndefined()
  })

  it('reads the verdict whether or not the provider obeyed', () => {
    // Obeyed: a bare object, which is what a server that honours `response_format` answers with.
    expect(parseVerdict('{"relationship":"supersedes","confidence":0.9,"reason":"newer wins"}'))
      .toEqual({ relationship: 'supersedes', confidence: 0.9, reason: 'newer wins' })
    // Ignored: the same object inside a sentence, which is what every provider answered with before the
    // field existed, and what a relay that drops unknown fields still answers with. Nothing about the
    // reader's turn changes between the two.
    expect(parseVerdict('My read:\n```json\n{"relationship":"unrelated","confidence":0.4,"reason":"two topics"}\n```\nLet me know if you want more.'))
      .toEqual({ relationship: 'unrelated', confidence: 0.4, reason: 'two topics' })
    // And an answer that is neither is still no opinion rather than a invented one.
    expect(parseVerdict('I could not tell from these two.')).toBeNull()
    expect(parseVerdict('{"relationship":"nonsense","confidence":1,"reason":""}')).toBeNull()
  })
})

/**
 * The three ways a provider says "I ran out of output room".
 *
 * They arrive on different fields of different events, and each one missed is the same failure: an
 * answer that stops mid-sentence is streamed, stored and shown as if the model had finished it. A
 * thinking model makes that the common case rather than the rare one, because the trace is charged
 * against the same allowance as the answer.
 */
describe('the provider’s own output cap', () => {
  it('reads OpenAI-compatible `length` as a truncation', async () => {
    const events = await collect('openai', sseBody([openAiFrame({ content: 'half an ans' }, 'length')]))
    expect(events).toEqual([{ type: 'text', delta: 'half an ans' }, { type: 'truncated' }])
  })

  it('reads Anthropic `max_tokens` as a truncation', async () => {
    const events = await collect('anthropic', sseBody([
      data({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'half an ans' } }),
      // The stop reason shares an event with the answer's size, and the size only counts what was
      // generated; both have to be read off it without one hiding the other.
      data({ type: 'message_delta', delta: { stop_reason: 'max_tokens' }, usage: { output_tokens: 4 } }),
      data({ type: 'message_stop' }),
    ]))
    expect(events).toContainEqual({ type: 'truncated' })
    expect(events).toContainEqual({ type: 'usage', inputTokens: 0, outputTokens: 4 })
  })

  it('reads Gemini `MAX_TOKENS` as a truncation', async () => {
    const events = await collect('gemini', sseBody([
      data({ candidates: [{ content: { parts: [{ text: 'half an ans' }] }, finishReason: 'MAX_TOKENS' }] }),
    ]))
    expect(events).toEqual([{ type: 'text', delta: 'half an ans' }, { type: 'truncated' }])
  })

  it('says nothing when the model stopped on its own', async () => {
    const events = await collect('openai', sseBody([
      openAiFrame({ content: 'all of it' }, 'stop'),
      data({ choices: [], usage: { prompt_tokens: 4, completion_tokens: 3 } }),
    ]))
    expect(events.map((event) => event.type)).toEqual(['text', 'usage'])
  })
})

/**
 * The pages a search consulted.
 *
 * Each service reports them in its own shape, and the shape is the whole of the work: a reader who asked
 * a question that needed the web is owed the links, and getting the shape wrong means an answer with no
 * sources at all — which looks exactly like an answer that did not search.
 */
describe('the sources a vendor reports', () => {
  it('reads OpenAI citations off the annotations, ignoring anything that is not a url', () => {
    expect(sourcesFromOpenAi([
      { type: 'url_citation', url_citation: { url: 'https://a.example/x', title: 'A page' } },
      { type: 'file_citation', file_citation: { file_id: 'f1' } },
    ])).toEqual([{ url: 'https://a.example/x', title: 'A page' }])
    expect(sourcesFromOpenAi(undefined)).toEqual([])
  })

  it('keeps the passage Anthropic says the model leaned on', () => {
    expect(sourcesFromAnthropicCitations([
      { type: 'web_search_result_location', url: 'https://b.example/y', title: 'B', cited_text: 'the exact words' },
    ])).toEqual([{ url: 'https://b.example/y', title: 'B', cited: 'the exact words' }])
    expect(sourcesFromAnthropicCitations('nonsense')).toEqual([])
  })

  it('reads a whole search result block, which arrives before the text that uses it', () => {
    expect(sourcesFromAnthropicBlock({
      type: 'web_search_tool_result',
      content: [
        { type: 'web_search_result', url: 'https://c.example/z', title: 'C' },
        { type: 'web_search_result', url: '', title: 'no url' },
      ],
    })).toEqual([{ url: 'https://c.example/z', title: 'C' }])
    // A text block is not a search, and a block that claims to be one with no usable rows yields nothing.
    expect(sourcesFromAnthropicBlock({ type: 'text', text: 'hello' })).toEqual([])
  })

  it('reads Gemini grounding chunks, whose urls live one level down', () => {
    expect(sourcesFromGemini({
      groundingChunks: [{ web: { uri: 'https://d.example/w', title: 'D' } }, { retrievedContext: {} }],
    })).toEqual([{ url: 'https://d.example/w', title: 'D' }])
    expect(sourcesFromGemini({})).toEqual([])
  })
})

describe('the first frame', () => {
  it('reaches the reader before the attempt bookkeeping finishes', async () => {
    // A log write is several database round-trips. Holding the first frame for it would add that whole
    // chain to the time before the reader sees any text, which is the one latency this loop owns.
    let finish: (() => void) | undefined
    const bookkeeping = new Promise<void>((resolve) => { finish = resolve })
    vi.stubGlobal('fetch', vi.fn(async () => response([openAiFrame({ content: 'first' })])))
    const iterator = streamUpstream('openai', request({
      retry: { attempts: 0, baseMs: 0, onAttemptSucceeded: () => bookkeeping },
    }))
    let timer: ReturnType<typeof setTimeout> | undefined
    const first = await Promise.race([
      iterator.next(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('the first frame waited for the log')), 1000)
      }),
    ])
    if (timer) clearTimeout(timer)
    expect(first.value).toMatchObject({ type: 'text', delta: 'first' })
    finish?.()
    await iterator.return(undefined)
  })
})
