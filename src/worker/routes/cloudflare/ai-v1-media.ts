/**
 * `/api/cloudflare/v1` media and utility routes: image generation, speech synthesis, translation,
 * embeddings, rerank and audio transcription. Each reserves neurons up front and settles the estimate
 * against the reader's daily allowance.
 */
import { Hono } from 'hono'
import type { AppBindings } from '../../env'
import { ApiError } from '../../lib/errors'
import { toBase64 } from '../../lib/encoding'
import { newId } from '../../lib/id'
import { createAuditLog } from '../../cloudflare/audit'
import {
  estimateImageNeurons,
  estimateTranslationNeurons,
  estimateTtsNeurons,
} from '../../cloudflare/pricing'
import { incrementQuota } from '../../cloudflare/quota'
import {
  buildTtsCfBody,
  getModelInputSchema,
  type TtsAdvancedOptions,
} from '../../cloudflare/ai-models'
import {
  MAX_PROMPT_CHARS,
  MAX_IMAGE_INPUT_CHARS,
  MAX_TTS_CHARS,
  MAX_TRANSLATION_CHARS,
  NON_STREAM_TIMEOUT_MS,
  MAX_ERROR_CHARS,
  WHITE_MASK_PNG,
  readJsonBody,
  asRecord,
  readAccountId,
  readModel,
  readText,
  readOptionalText,
  readOptionalNumber,
  hasAiAccount,
  chooseAiAccount,
  runPath,
  postJson,
  quotaExceededError,
  notConfiguredError,
  runWithAiAccount,
} from './ai-v1-shared'

export const aiV1MediaRouter = new Hono<AppBindings>()

function readImageBody(body: Record<string, unknown>, model: string): Record<string, unknown> {
  const prompt = readText(body.prompt, 'prompt', MAX_PROMPT_CHARS)
  const image = readOptionalText(body.image, 'image', MAX_IMAGE_INPUT_CHARS)
  const numSteps = readOptionalNumber(body.num_steps, 'num_steps', 1, 50)
  const width = readOptionalNumber(body.width, 'width', 64, 2048)
  const height = readOptionalNumber(body.height, 'height', 64, 2048)
  const guidance = readOptionalNumber(body.guidance, 'guidance', 0, 30)
  const strength = readOptionalNumber(body.strength, 'strength', 0, 1)
  const negativePrompt = readOptionalText(body.negative_prompt, 'negative_prompt', MAX_PROMPT_CHARS)

  const cfBody: Record<string, unknown> = { prompt }
  const isFlux = model.includes('flux')
  const isSd = model.includes('stable-diffusion')

  if (isFlux) {
    if (numSteps !== undefined) cfBody.steps = Math.round(numSteps)
  } else if (isSd) {
    if (image) {
      cfBody.image_b64 = image
      // SDXL's image-to-image mode refuses a request without a mask; white means "may change anywhere".
      cfBody.mask_image = WHITE_MASK_PNG
    }
    if (width !== undefined) cfBody.width = Math.round(width)
    if (height !== undefined) cfBody.height = Math.round(height)
    if (numSteps !== undefined) cfBody.num_steps = Math.round(numSteps)
    if (guidance !== undefined) cfBody.guidance = guidance
    if (negativePrompt) cfBody.negative_prompt = negativePrompt
    if (strength !== undefined) cfBody.strength = strength
  } else {
    if (image) cfBody.image = image
    if (width !== undefined) cfBody.width = Math.round(width)
    if (height !== undefined) cfBody.height = Math.round(height)
    if (numSteps !== undefined) cfBody.num_steps = Math.round(numSteps)
    if (guidance !== undefined) cfBody.guidance = guidance
    if (negativePrompt) cfBody.negative_prompt = negativePrompt
  }

  return cfBody
}

/** Flux 2 accepts multipart only; its fields are prompt and steps. */
function buildImageRequest(
  model: string,
  cfBody: Record<string, unknown>,
): { body: string; contentType: string } {
  if (!model.includes('flux-2')) {
    return { body: JSON.stringify(cfBody), contentType: 'application/json' }
  }
  const boundary = `----InkstoneBoundary${newId()}`
  const addField = (name: string, value: string): string => (
    `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`
  )
  let body = addField('prompt', String(cfBody.prompt ?? ''))
  if (cfBody.steps !== undefined) body += addField('steps', String(cfBody.steps))
  body += `--${boundary}--\r\n`
  return { body, contentType: `multipart/form-data; boundary=${boundary}` }
}

