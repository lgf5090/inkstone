/** Gateway route upstream request, protocol conversion, and streaming response helpers. */
import { type Context } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { newId } from '../lib/id'
import { cfFetchRaw } from '../cloudflare/cf-api'
import { estimateNeurons } from '../cloudflare/pricing'
import { canonicalChatRequest, canonicalResponsesRequest, reservationFor, resolveGatewayEmbedding, type CanonicalRequest } from '../cloudflare/ai-gateway-models'
import { addKeyUsage, consumeKeyRequest, keyAllowsModel, type GatewayKeyAuth } from '../cloudflare/ai-gateway-keys'
import { gatewayDay, gatewayLimit, markAccountFailure, markAccountSuccess, setAccountStatus, settleNeurons } from '../cloudflare/ai-gateway-quota'
import { insertGatewayRequest } from '../cloudflare/ai-gateway-log'
import { chainMessages, readGatewayResponse, storeGatewayResponse } from '../cloudflare/ai-gateway-responses'
import { bytesToBase64, bytesToImageInput, extractImage, FLUX_ALIAS, FLUX_SIZE, GatewayStorageError, IMG2IMG_ALIAS, imageReservation, imageSettlement, resolveGatewayImage, storeGeneratedImage } from '../cloudflare/ai-gateway-images'
import { recordGatewayMedia } from '../cloudflare/ai-gateway-media'
import { AURA_ALIAS, audioMinutes, extractAudio, resolveAuraEncoding, resolveAuraSpeaker, resolveGatewayAudio, speechReservation, speechSettlement, toSrt, toVtt, transcriptionDurationMinutes, transcriptionReservation, transcriptionSettlement, verboseSegments, vttToSrt, WHISPER_ALIAS, wordsFromVtt, type WhisperResult } from '../cloudflare/ai-gateway-audio'
import { StorageError } from '../imgbed/storage'
import { MAX_ATTEMPTS, OpenAiError, acquireAccount, authenticate, callEmbeddingUpstream, callUpstream, chatResponse, classifyUpstream, completionText, corsHeaders, errorCodeOf, fallbackUsage, finalize, logFailure, logGatewayFailure, openAiError, openAiJson, proxyChatStream, proxyResponsesStream, readBody, readUsage, responsesResponse, upstreamMessage } from './gateway-protocol-support'
import type { Acquired } from './gateway-protocol-support'
export function float32Base64(values: number[]): string {
  const bytes = new Uint8Array(new Float32Array(values).buffer)
  let binary = ''
  for (let offset = 0; offset < bytes.byteLength; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
  }
  return btoa(binary)
}

export async function callAiRunUpstream(
  c: Context<AppBindings>,
  alias: string,
  workerModel: string,
  body: Record<string, unknown>,
  reserve: number,
  limit: number,
  skip: Set<string>,
  userId: string,
  timeoutMs = 300_000,
): Promise<{ response: Response; acquired: Acquired } | { failure: 'no_account' | 'upstream'; upstreamStatus?: number; message?: string }> {
  let lastStatus: number | undefined
  let lastMessage = 'All eligible accounts failed'
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const acquired = await acquireAccount(c.env, userId, alias, reserve, limit, skip)
    if (!acquired) return { failure: 'no_account' }
    const cfId = acquired.account.row.cf_account_id
    if (!cfId) {
      skip.add(acquired.account.row.id)
      await markAccountFailure(c.env, userId, acquired.account.row.id, 'auth_error', 'missing_cf_account_id')
      continue
    }
    let response: Response
    try {
      response = await cfFetchRaw(acquired.account.auth, `/accounts/${encodeURIComponent(cfId)}/ai/run/${workerModel}`, {
        method: 'POST',
        body,
        timeoutMs,
        headers: { Accept: 'application/json, image/*' },
      })
    } catch (error) {
      if (error instanceof ApiError && error.code === 'cloudflare_not_configured') {
        await markAccountFailure(c.env, userId, acquired.account.row.id, 'auth_error', 'missing_credentials')
      } else {
        lastStatus = 502
        lastMessage = (error as Error)?.message ?? 'The upstream model request failed'
        await markAccountFailure(c.env, userId, acquired.account.row.id, 'cooling', 'upstream_timeout')
      }
      skip.add(acquired.account.row.id)
      continue
    }
    if (response.ok) return { response, acquired }
    lastStatus = response.status
    const raw = await response.text()
    lastMessage = upstreamMessage(raw)
    const kind = classifyUpstream(response.status, raw)
    if (kind === 'client') return { failure: 'upstream', upstreamStatus: response.status, message: lastMessage }
    if (kind === 'auth') {
      await markAccountFailure(c.env, userId, acquired.account.row.id, 'auth_error', 'upstream_auth')
    } else if (kind === 'exhausted') {
      await setAccountStatus(c.env, userId, acquired.account.row.id, 'exhausted_today', Date.now(), 0, 'upstream_neuron_limit')
    } else {
      await markAccountFailure(c.env, userId, acquired.account.row.id, 'cooling', `upstream_${response.status}`)
    }
    skip.add(acquired.account.row.id)
  }
  return { failure: 'upstream', upstreamStatus: lastStatus, message: lastMessage }
}

