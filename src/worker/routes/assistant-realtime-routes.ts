/** Realtime voice session and relay routes for the assistant API. */
import { Hono } from 'hono'
import { type AssistantSettings } from '@shared/assistant'
import { assertRelayableEndpoint } from '@shared/ai-proxy-guard'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { JSON_BODY_LIMITS, readJson } from '../lib/request'
import { MODELBEST_INIT_FALLBACK_MS, MODELBEST_MAX_FRAME_CHARS, isModelBestEndpoint, mintRealtimeSession, modelBestSessionInit, modelBestSocketUrl, RealtimeSessionError, type RealtimeRelayDescriptor } from '../assistant/realtime'
import { NO_REDIRECT, isRedirectResponse } from '../lib/no-redirect'
import { requiredId, store, throttle } from './assistant-route-support'
export const realtimeRoutes = new Hono<AppBindings>()
// --------------------------------------------------------------------- usage

/**
 * What a realtime voice session is told about the reader.
 *
 * This mode speaks through the provider's own realtime model, outside the runner, so it has no note
 * tools, no memories and no ability to write. Saying that plainly in the instructions is better than
 * letting the model promise to read a note it cannot see.
 */
export function realtimeVoiceInstructions(settings: AssistantSettings): string {
  const language = settings.language === 'zh-CN' ? 'Simplified Chinese' : 'English'
  return [
    `You are ${settings.agentName}, a voice assistant inside the reader's private Inkstone notebook.`,
    `Speak ${language}. Keep replies short, natural and suitable for speech; avoid Markdown tables and long code.`,
    settings.customInstructions.trim() ? `The reader's standing instructions: ${settings.customInstructions.trim()}` : '',
    'This realtime voice session cannot read or change notes and cannot use the notebook tools. Say so when asked; suggest the text assistant for that work.',
  ].filter(Boolean).join('\n')
}

/**
 * The terms of a voice session.
 *
 * For an OpenAI provider this is a short-lived provider secret the browser uses for WebRTC; the
 * long-lived key never leaves this Worker. A ModelBest provider cannot be called that way — its browser
 * handshake carries the key itself — so it answers with a relay path instead and the audio is proxied
 * through this deployment.
 */
realtimeRoutes.post('/realtime/session', async (c) => {
  await throttle(c, 'realtime.session', 10, 60_000)
  const s = store(c)
  const settings = await s.getSettings()
  const body = await readJson<{ modelId?: unknown }>(c, JSON_BODY_LIMITS.small)
  const models = (await s.listModels()).filter((model) => model.enabled && model.purpose === 'realtime')
  const requested = body.modelId === undefined || body.modelId === null
    ? settings.realtimeModelId
    : requiredId(body.modelId)
  if (requested && !models.some((model) => model.id === requested)) {
    throw ApiError.badRequest('That model is not an enabled realtime voice model.')
  }
  const model = requested ? models.find((entry) => entry.id === requested) : models[0]
  if (!model) throw ApiError.badRequest('No enabled realtime voice model is configured.')
  const provider = await s.providerRecord(model.providerId)
  if (!provider) throw ApiError.badRequest('The voice model has no provider.')
  if (provider.protocol !== 'openai') {
    throw ApiError.badRequest('Realtime voice currently needs an OpenAI-compatible provider.')
  }
  const key = await s.pickProviderKey(provider)
  if (!key) throw ApiError.badRequest('The voice provider has no API key.')
  if (isModelBestEndpoint(provider.base_url)) {
    const relay: RealtimeRelayDescriptor = {
      transport: 'modelbest',
      model: model.model,
      relayPath: `/api/assistant/realtime/relay?modelId=${encodeURIComponent(model.id)}`,
      expiresAt: null,
    }
    return c.json({ session: relay })
  }
  if (!await s.reserveRequests(1, settings.limits.maxRequestsPerDay, model.label)) {
    throw ApiError.conflict('The daily assistant request ceiling is spent.')
  }
  try {
    const session = await mintRealtimeSession({
      baseUrl: provider.base_url,
      apiKey: key.key,
      model: model.model,
      instructions: realtimeVoiceInstructions(settings),
    })
    await s.markProviderKeyUsed(provider.id, key.keyId)
    return c.json({ session })
  } catch (error) {
    if (error instanceof RealtimeSessionError) {
      throw new ApiError(error.status >= 500 ? 502 : 400, 'realtime_refused', error.message)
    }
    throw error
  }
})

/**
 * The bridge between a browser's voice socket and a ModelBest realtime session.
 *
 * The browser is untrusted input: it may ask for audio frames and a close, and nothing else. In
 * particular it cannot write `session.init` — the system prompt belongs to this deployment — and it
 * never sees the provider key, which is written into the upstream handshake here.
 */