const BASE64_RE = /^[A-Za-z0-9+/=\s]+$/

async function readImageResponse(response: Response): Promise<string> {
  const contentType = response.headers.get('content-type') ?? ''
  if (contentType.includes('image/') || contentType.includes('octet-stream')) {
    return toBase64(await response.arrayBuffer())
  }
  const text = await response.text()
  if (contentType.includes('json') || text.trim().startsWith('{')) {
    let parsed: Record<string, unknown> | null = null
    try {
      parsed = asRecord(JSON.parse(text))
    } catch {
      parsed = null
    }
    if (!parsed) {
      throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare answered with something that is not JSON')
    }
    if (parsed.success === false) return throwUpstreamBody(parsed, 'Cloudflare image generation failed')
    const result = asRecord(parsed.result)
    const images = result?.images
    const image = result?.image
      ?? parsed.image
      ?? (Array.isArray(images) ? images.find((entry): entry is string => typeof entry === 'string') : undefined)
    return typeof image === 'string' ? image : ''
  }
  if (text.trim().length > 100 && BASE64_RE.test(text.trim())) return text.trim()
  try {
    const parsed = asRecord(JSON.parse(text))
    const result = asRecord(parsed?.result)
    return typeof result?.image === 'string' ? result.image : ''
  } catch {
    return toBase64(new TextEncoder().encode(text))
  }
}

function throwUpstreamBody(parsed: Record<string, unknown>, fallback: string): never {
  const errors = parsed.errors
  const message = Array.isArray(errors) ? asRecord(errors[0])?.message : undefined
  throw new ApiError(
    502,
    'cloudflare_upstream',
    typeof message === 'string' ? message.slice(0, MAX_ERROR_CHARS) : fallback,
  )
}

aiV1MediaRouter.post('/images/generations', async (c) => {
  const userId = c.get('userId')
  const body = await readJsonBody(c)
  const model = readModel(body.model)
  const cfBody = readImageBody(body, model)
  const request = buildImageRequest(model, cfBody)
  const accountId = readAccountId(body.accountId)
  const rid = newId().slice(0, 8)

  const reserve = estimateImageNeurons(model)
  const result = await runWithAiAccount(c.env, userId, accountId, model, reserve, async (account) => {
    const response = await postJson(
      account,
      runPath(account, model),
      request.body,
      NON_STREAM_TIMEOUT_MS,
      undefined,
      { 'Content-Type': request.contentType },
    )
    if (!response.ok) {
      return { ok: false, failure: { status: response.status, body: await response.text() } }
    }
    const b64 = await readImageResponse(response)
    if (!b64) throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare returned no image')
    const neurons = estimateImageNeurons(model)
    await incrementQuota(c.env, userId, account.row.id, 'ai_neurons', neurons)
    await createAuditLog(
      c.env,
      userId,
      account.row.id,
      'ai_image_generation',
      model,
      `[${rid}] ${body.image ? 'image-to-image' : 'text-to-image'} neurons=${neurons}`,
      'success',
    )
    return {
      ok: true,
      neurons,
      value: {
        created: Math.floor(Date.now() / 1000),
        data: [{ b64_json: b64, neurons }],
      },
    }
  })

  return c.json(result)
})

// ---------------------------------------------------------------------------------------------
// POST /v1/audio/speech
// ---------------------------------------------------------------------------------------------

function readTtsOptions(body: Record<string, unknown>): TtsAdvancedOptions {
  const encoding = readOptionalText(body.encoding, 'encoding', 40)
  const container = readOptionalText(body.container, 'container', 40)
  const lang = readOptionalText(body.lang, 'lang', 40)
  const sampleRate = readOptionalNumber(body.sample_rate, 'sample_rate', 1, 192_000)
  const bitRate = readOptionalNumber(body.bit_rate, 'bit_rate', 1, 512_000)
  return {
    ...(encoding ? { encoding } : {}),
    ...(container ? { container } : {}),
    ...(lang ? { lang } : {}),
    ...(sampleRate !== undefined ? { sample_rate: sampleRate } : {}),
    ...(bitRate !== undefined ? { bit_rate: bitRate } : {}),
  }
}