export function gatewayImageFolder(now: number): string {
  return `gateway/images/${gatewayDay(now).replace(/-/g, '/')}`
}

export function imageOpenAiError(error: unknown): OpenAiError | ApiError {
  if (error instanceof GatewayStorageError) {
    return new OpenAiError(error.status, error.message, 'api_error', error.gatewayCode)
  }
  if (error instanceof StorageError) {
    const status = error.status >= 400 && error.status < 600 ? error.status : 502
    const moderation = status === 503 && /Content moderation is unavailable/.test(error.message)
    return new OpenAiError(
      status,
      error.message,
      status === 503 ? 'api_error' : 'invalid_request_error',
      moderation ? 'image_moderation_unavailable' : status === 503 ? 'image_url_unavailable' : 'image_bed_error',
    )
  }
  return error instanceof OpenAiError || error instanceof ApiError ? error : new OpenAiError(502, 'Image generation failed', 'api_error', 'image_failed')
}

export async function handleImages(c: Context<AppBindings>): Promise<Response> {
  const started = Date.now()
  const requestId = requestIdOf()
  let key: GatewayKeyAuth | null = null
  let model = ''
  try {
    key = await authenticate(c)
    const body = await readBody(c)
    model = typeof body.model === 'string' ? body.model : FLUX_ALIAS
    const resolved = resolveGatewayImage(model)
    if (!resolved || resolved.kind !== 'generate') {
      throw new OpenAiError(400, `Unknown image model: ${model}`, 'invalid_request_error', 'model_not_found', 'model')
    }
    if (!keyAllowsModel(key, resolved.alias)) {
      throw new OpenAiError(403, 'This key is not allowed to use that model', 'permission_error', 'model_not_allowed', 'model')
    }
    const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : ''
    if (!prompt || prompt.length > 2048) throw ApiError.badRequest('prompt must be between 1 and 2048 characters')
    const n = body.n === undefined ? 1 : body.n
    if (!Number.isInteger(n) || (n as number) < 1 || (n as number) > 10) throw ApiError.badRequest('n must be between 1 and 10')
    const size = body.size ?? FLUX_SIZE
    if (size !== FLUX_SIZE) {
      throw new OpenAiError(400, `This model only generates ${FLUX_SIZE} images`, 'invalid_request_error', 'unsupported_size', 'size')
    }
    if (body.quality !== undefined && !['standard', 'auto'].includes(body.quality as string)) {
      throw new OpenAiError(400, 'quality supports only standard or auto', 'invalid_request_error', 'unsupported_quality', 'quality')
    }
    if (body.style !== undefined && body.style !== 'vivid') {
      throw new OpenAiError(400, 'style supports only vivid', 'invalid_request_error', 'unsupported_style', 'style')
    }
    const responseFormat = body.response_format ?? 'url'
    if (responseFormat !== 'url' && responseFormat !== 'b64_json') {
      throw new OpenAiError(400, 'response_format must be url or b64_json', 'invalid_request_error', 'bad_request', 'response_format')
    }
    const limit = gatewayLimit(c.env)
    const day = gatewayDay()
    const reserve = imageReservation(resolved.alias, 4, n as number)
    if (!(await consumeKeyRequest(c.env, key, day))) {
      logGatewayFailure(c.env, key, requestId, { format: 'image', model: resolved.alias, stream: false }, 'quota', 429, 'key_daily_limit', started)
      throw new OpenAiError(429, 'This key has reached its daily request limit', 'rate_limit_error', 'key_daily_limit')
    }
    const origin = new URL(c.req.url).origin
    const folder = gatewayImageFolder(started)
    const data: Record<string, unknown>[] = []
    const count = n as number
    let done = 0
    let lastAccountId = ''
    for (let index = 0; index < count; index += 1) {
      const outcome = await callAiRunUpstream(
        c, resolved.alias, resolved.model,
        { prompt, steps: 4 },
        Math.max(10, Math.ceil(reserve / count)), limit, new Set(), key.userId,
      )
      if ('failure' in outcome) {
        const noAccount = outcome.failure === 'no_account'
        logGatewayFailure(c.env, key, requestId, { format: 'image', model: resolved.alias, stream: false },
          noAccount ? 'quota' : 'upstream', noAccount ? 429 : (outcome.upstreamStatus && outcome.upstreamStatus < 500 ? 400 : 502),
          noAccount ? 'no_account_quota' : 'upstream_error', started)
        throw new OpenAiError(
          noAccount ? 429 : (outcome.upstreamStatus && outcome.upstreamStatus < 500 ? 400 : 502),
          noAccount ? 'No account has enough neuron quota left today' : (outcome.message ?? 'All accounts failed'),
          noAccount ? 'rate_limit_error' : 'api_error',
          noAccount ? 'insufficient_quota' : 'upstream_error',
        )
      }
      lastAccountId = outcome.acquired.account.row.id
      await settleNeurons(
        c.env, key.userId, outcome.acquired.account.row.id, resolved.alias,
        outcome.acquired.reserved, imageSettlement(resolved.alias, 4, 1), limit, Date.now(),
      )
      const image = await extractImage(outcome.response)
      if (responseFormat === 'url') {
        const stored = await storeGeneratedImage(
          c.env, c.env.DB, c.req.raw, key.userId,
          image.bytes, image.contentType, image.extension, folder, origin,
        )
        if (!stored.reused) {
          await recordGatewayMedia(c.env, {
            userId: key.userId, keyId: key.id, requestId,
            fileId: stored.fileId, format: 'image', url: stored.url, sizeBytes: image.bytes.byteLength,
          })
        }
        data.push({ url: stored.url, ...(image.revisedPrompt ? { revised_prompt: image.revisedPrompt } : {}) })
      } else {
        data.push({ b64_json: bytesToBase64(image.bytes), ...(image.revisedPrompt ? { revised_prompt: image.revisedPrompt } : {}) })
      }
      done += 1
      if (index === 0) {
        await markAccountSuccess(c.env, key.userId, outcome.acquired.account.row.id, Date.now())
      }
    }
    const actual = imageSettlement(resolved.alias, 4, done)
    const now = Date.now()
    const accountId = lastAccountId
    await addKeyUsage(c.env, key.id, key.userId, day, actual, 0)
    await insertGatewayRequest(c.env, {
      id: requestId, userId: key.userId, keyId: key.id, accountId, day,
      format: 'image', stream: false, model: resolved.alias, status: 'success', httpStatus: 200,
      reservedNeurons: reserve, actualNeurons: actual, promptTokens: 0, completionTokens: 0,
      durationMs: now - started,
    })
    return openAiJson({ created: Math.floor(now / 1000), data }, 200, corsHeaders(c), requestId)
  } catch (error) {
    const mapped = imageOpenAiError(error)
    if (key) {
      const info = errorCodeOf(mapped)
      logGatewayFailure(c.env, key, requestId, { format: 'image', model, stream: false }, 'error', info.status, info.code, started)
    }
    return openAiError(mapped, corsHeaders(c), requestId)
  }
}