realtimeRoutes.get('/realtime/relay', async (c) => {
  if (c.req.header('Upgrade')?.toLowerCase() !== 'websocket') {
    throw ApiError.badRequest('This endpoint accepts only WebSocket upgrade requests.')
  }
  const origin = c.req.header('Origin')
  if (origin && origin !== new URL(c.req.url).origin) {
    throw ApiError.forbidden('The realtime connection origin is not trusted')
  }
  const modelId = c.req.query('modelId')
  if (!modelId) throw ApiError.badRequest('A realtime voice model is required.')
  const s = store(c)
  const model = (await s.listModels()).find((entry) => entry.id === modelId && entry.enabled && entry.purpose === 'realtime')
  if (!model) throw ApiError.badRequest('That model is not an enabled realtime voice model.')
  const provider = await s.providerRecord(model.providerId)
  if (!provider || !isModelBestEndpoint(provider.base_url)) {
    throw ApiError.badRequest('This voice model is not served by a realtime WebSocket provider.')
  }
  const key = await s.pickProviderKey(provider)
  if (!key) throw ApiError.badRequest('The voice provider has no API key.')
  const settings = await s.getSettings()
  if (!await s.reserveRequests(1, settings.limits.maxRequestsPerDay, model.label)) {
    throw ApiError.conflict('The daily assistant request ceiling is spent.')
  }

  assertRelayableEndpoint(provider.base_url)
  const target = new URL(modelBestSocketUrl(provider.base_url, model.model))
  // Workers fetch a WebSocket as an HTTP upgrade, not as a wss:// URL.
  target.protocol = target.protocol === 'wss:' ? 'https:' : 'http:'
  let upstreamResponse: Response
  try {
    upstreamResponse = await fetch(target.toString(), {
      headers: { Upgrade: 'websocket', Authorization: `Bearer ${key.key}` },
      redirect: NO_REDIRECT,
    })
  } catch (error) {
    console.warn('[inkstone] realtime relay could not reach the provider', error instanceof Error ? error.message : 'unknown')
    throw new ApiError(502, 'realtime_refused', 'The realtime provider could not be reached.')
  }
  // A redirect would move the bearer key to an address the guard never saw; a WebSocket upgrade
  // cannot answer over one anyway, so the refusal is both the safe and the honest answer.
  if (isRedirectResponse(upstreamResponse)) {
    throw new ApiError(502, 'realtime_refused', 'The realtime provider redirected instead of answering; redirects are refused.')
  }
  const upstream = upstreamResponse.webSocket
  if (!upstream) {
    console.warn('[inkstone] realtime relay was refused by the provider', upstreamResponse.status)
    throw new ApiError(502, 'realtime_refused', `The realtime provider refused the voice connection (HTTP ${upstreamResponse.status}).`)
  }
  upstream.accept()

  const pair = new WebSocketPair()
  const [client, server] = [pair[0], pair[1]]
  server.accept()
  let initialized = false
  let ready = false
  let closed = false
  const initFrame = modelBestSessionInit(realtimeVoiceInstructions(settings), settings.temperature)
  const finish = (code: number, reason: string): void => {
    if (closed) return
    closed = true
    clearTimeout(initTimer)
    try { server.close(code, reason) } catch { /* already closed */ }
    try { upstream.close(code, reason) } catch { /* already closed */ }
  }
  const initialize = (): void => {
    if (initialized || closed) return
    initialized = true
    clearTimeout(initTimer)
    try {
      upstream.send(initFrame)
    } catch {
      finish(1011, 'init failed')
    }
  }
  const initTimer = setTimeout(initialize, MODELBEST_INIT_FALLBACK_MS)

  upstream.addEventListener('message', (event) => {
    if (typeof event.data !== 'string') return
    let type = ''
    try { type = String((JSON.parse(event.data) as { type?: unknown }).type ?? '') } catch { /* forward opaque text as-is */ }
    if (!initialized && (type === 'session.queue_done' || type === 'queue_done')) initialize()
    else if (!initialized && (type === 'session.queued' || type === 'queued' || type === 'session.queue_update')) clearTimeout(initTimer)
    if (type === 'session.created') ready = true
    try {
      server.send(event.data)
    } catch {
      finish(1011, 'client send failed')
    }
  })
  upstream.addEventListener('close', () => finish(1000, 'provider closed'))
  upstream.addEventListener('error', () => finish(1011, 'provider error'))

  server.addEventListener('message', (event) => {
    if (typeof event.data !== 'string' || event.data.length > MODELBEST_MAX_FRAME_CHARS) {
      finish(1009, 'frame too large')
      return
    }
    let frame: { type?: unknown, input?: { audio?: unknown } }
    try { frame = JSON.parse(event.data) as { type?: unknown, input?: { audio?: unknown } } } catch { return }
    if (frame.type === 'input.append') {
      const audio = frame.input?.audio
      if (typeof audio !== 'string' || !audio) {
        finish(1008, 'invalid audio frame')
        return
      }
      if (!ready) return
      try {
        upstream.send(JSON.stringify({ type: 'input.append', input: { audio } }))
      } catch {
        finish(1011, 'provider send failed')
      }
      return
    }
    if (frame.type === 'session.close') {
      try { upstream.send(JSON.stringify({ type: 'session.close', reason: 'user_stop' })) } catch { /* closing anyway */ }
      return
    }
    finish(1008, 'unsupported frame')
  })
  server.addEventListener('close', () => {
    closed = true
    clearTimeout(initTimer)
    try { upstream.close(1000, 'client closed') } catch { /* already closed */ }
  })

  // The call is already live; a bookkeeping failure must not turn it into a refused upgrade.
  try {
    await s.markProviderKeyUsed(provider.id, key.keyId)
  } catch (error) {
    console.warn('[inkstone] realtime relay key usage was not recorded', error instanceof Error ? error.message : 'unknown')
  }
  return new Response(null, { status: 101, webSocket: client })
})