function findBase64Audio(value: unknown, depth = 0): string {
  if (depth > 5 || value === null || value === undefined) return ''
  if (typeof value === 'string') {
    return value.length > 50 && BASE64_RE.test(value) ? value : ''
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      const found = findBase64Audio(entry, depth + 1)
      if (found) return found
    }
    return ''
  }
  const record = asRecord(value)
  if (!record) return ''
  if (typeof record.audio === 'string' && record.audio.length > 50) return record.audio
  for (const entry of Object.values(record)) {
    const found = findBase64Audio(entry, depth + 1)
    if (found) return found
  }
  return ''
}

async function readAudioResponse(response: Response): Promise<{ audio: string; contentType: string }> {
  const rawContentType = response.headers.get('content-type') ?? 'audio/mpeg'
  if (rawContentType.includes('json')) {
    const text = await response.text()
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare answered with something that is not JSON')
    }
    return { audio: findBase64Audio(parsed), contentType: 'audio/mpeg' }
  }
  return {
    audio: toBase64(await response.arrayBuffer()),
    contentType: rawContentType.startsWith('audio/') ? rawContentType : 'audio/mpeg',
  }
}

aiV1MediaRouter.post('/audio/speech', async (c) => {
  const userId = c.get('userId')
  const body = await readJsonBody(c)
  const model = readModel(body.model)
  const input = readText(body.input, 'input', MAX_TTS_CHARS)
  const voice = readOptionalText(body.voice, 'voice', 100)
  const accountId = readAccountId(body.accountId)
  const rid = newId().slice(0, 8)

  const target = await chooseAiAccount(c.env, userId, accountId, new Set())
  if (!target) {
    const exhausted = await hasAiAccount(c.env, userId)
    throw exhausted ? quotaExceededError() : notConfiguredError()
  }

  // The schema decides the text field and the speaker enum, so it is read from the account that is
  // about to speak; a rotated account receives the same body, which Cloudflare accepts for the model.
  const schema = await getModelInputSchema(target, model)
  const { body: cfBody, speaker } = buildTtsCfBody(
    schema,
    model,
    input,
    voice,
    readTtsOptions(body),
  )

  const result = await runWithAiAccount(c.env, userId, accountId, model, estimateTtsNeurons(input, model), async (account) => {
    const response = await postJson(account, runPath(account, model), cfBody, NON_STREAM_TIMEOUT_MS)
    if (!response.ok) {
      return { ok: false, failure: { status: response.status, body: await response.text() } }
    }
    const audio = await readAudioResponse(response)
    if (!audio.audio) {
      throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare returned no audio')
    }
    const neurons = estimateTtsNeurons(input, model)
    await incrementQuota(c.env, userId, account.row.id, 'ai_neurons', neurons)
    await createAuditLog(
      c.env,
      userId,
      account.row.id,
      'ai_tts_generation',
      model,
      `[${rid}] chars=${input.length} speaker=${speaker ?? ''} neurons=${neurons}`,
      'success',
    )
    return {
      ok: true,
      neurons,
      value: {
        data: [{ audio: audio.audio, content_type: audio.contentType, neurons }],
      },
    }
  }, target)

  return c.json(result)
})

// ---------------------------------------------------------------------------------------------
// POST /v1/translations
// ---------------------------------------------------------------------------------------------