export async function handleImageEdits(c: Context<AppBindings>): Promise<Response> {
  const started = Date.now()
  const requestId = requestIdOf()
  let key: GatewayKeyAuth | null = null
  let model = ''
  try {
    key = await authenticate(c)
    const contentType = c.req.header('content-type') ?? ''
    if (!contentType.includes('multipart/form-data')) throw ApiError.badRequest('images/edits expects multipart/form-data')
    const form = await c.req.parseBody()
    const image = form.image
    if (!(image instanceof File)) throw ApiError.badRequest('image is required')
    if (image.size > 10 * 1024 * 1024) throw ApiError.tooLarge('image is too large')
    if (form.mask instanceof File) {
      throw new OpenAiError(
        400,
        'mask is not supported: Workers AI inpainting expects a raw mask array, and decoding a PNG mask is not implemented',
        'invalid_request_error',
        'mask_not_supported',
        'mask',
      )
    }
    const prompt = typeof form.prompt === 'string' ? form.prompt.trim() : ''
    if (!prompt || prompt.length > 2048) throw ApiError.badRequest('prompt must be between 1 and 2048 characters')
    model = typeof form.model === 'string' ? form.model : IMG2IMG_ALIAS
    const resolved = resolveGatewayImage(model)
    if (!resolved || resolved.kind !== 'edit') {
      throw new OpenAiError(400, `Unknown image edit model: ${model}`, 'invalid_request_error', 'model_not_found', 'model')
    }
    if (!keyAllowsModel(key, resolved.alias)) {
      throw new OpenAiError(403, 'This key is not allowed to use that model', 'permission_error', 'model_not_allowed', 'model')
    }
    const n = form.n === undefined ? 1 : Number(form.n)
    if (!Number.isInteger(n) || n < 1 || n > 10) throw ApiError.badRequest('n must be between 1 and 10')
    const size = typeof form.size === 'string' ? form.size : '1024x1024'
    const match = /^(256|512|1024)x(256|512|1024)$/.exec(size)
    if (!match) {
      throw new OpenAiError(400, 'size must be 256x256, 512x512 or 1024x1024', 'invalid_request_error', 'unsupported_size', 'size')
    }
    const width = Number(match[1])
    const height = Number(match[2])
    const responseFormat = typeof form.response_format === 'string' ? form.response_format : 'url'
    if (responseFormat !== 'url' && responseFormat !== 'b64_json') {
      throw new OpenAiError(400, 'response_format must be url or b64_json', 'invalid_request_error', 'bad_request', 'response_format')
    }
    const imageBytes = new Uint8Array(await image.arrayBuffer())
    const inputImage = bytesToImageInput(imageBytes)
    const limit = gatewayLimit(c.env)
    const day = gatewayDay()
    const reserve = imageReservation(resolved.alias, 20, n)
    if (!(await consumeKeyRequest(c.env, key, day))) {
      logGatewayFailure(c.env, key, requestId, { format: 'image', model: resolved.alias, stream: false }, 'quota', 429, 'key_daily_limit', started)
      throw new OpenAiError(429, 'This key has reached its daily request limit', 'rate_limit_error', 'key_daily_limit')
    }
    const origin = new URL(c.req.url).origin
    const folder = gatewayImageFolder(started)
    const data: Record<string, unknown>[] = []
    let accountId = ''
    for (let index = 0; index < n; index += 1) {
      const outcome = await callAiRunUpstream(
        c, resolved.alias, resolved.model,
        { prompt, image_b64: inputImage.b64, width, height },
        Math.max(10, Math.ceil(reserve / n)), limit, new Set(), key.userId,
      )
      if ('failure' in outcome) {
        const noAccount = outcome.failure === 'no_account'
        logGatewayFailure(c.env, key, requestId, { format: 'image', model: resolved.alias, stream: false },
          noAccount ? 'quota' : 'upstream', noAccount ? 429 : (outcome.upstreamStatus && outcome.upstreamStatus < 500 ? 400 : 502),
          noAccount ? 'no_account_quota' : 'upstream_error', started)
        throw new OpenAiError(
          noAccount ? 429 : (outcome.upstreamStatus && outcome.upstreamStatus < 500 ? 400 : 502),
          noAccount ? 'No account has enough neuron quota left today' : (outcome.message ?? 'All accounts failed'),
          noAccount ? 'rate_limit_error' : 'api_error',
          noAccount ? 'insufficient_quota' : 'upstream_error',
        )
      }
      accountId = outcome.acquired.account.row.id
      await settleNeurons(
        c.env, key.userId, outcome.acquired.account.row.id, resolved.alias,
        outcome.acquired.reserved, imageSettlement(resolved.alias, 20, 1), limit, Date.now(),
      )
      const output = await extractImage(outcome.response)
      if (responseFormat === 'url') {
        const stored = await storeGeneratedImage(
          c.env, c.env.DB, c.req.raw, key.userId,
          output.bytes, output.contentType, output.extension, folder, origin,
        )
        if (!stored.reused) {
          await recordGatewayMedia(c.env, {
            userId: key.userId, keyId: key.id, requestId,
            fileId: stored.fileId, format: 'image', url: stored.url, sizeBytes: output.bytes.byteLength,
          })
        }
        data.push({ url: stored.url })
      } else {
        data.push({ b64_json: bytesToBase64(output.bytes) })
      }
    }
    const actual = imageSettlement(resolved.alias, 20, n)
    const now = Date.now()
    await addKeyUsage(c.env, key.id, key.userId, day, actual, 0)
    await markAccountSuccess(c.env, key.userId, accountId, now)
    await insertGatewayRequest(c.env, {
      id: requestId, userId: key.userId, keyId: key.id, accountId, day,
      format: 'image', stream: false, model: resolved.alias, status: 'success', httpStatus: 200,
      reservedNeurons: reserve, actualNeurons: actual, promptTokens: 0, completionTokens: 0,
      durationMs: now - started,
    })
    return openAiJson({ created: Math.floor(now / 1000), data }, 200, corsHeaders(c), requestId)
  } catch (error) {
    const mapped = imageOpenAiError(error)
    if (key) {
      const info = errorCodeOf(mapped)
      logGatewayFailure(c.env, key, requestId, { format: 'image', model, stream: false }, 'error', info.status, info.code, started)
    }
    return openAiError(mapped, corsHeaders(c), requestId)
  }
}