aiV1MediaRouter.post('/translations', async (c) => {
  const userId = c.get('userId')
  const body = await readJsonBody(c)
  const model = readModel(body.model)
  const text = readText(body.text, 'text', MAX_TRANSLATION_CHARS)
  const targetLang = readText(body.target_lang, 'target_lang', 40)
  const sourceLang = readOptionalText(body.source_lang, 'source_lang', 40)
  const accountId = readAccountId(body.accountId)
  const rid = newId().slice(0, 8)

  const indic = model.includes('indictrans2')
  const cfBody: Record<string, unknown> = indic
    ? { text, target_language: targetLang }
    : { text, source_lang: sourceLang ?? 'en', target_lang: targetLang }

  const result = await runWithAiAccount(c.env, userId, accountId, model, estimateTranslationNeurons(text, model), async (account) => {
    const response = await postJson(account, runPath(account, model), cfBody, NON_STREAM_TIMEOUT_MS)
    if (!response.ok) {
      return { ok: false, failure: { status: response.status, body: await response.text() } }
    }
    const parsed = asRecord(await response.json().catch(() => null))
    const nested = asRecord(parsed?.result)
    const translations = nested?.translations
    const translated = indic
      ? (Array.isArray(translations) && typeof translations[0] === 'string' ? translations[0] : '')
      : (typeof nested?.translated_text === 'string' && nested.translated_text)
        || (typeof nested?.output === 'string' && nested.output)
        || (typeof parsed?.translated_text === 'string' ? parsed.translated_text : '')
    if (!translated) throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare returned no translation')
    const neurons = estimateTranslationNeurons(text, model)
    await incrementQuota(c.env, userId, account.row.id, 'ai_neurons', neurons)
    await createAuditLog(
      c.env,
      userId,
      account.row.id,
      'ai_translation',
      model,
      `[${rid}] chars=${text.length} source=${sourceLang ?? 'auto'} target=${targetLang} neurons=${neurons}`,
      'success',
    )
    return {
      ok: true,
      neurons,
      value: {
        data: [{ translated_text: translated, neurons }],
      },
    }
  })

  return c.json(result)
})

// ---------------------------------------------------------------------------------------------
// Embeddings, reranking and speech-to-text
// ---------------------------------------------------------------------------------------------

const EMBEDDING_MODELS = new Set([
  '@cf/baai/bge-small-en-v1.5',
  '@cf/baai/bge-base-en-v1.5',
  '@cf/baai/bge-large-en-v1.5',
  '@cf/baai/bge-m3',
])
const RERANK_MODEL = '@cf/baai/bge-reranker-base'
const TRANSCRIBE_MODEL = '@cf/openai/whisper-large-v3-turbo'

function embeddingModel(value: unknown): string {
  if (value === undefined || value === null || value === '') return '@cf/baai/bge-small-en-v1.5'
  if (typeof value !== 'string' || !EMBEDDING_MODELS.has(value)) {
    throw ApiError.badRequest(`model must be one of ${[...EMBEDDING_MODELS].join(', ')}`)
  }
  return value
}

function estimateTextNeurons(chars: number): number {
  return Math.max(1, Math.ceil(chars / 1000))
}

aiV1MediaRouter.post('/embeddings', async (c) => {
  const userId = c.get('userId')
  const body = await readJsonBody(c)
  const model = embeddingModel(body.model)
  const rawInput = body.input
  const texts = Array.isArray(rawInput)
    ? rawInput.map((item) => readText(item, 'input', MAX_TTS_CHARS))
    : [readText(rawInput, 'input', MAX_TTS_CHARS)]
  if (texts.length === 0) throw ApiError.badRequest('input must contain at least one string')
  if (texts.length > 100) throw ApiError.badRequest('input may contain at most 100 strings')
  const totalChars = texts.reduce((sum, text) => sum + text.length, 0)
  const neurons = estimateTextNeurons(totalChars)
  const rid = newId().slice(0, 8)

  const result = await runWithAiAccount(c.env, userId, readAccountId(body.accountId), model, neurons, async (account) => {
    const response = await postJson(account, runPath(account, model), { text: texts }, NON_STREAM_TIMEOUT_MS)
    if (!response.ok) {
      return { ok: false, failure: { status: response.status, body: await response.text() } }
    }
    let parsed: unknown
    try {
      parsed = await response.json()
    } catch {
      throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare answered with something that is not JSON')
    }
    const first = asRecord(parsed) ?? {}
    const inner = asRecord(first.result) ?? {}
    const data = Array.isArray(inner.data) ? inner.data : Array.isArray(first.data) ? first.data : null
    if (!data) throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare returned no embeddings')
    await incrementQuota(c.env, userId, account.row.id, 'ai_neurons', neurons)
    await createAuditLog(
      c.env,
      userId,
      account.row.id,
      'ai_embeddings',
      model,
      `[${rid}] inputs=${texts.length} chars=${totalChars} neurons=${neurons}`,
      'success',
    )
    return {
      ok: true,
      neurons,
      value: {
        object: 'list',
        model,
        data: data.map((embedding, index) => ({ object: 'embedding', index, embedding })),
        usage: { prompt_tokens: totalChars, total_tokens: totalChars },
      },
    }
  })

  return c.json(result)
})