export function formStrings(value: unknown): string[] {
  if (typeof value === 'string') return value.split(',').map((entry) => entry.trim()).filter(Boolean)
  if (Array.isArray(value)) return value.filter((entry): entry is string => typeof entry === 'string')
  return []
}

export function textResponse(body: string, contentType: string, c: Context<AppBindings>, requestId: string): Response {
  return new Response(body, {
    status: 200,
    headers: {
      'content-type': contentType,
      'cache-control': 'no-store',
      'x-request-id': requestId,
      ...corsHeaders(c),
    },
  })
}

export async function handleTranscription(c: Context<AppBindings>, task: 'transcribe' | 'translate'): Promise<Response> {
  const started = Date.now()
  const requestId = requestIdOf()
  let key: GatewayKeyAuth | null = null
  let model = ''
  try {
    key = await authenticate(c)
    const contentType = c.req.header('content-type') ?? ''
    if (!contentType.includes('multipart/form-data')) throw ApiError.badRequest('This endpoint expects multipart/form-data')
    const form = await c.req.parseBody()
    const file = form.file instanceof File ? form.file : form.audio instanceof File ? form.audio : null
    if (!file) throw ApiError.badRequest('file is required')
    if (file.size > 25 * 1024 * 1024) throw ApiError.tooLarge('file is larger than 25 MB')
    model = typeof form.model === 'string' ? form.model : WHISPER_ALIAS
    const resolved = resolveGatewayAudio(model)
    if (!resolved || resolved.kind !== 'transcribe') {
      throw new OpenAiError(400, `Unknown transcription model: ${model}`, 'invalid_request_error', 'model_not_found', 'model')
    }
    if (!keyAllowsModel(key, resolved.alias)) {
      throw new OpenAiError(403, 'This key is not allowed to use that model', 'permission_error', 'model_not_allowed', 'model')
    }
    const responseFormat = typeof form.response_format === 'string' ? form.response_format : 'json'
    if (!['json', 'text', 'srt', 'vtt', 'verbose_json'].includes(responseFormat)) {
      throw new OpenAiError(400, 'response_format is not supported', 'invalid_request_error', 'bad_request', 'response_format')
    }
    if (form.temperature !== undefined && Number(form.temperature) !== 0) {
      throw new OpenAiError(400, 'Whisper accepts only temperature 0', 'invalid_request_error', 'unsupported_temperature', 'temperature')
    }
    const granularities = formStrings(form.timestamp_granularities ?? form['timestamp_granularities[]'])
    if (granularities.some((entry) => entry !== 'word' && entry !== 'segment')) {
      throw new OpenAiError(400, 'timestamp_granularities supports word and segment', 'invalid_request_error', 'bad_request', 'timestamp_granularities')
    }
    const bytes = new Uint8Array(await file.arrayBuffer())
    const base64 = bytesToBase64(bytes)
    const language = typeof form.language === 'string' && form.language ? form.language : undefined
    const initialPrompt = typeof form.prompt === 'string' && form.prompt ? form.prompt : undefined
    const estimatedMinutes = audioMinutes(bytes)
    const reserve = transcriptionReservation(bytes)
    const limit = gatewayLimit(c.env)
    const day = gatewayDay()
    if (!(await consumeKeyRequest(c.env, key, day))) {
      logGatewayFailure(c.env, key, requestId, { format: 'audio', model: resolved.alias, stream: false }, 'quota', 429, 'key_daily_limit', started)
      throw new OpenAiError(429, 'This key has reached its daily request limit', 'rate_limit_error', 'key_daily_limit')
    }
    const upstreamBody = {
      audio: base64,
      task,
      ...(language ? { language } : {}),
      ...(initialPrompt ? { initial_prompt: initialPrompt } : {}),
    }
    const outcome = await callAiRunUpstream(c, resolved.alias, resolved.model, upstreamBody, reserve, limit, new Set(), key.userId, 300_000)
    if ('failure' in outcome) {
      const noAccount = outcome.failure === 'no_account'
      logGatewayFailure(c.env, key, requestId, { format: 'audio', model: resolved.alias, stream: false },
        noAccount ? 'quota' : 'upstream', noAccount ? 429 : (outcome.upstreamStatus && outcome.upstreamStatus < 500 ? 400 : 502),
        noAccount ? 'no_account_quota' : 'upstream_error', started)
      throw new OpenAiError(
        noAccount ? 429 : (outcome.upstreamStatus && outcome.upstreamStatus < 500 ? 400 : 502),
        noAccount ? 'No account has enough neuron quota left today' : (outcome.message ?? 'All accounts failed'),
        noAccount ? 'rate_limit_error' : 'api_error',
        noAccount ? 'insufficient_quota' : 'upstream_error',
      )
    }
    const raw = await outcome.response.json().catch(() => null) as Record<string, unknown> | null
    const payload = (raw && typeof raw.result === 'object' && raw.result !== null ? raw.result : raw) as WhisperResult | null
    if (!payload || typeof payload.text !== 'string') {
      throw new OpenAiError(502, 'Cloudflare returned an unexpected transcription body', 'api_error', 'upstream_error')
    }
    const vttText = typeof payload.vtt === 'string' ? payload.vtt : ''
    const words = Array.isArray(payload.words) && payload.words.length > 0
      ? payload.words
      : (vttText ? wordsFromVtt(vttText) : [])
    const minutes = transcriptionDurationMinutes(payload, estimatedMinutes)
    const actual = transcriptionSettlement(minutes)
    const now = Date.now()
    await settleNeurons(c.env, key.userId, outcome.acquired.account.row.id, resolved.alias, outcome.acquired.reserved, actual, limit, now)
    await addKeyUsage(c.env, key.id, key.userId, day, actual, 0)
    await markAccountSuccess(c.env, key.userId, outcome.acquired.account.row.id, now)
    await insertGatewayRequest(c.env, {
      id: requestId, userId: key.userId, keyId: key.id, accountId: outcome.acquired.account.row.id, day,
      format: 'audio', stream: false, model: resolved.alias, status: 'success', httpStatus: 200,
      reservedNeurons: reserve, actualNeurons: actual, promptTokens: 0, completionTokens: 0,
      durationMs: now - started,
    })
    if (responseFormat === 'text') return textResponse(payload.text, 'text/plain; charset=utf-8', c, requestId)
    if (responseFormat === 'srt') {
      return textResponse(vttText ? vttToSrt(vttText) : toSrt(words, payload.text), 'text/plain; charset=utf-8', c, requestId)
    }
    if (responseFormat === 'vtt') {
      return textResponse(typeof payload.vtt === 'string' ? payload.vtt : toVtt(words, payload.text), 'text/vtt; charset=utf-8', c, requestId)
    }
    if (responseFormat === 'verbose_json') {
      return openAiJson({
        task,
        language: language ?? 'unknown',
        duration: minutes * 60,
        text: payload.text,
        segments: verboseSegments(words, payload.text),
        ...(granularities.includes('word') ? { words } : {}),
      }, 200, corsHeaders(c), requestId)
    }
    return openAiJson({ text: payload.text }, 200, corsHeaders(c), requestId)
  } catch (error) {
    if (key) {
      const info = errorCodeOf(error)
      logGatewayFailure(c.env, key, requestId, { format: 'audio', model, stream: false }, 'error', info.status, info.code, started)
    }
    return openAiError(error, corsHeaders(c), requestId)
  }
}

export async function handleSpeech(c: Context<AppBindings>): Promise<Response> {
  const started = Date.now()
  const requestId = requestIdOf()
  let key: GatewayKeyAuth | null = null
  let model = ''
  try {
    key = await authenticate(c)
    const body = await readBody(c)
    model = typeof body.model === 'string' ? body.model : AURA_ALIAS
    const resolved = resolveGatewayAudio(model)
    if (!resolved || resolved.kind !== 'speech') {
      throw new OpenAiError(400, `Unknown speech model: ${model}`, 'invalid_request_error', 'model_not_found', 'model')
    }
    if (!keyAllowsModel(key, resolved.alias)) {
      throw new OpenAiError(403, 'This key is not allowed to use that model', 'permission_error', 'model_not_allowed', 'model')
    }
    const input = typeof body.input === 'string' ? body.input.trim() : ''
    if (!input || input.length > 4096) throw ApiError.badRequest('input must be between 1 and 4096 characters')
    const speaker = resolveAuraSpeaker(body.voice)
    if (!speaker) {
      throw new OpenAiError(400, 'voice must be one of alloy, echo, fable, onyx, nova or shimmer', 'invalid_request_error', 'unsupported_voice', 'voice')
    }
    const encoding = resolveAuraEncoding(body.response_format)
    if (!encoding) {
      throw new OpenAiError(400, 'response_format must be mp3, opus, aac, flac, wav or pcm', 'invalid_request_error', 'unsupported_format', 'response_format')
    }
    if (body.speed !== undefined && Number(body.speed) !== 1) {
      throw new OpenAiError(400, 'speed supports only 1', 'invalid_request_error', 'unsupported_speed', 'speed')
    }
    const reserve = speechReservation(input)
    const limit = gatewayLimit(c.env)
    const day = gatewayDay()
    if (!(await consumeKeyRequest(c.env, key, day))) {
      logGatewayFailure(c.env, key, requestId, { format: 'audio', model: resolved.alias, stream: false }, 'quota', 429, 'key_daily_limit', started)
      throw new OpenAiError(429, 'This key has reached its daily request limit', 'rate_limit_error', 'key_daily_limit')
    }
    const outcome = await callAiRunUpstream(
      c, resolved.alias, resolved.model,
      { text: input, speaker, encoding: encoding.encoding, ...(encoding.container !== 'none' ? { container: encoding.container } : {}) },
      reserve, limit, new Set(), key.userId, 300_000,
    )
    if ('failure' in outcome) {
      const noAccount = outcome.failure === 'no_account'
      logGatewayFailure(c.env, key, requestId, { format: 'audio', model: resolved.alias, stream: false },
        noAccount ? 'quota' : 'upstream', noAccount ? 429 : (outcome.upstreamStatus && outcome.upstreamStatus < 500 ? 400 : 502),
        noAccount ? 'no_account_quota' : 'upstream_error', started)
      throw new OpenAiError(
        noAccount ? 429 : (outcome.upstreamStatus && outcome.upstreamStatus < 500 ? 400 : 502),
        noAccount ? 'No account has enough neuron quota left today' : (outcome.message ?? 'All accounts failed'),
        noAccount ? 'rate_limit_error' : 'api_error',
        noAccount ? 'insufficient_quota' : 'upstream_error',
      )
    }
    const audio = await extractAudio(outcome.response).catch((error) => {
      throw new OpenAiError(502, (error as Error)?.message ?? 'Cloudflare returned no audio', 'api_error', 'upstream_error')
    })
    const actual = speechSettlement(input)
    const now = Date.now()
    await settleNeurons(c.env, key.userId, outcome.acquired.account.row.id, resolved.alias, outcome.acquired.reserved, actual, limit, now)
    await addKeyUsage(c.env, key.id, key.userId, day, actual, 0)
    await markAccountSuccess(c.env, key.userId, outcome.acquired.account.row.id, now)
    await insertGatewayRequest(c.env, {
      id: requestId, userId: key.userId, keyId: key.id, accountId: outcome.acquired.account.row.id, day,
      format: 'audio', stream: false, model: resolved.alias, status: 'success', httpStatus: 200,
      reservedNeurons: reserve, actualNeurons: actual, promptTokens: 0, completionTokens: 0,
      durationMs: now - started,
    })
    return new Response(audio, {
      status: 200,
      headers: {
        'content-type': encoding.contentType,
        'content-length': String(audio.byteLength),
        'cache-control': 'no-store',
        'x-request-id': requestId,
        ...corsHeaders(c),
      },
    })
  } catch (error) {
    if (key) {
      const info = errorCodeOf(error)
      logGatewayFailure(c.env, key, requestId, { format: 'audio', model, stream: false }, 'error', info.status, info.code, started)
    }
    return openAiError(error, corsHeaders(c), requestId)
  }
}