aiV1MediaRouter.post('/rerank', async (c) => {
  const userId = c.get('userId')
  const body = await readJsonBody(c)
  const query = readText(body.query, 'query', MAX_TTS_CHARS)
  if (!Array.isArray(body.documents) || body.documents.length === 0 || body.documents.length > 100) {
    throw ApiError.badRequest('documents must be an array of 1 to 100 strings')
  }
  const documents = body.documents.map((item) => readText(item, 'document', MAX_TTS_CHARS))
  const topN = body.top_n === undefined ? documents.length : Number(body.top_n)
  if (!Number.isInteger(topN) || topN < 1 || topN > documents.length) {
    throw ApiError.badRequest('top_n must be an integer between 1 and the number of documents')
  }
  const neurons = estimateTextNeurons(query.length + documents.reduce((sum, text) => sum + text.length, 0))
  const rid = newId().slice(0, 8)

  const result = await runWithAiAccount(c.env, userId, readAccountId(body.accountId), RERANK_MODEL, neurons, async (account) => {
    const response = await postJson(
      account,
      runPath(account, RERANK_MODEL),
      { query, contexts: documents.map((text) => ({ text })) },
      NON_STREAM_TIMEOUT_MS,
    )
    if (!response.ok) {
      return { ok: false, failure: { status: response.status, body: await response.text() } }
    }
    let parsed: unknown
    try {
      parsed = await response.json()
    } catch {
      throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare answered with something that is not JSON')
    }
    const first = asRecord(parsed) ?? {}
    const inner = asRecord(first.result) ?? {}
    const scores = Array.isArray(inner.response)
      ? inner.response
      : Array.isArray(first.response)
        ? first.response
        : null
    if (!scores) throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare returned no reranking scores')
    const results = scores
      .map((entry) => {
        const row = asRecord(entry) ?? {}
        return { index: Number(row.id), relevance_score: Number(row.score) }
      })
      .filter((row) => Number.isInteger(row.index) && row.index >= 0 && row.index < documents.length)
      .sort((a, b) => b.relevance_score - a.relevance_score)
      .slice(0, topN)
    await incrementQuota(c.env, userId, account.row.id, 'ai_neurons', neurons)
    await createAuditLog(
      c.env,
      userId,
      account.row.id,
      'ai_rerank',
      RERANK_MODEL,
      `[${rid}] documents=${documents.length} top_n=${topN} neurons=${neurons}`,
      'success',
    )
    return { ok: true, neurons, value: { model: RERANK_MODEL, results } }
  })

  return c.json(result)
})

aiV1MediaRouter.post('/audio/transcriptions', async (c) => {
  const userId = c.get('userId')
  const body = await readJsonBody(c)
  const audio = readText(body.audio, 'audio', 28 * 1024 * 1024)
  const language = readOptionalText(body.language, 'language', 16)
  const neurons = 50
  const rid = newId().slice(0, 8)

  const result = await runWithAiAccount(c.env, userId, readAccountId(body.accountId), TRANSCRIBE_MODEL, neurons, async (account) => {
    const response = await postJson(
      account,
      runPath(account, TRANSCRIBE_MODEL),
      { audio, ...(language ? { language } : {}) },
      NON_STREAM_TIMEOUT_MS,
    )
    if (!response.ok) {
      return { ok: false, failure: { status: response.status, body: await response.text() } }
    }
    let parsed: unknown
    try {
      parsed = await response.json()
    } catch {
      throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare answered with something that is not JSON')
    }
    const first = asRecord(parsed) ?? {}
    const inner = asRecord(first.result) ?? {}
    const text = typeof inner.text === 'string' ? inner.text : typeof first.text === 'string' ? first.text : ''
    if (!text) throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare returned no transcription')
    const words = Array.isArray(inner.words) ? inner.words : Array.isArray(first.words) ? first.words : []
    await incrementQuota(c.env, userId, account.row.id, 'ai_neurons', neurons)
    await createAuditLog(
      c.env,
      userId,
      account.row.id,
      'ai_transcription',
      TRANSCRIBE_MODEL,
      `[${rid}] chars=${audio.length} language=${language ?? 'auto'} neurons=${neurons}`,
      'success',
    )
    return { ok: true, neurons, value: { text, words, model: TRANSCRIBE_MODEL } }
  })

  return c.json(result)
})