export async function handleEmbeddings(c: Context<AppBindings>): Promise<Response> {
  const started = Date.now()
  const requestId = requestIdOf()
  let key: GatewayKeyAuth | null = null
  let model = ''
  try {
    key = await authenticate(c)
    const body = await readBody(c)
    if (typeof body.model !== 'string') throw ApiError.badRequest('model is required')
    model = body.model
    const resolved = resolveGatewayEmbedding(model)
    if (!resolved) {
      throw new OpenAiError(400, `Unknown model alias: ${model}`, 'invalid_request_error', 'model_not_found', 'model')
    }
    if (!keyAllowsModel(key, resolved.alias)) {
      throw new OpenAiError(403, 'This key is not allowed to use that model', 'permission_error', 'model_not_allowed', 'model')
    }
    const rawInput = body.input
    let inputs: string[]
    if (typeof rawInput === 'string') inputs = [rawInput]
    else if (Array.isArray(rawInput) && rawInput.every((entry) => typeof entry === 'string')) inputs = rawInput as string[]
    else throw ApiError.badRequest('input must be a string or an array of strings')
    if (inputs.length === 0 || inputs.length > 128) throw ApiError.badRequest('input must contain between 1 and 128 strings')
    for (const entry of inputs) {
      if (entry.length === 0 || entry.length > 100_000) throw ApiError.badRequest('Every input must be between 1 and 100,000 characters')
    }
    if (body.dimensions !== undefined) {
      if (!Number.isInteger(body.dimensions) || body.dimensions !== resolved.dimensions) {
        throw new OpenAiError(
          400,
          `This model always returns ${resolved.dimensions} dimensions`,
          'invalid_request_error',
          'dimensions_not_supported',
          'dimensions',
        )
      }
    }
    const encoding = body.encoding_format ?? 'float'
    if (encoding !== 'float' && encoding !== 'base64') {
      throw new OpenAiError(400, 'encoding_format must be float or base64', 'invalid_request_error', 'bad_request', 'encoding_format')
    }
    if (body.stream === true) throw ApiError.badRequest('Embeddings do not support streaming')
    const promptTokens = Math.max(1, Math.ceil(inputs.join('\n').length / 3))
    const reserve = Math.max(10, Math.ceil(estimateNeurons(resolved.model, promptTokens, 0) * 1.10))
    const limit = gatewayLimit(c.env)
    const day = gatewayDay()
    if (!(await consumeKeyRequest(c.env, key, day))) {
      logGatewayFailure(c.env, key, requestId, { format: 'embedding', model: resolved.alias, stream: false }, 'quota', 429, 'key_daily_limit', started)
      throw new OpenAiError(429, 'This key has reached its daily request limit', 'rate_limit_error', 'key_daily_limit')
    }
    const outcome = await callEmbeddingUpstream(c, resolved.alias, resolved.model, inputs, reserve, limit, new Set(), key.userId)
    if ('failure' in outcome) {
      const noAccount = outcome.failure === 'no_account'
      logGatewayFailure(
        c.env, key, requestId, { format: 'embedding', model: resolved.alias, stream: false },
        noAccount ? 'quota' : 'upstream', noAccount ? 429 : (outcome.upstreamStatus && outcome.upstreamStatus < 500 ? 400 : 502),
        noAccount ? 'no_account_quota' : 'upstream_error', started,
      )
      throw new OpenAiError(
        noAccount ? 429 : (outcome.upstreamStatus && outcome.upstreamStatus < 500 ? 400 : 502),
        noAccount ? 'No account has enough neuron quota left today' : (outcome.message ?? 'All accounts failed'),
        noAccount ? 'rate_limit_error' : 'api_error',
        noAccount ? 'insufficient_quota' : 'upstream_error',
      )
    }
    const payload = await outcome.response.json().catch(() => null) as {
      data?: Array<{ index?: number; embedding?: unknown }>
      usage?: { prompt_tokens?: number; total_tokens?: number }
    } | null
    if (!payload || !Array.isArray(payload.data) || payload.data.length === 0) {
      throw new OpenAiError(502, 'Cloudflare returned an unexpected embeddings body', 'api_error', 'upstream_error')
    }
    const usagePrompt = typeof payload.usage?.prompt_tokens === 'number' ? payload.usage.prompt_tokens : promptTokens
    const totalTokens = typeof payload.usage?.total_tokens === 'number' ? payload.usage.total_tokens : usagePrompt
    const actual = Math.max(1, Math.ceil(estimateNeurons(resolved.model, usagePrompt, 0)))
    const now = Date.now()
    await settleNeurons(c.env, key.userId, outcome.acquired.account.row.id, resolved.alias, outcome.acquired.reserved, actual, limit, now)
    await addKeyUsage(c.env, key.id, key.userId, day, actual, totalTokens)
    await markAccountSuccess(c.env, key.userId, outcome.acquired.account.row.id, now)
    await insertGatewayRequest(c.env, {
      id: requestId,
      userId: key.userId,
      keyId: key.id,
      accountId: outcome.acquired.account.row.id,
      day,
      format: 'embedding',
      stream: false,
      model: resolved.alias,
      status: 'success',
      httpStatus: 200,
      reservedNeurons: reserve,
      actualNeurons: actual,
      promptTokens: usagePrompt,
      completionTokens: 0,
      durationMs: now - started,
    })
    const data = payload.data.map((entry, index) => {
      const embedding = Array.isArray(entry.embedding) ? entry.embedding as number[] : []
      return {
        object: 'embedding',
        index: typeof entry.index === 'number' ? entry.index : index,
        embedding: encoding === 'base64' ? float32Base64(embedding) : embedding,
      }
    })
    return openAiJson({
      object: 'list',
      data,
      model: resolved.alias,
      usage: { prompt_tokens: usagePrompt, total_tokens: totalTokens },
    }, 200, corsHeaders(c), requestId)
  } catch (error) {
    if (key) {
      const mapped = errorCodeOf(error)
      logGatewayFailure(c.env, key, requestId, { format: 'embedding', model, stream: false }, 'error', mapped.status, mapped.code, started)
    }
    return openAiError(error, corsHeaders(c), requestId)
  }
}

export async function handle(c: Context<AppBindings>, format: 'chat' | 'responses'): Promise<Response> {
  const started = Date.now()
  const requestId = newId().replace(/-/g, '').slice(0, 24)
  let key: GatewayKeyAuth | null = null
  let request: CanonicalRequest | null = null
  try {
    key = await authenticate(c)
    const body = await readBody(c)
    request = format === 'chat' ? canonicalChatRequest(body) : canonicalResponsesRequest(body)
    if (format === 'responses' && request.previousResponseId) {
      const prior = await readGatewayResponse(c.env, key.userId, request.previousResponseId)
      if (!prior) {
        throw new OpenAiError(
          400,
          'The previous response does not exist or has expired',
          'invalid_request_error',
          'previous_response_not_found',
          'previous_response_id',
        )
      }
      const instructions = request.instructions ?? prior.instructions ?? undefined
      request = {
        ...request,
        messages: chainMessages(prior, request.messages, instructions),
        ...(instructions !== undefined ? { instructions } : {}),
      }
    }
    if (!keyAllowsModel(key, request.alias)) {
      throw new OpenAiError(403, 'This key is not allowed to use that model', 'permission_error', 'model_not_allowed')
    }
    const day = gatewayDay()
    const limit = gatewayLimit(c.env)
    if (!(await consumeKeyRequest(c.env, key, day))) {
      logFailure(c.env, key, request, 'quota', 429, 'key_daily_limit', started, requestId)
      throw new OpenAiError(429, 'This key has reached its daily request limit', 'rate_limit_error', 'key_daily_limit')
    }
    const reserve = reservationFor(request)
    const outcome = await callUpstream(c, request, reserve, limit, new Set(), key.userId)
    if ('failure' in outcome) {
      const noAccount = outcome.failure === 'no_account'
      logFailure(c.env, key, request, 'quota', 429, noAccount ? 'no_account_quota' : 'upstream_error', started, requestId)
      throw new OpenAiError(
        noAccount ? 429 : (outcome.upstreamStatus && outcome.upstreamStatus < 500 ? 400 : 502),
        noAccount ? 'No account has enough neuron quota left today' : (outcome.message ?? 'All accounts failed'),
        noAccount ? 'rate_limit_error' : 'api_error',
        noAccount ? 'insufficient_quota' : 'upstream_error',
      )
    }

    if (request.stream) {
      return format === 'chat'
        ? await proxyChatStream(c, outcome.response, outcome.acquired, request, key, started, requestId)
        : await proxyResponsesStream(c, outcome.response, outcome.acquired, request, key, started, requestId)
    }

    const text = await outcome.response.text()
    let parsed: Record<string, unknown>
    try { parsed = JSON.parse(text) as Record<string, unknown> } catch {
      throw new OpenAiError(502, 'Cloudflare returned an unexpected completion body', 'api_error', 'upstream_error')
    }
    const usage = readUsage(parsed.usage) ?? fallbackUsage(request, completionText(parsed))
    await finalize(c.env, key, {
      request,
      acquired: outcome.acquired,
      at: Date.now(),
      started,
      usage,
      status: 'success',
      httpStatus: 200,
      requestId,
    })
    if (format === 'chat') {
      return chatResponse(parsed, request, corsHeaders(c), requestId)
    }
    const responseBody = responsesResponse(parsed, request, requestId, usage)
    if (request.store) {
      const stored = await storeGatewayResponse(c.env, {
        id: `resp_${requestId}`,
        userId: key.userId,
        keyId: key.id,
        model: request.alias,
        previousResponseId: request.previousResponseId ?? null,
        instructions: request.instructions ?? null,
        canonicalMessages: request.messages,
        outputItems: responseBody.output as Record<string, unknown>[],
        outputText: completionText(parsed),
        usage: { input_tokens: usage.prompt, output_tokens: usage.completion, total_tokens: usage.total },
        metadata: request.metadata ?? null,
      })
      if (!stored.stored) {
        throw new OpenAiError(
          413,
          'This response is too large to store; retry with store=false',
          'invalid_request_error',
          'response_too_large_to_store',
        )
      }
    }
    return openAiJson(responseBody, 200, corsHeaders(c), requestId)
  } catch (error) {
    if (key && request) {
      logFailure(c.env, key, request, 'error', errorCodeOf(error).status, errorCodeOf(error).code, started, requestId)
    }
    return openAiError(error, corsHeaders(c), requestId)
  }
}

export function requestIdOf(): string {
  return newId().replace(/-/g, '').slice(0, 24)
}


