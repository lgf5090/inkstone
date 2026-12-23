import { Hono, type Context } from 'hono'
import { z } from 'zod'
import {
  CreateQrRecordSchema,
  CreateQrTemplateSchema,
  MAX_QR_OPTIONS_JSON_CHARS,
  QueryQrRecordsSchema,
  QrStylingOptionsSchema,
  QrTemplateCategorySchema,
  UpdateQrSettingsSchema,
  UpdateQrTemplateSchema,
} from '@shared/tools/qrcode/schemas'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { requireAuth } from '../middleware/auth'
import { createMinuteBudget } from '../lib/rate-limit'
import { hasExpectedImageSignature } from '../lib/image'
import {
  deleteQrCodeFromR2,
  getQrContentType,
  normalizeQrFormat,
  readQrCodeFromR2,
  uploadQrCodeToR2,
} from '../tools/qrcode/r2'
import { QrCodeStore } from '../tools/qrcode/store'

export const toolsQrcodeRoutes = new Hono<AppBindings>()

toolsQrcodeRoutes.use('*', requireAuth)

/** Comfortable for a design session; a scripted loop against the store is not. */
const WRITE_BUDGET_PER_MINUTE = 60
const READ_BUDGET_PER_MINUTE = 120
const writeBudget = createMinuteBudget(WRITE_BUDGET_PER_MINUTE, 'Too many QR changes at once. Try again in a minute.')
const readBudget = createMinuteBudget(READ_BUDGET_PER_MINUTE, 'Too many QR reads at once. Try again in a minute.')

/** A QR raster is tens of kilobytes; this is a brake on payloads that would not fit an isolate. */
const MAX_QR_UPLOAD_BYTES = 4 * 1024 * 1024
const MAX_QR_BASE64_CHARS = Math.ceil((MAX_QR_UPLOAD_BYTES / 3) * 4) + 64

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/

/** Ids reach an R2 key and a primary key, so they are matched rather than sanitised. */
function requireSafeId(raw: string | undefined): string {
  if (!raw || !SAFE_ID.test(raw)) {
    throw ApiError.badRequest('Invalid id')
  }
  return raw
}

/** Constructs that turn a passive vector image into a script host or a tracking pixel. */
const SVG_FORBIDDEN_PATTERNS = [
  /<\s*script\b/i,
  /\son[a-z]+\s*=/i,
  /<\s*foreignObject\b/i,
  /javascript:/i,
  /vbscript:/i,
  /<\s*(?:iframe|embed|object)\b/i,
  /<!ENTITY/i,
  /(?:xlink:)?href\s*=\s*["']\s*(?:(?:https?:)?\/\/)/i,
  /url\s*\(\s*["']?\s*(?:(?:https?:)?\/\/)/i,
  /@import/i,
]

/**
 * Stored files are served back to the browser, so the bytes have to be the image the record claims.
 * Raster payloads are checked by signature; SVG must start as a root <svg> document and carry no
 * script-capable or external-reference constructs, so a downloaded file is safe outside our CSP too.
 */
function requireStorableImage(bytes: Uint8Array, mime: string): void {
  if (bytes.length > MAX_QR_UPLOAD_BYTES) {
    throw ApiError.badRequest('Image too large')
  }
  if (mime === 'image/svg+xml') {
    const text = new TextDecoder().decode(bytes)
    if (!/^\s*(<\?xml[\s\S]*?\?>\s*)?<svg[\s>]/i.test(text)) {
      throw ApiError.badRequest('Unsupported image payload')
    }
    if (SVG_FORBIDDEN_PATTERNS.some((pattern) => pattern.test(text))) {
      throw ApiError.badRequest('Unsupported image payload')
    }
    return
  }
  if (!hasExpectedImageSignature(bytes, mime)) {
    throw ApiError.badRequest('Unsupported image payload')
  }
}

function fileHeaders(contentType: string, size: number): HeadersInit {
  const headers: Record<string, string> = {
    'Content-Type': contentType,
    'Content-Length': String(size),
    'X-Content-Type-Options': 'nosniff',
    // Private: these are a member's own codes, some of them encoding a Wi-Fi password.
    'Cache-Control': 'private, no-store',
  }
  if (contentType === 'image/svg+xml') {
    headers['Content-Security-Policy'] = "default-src 'none'; img-src 'none'; style-src 'none'; script-src 'none'; sandbox"
  }
  return headers
}

function getUserId(c: Context<AppBindings>): string {
  const user = c.get('user')
  const userId = user?.id || c.get('userId')
  if (!userId) {
    throw ApiError.unauthenticated()
  }
  return userId
}

function getStore(c: Context<AppBindings>): QrCodeStore {
  return new QrCodeStore(c.env.DB, getUserId(c))
}

async function parseBody<T>(c: Context<AppBindings>, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown
  try {
    raw = await c.req.json()
  } catch {
    throw ApiError.badRequest('Invalid JSON body')
  }
  const result = schema.safeParse(raw)
  if (!result.success) {
    throw ApiError.badRequest('Invalid request body')
  }
  return result.data
}

/**
 * Styling arrives either as a structured object or as a JSON string. Both paths go through the same
 * strict schema and size budget so an oversized or unknown-keyed blob never reaches D1.
 */
function resolveOptionsJson(options: unknown, optionsJson?: string): string {
  let value: unknown
  if (options !== undefined) {
    value = options
  } else if (optionsJson) {
    try {
      value = JSON.parse(optionsJson)
    } catch {
      throw ApiError.badRequest('Invalid options JSON')
    }
  } else {
    return '{}'
  }
  const parsed = QrStylingOptionsSchema.safeParse(value)
  if (!parsed.success) {
    throw ApiError.badRequest('Invalid QR options')
  }
  const serialized = JSON.stringify(parsed.data)
  if (serialized.length > MAX_QR_OPTIONS_JSON_CHARS) {
    throw ApiError.badRequest('QR options too large')
  }
  return serialized
}

function decodeBase64OrDataUrl(data: string): { bytes: Uint8Array; contentType?: string } {
  if (!data.startsWith('data:')) {
    const head = data.slice(0, 512)
    if (/^\s*(<\?xml[\s\S]*?\?>\s*)?<svg[\s>]/i.test(head)) {
      return {
        bytes: new TextEncoder().encode(data),
        contentType: 'image/svg+xml',
      }
    }
  }

  let raw = data
  let contentType: string | undefined
  const match = data.match(/^data:([^;]+);base64,(.*)$/s)
  if (match) {
    contentType = match[1]
    raw = match[2]
  }

  try {
    const binary = atob(raw.trim())
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i)
    }
    return { bytes, contentType }
  } catch {
    throw ApiError.badRequest('Invalid base64 payload')
  }
}

toolsQrcodeRoutes.get('/records', async (c) => {
  readBudget(getUserId(c))
  const store = getStore(c)
  const query = QueryQrRecordsSchema.safeParse(c.req.query())
  if (!query.success) {
    throw ApiError.badRequest('Invalid query parameters')
  }

  const result = await store.listRecords(query.data)
  return c.json({ ok: true, data: result })
})

toolsQrcodeRoutes.post('/records', async (c) => {
  const store = getStore(c)
  const userId = getUserId(c)
  writeBudget(userId)
  const body = await parseBody(c, CreateQrRecordSchema)

  if (body.fileData && body.fileData.length > MAX_QR_BASE64_CHARS) {
    throw ApiError.badRequest('Image too large')
  }

  const recordId = body.id ? requireSafeId(body.id) : crypto.randomUUID()
  if (body.id && (await store.getRecord(recordId))) {
    throw ApiError.conflict('Record already exists')
  }
  const optionsJson = resolveOptionsJson(body.options, body.optionsJson)

  let r2Key = ''
  let fileSize = body.fileSize || 0

  if (body.fileData) {
    const { bytes } = decodeBase64OrDataUrl(body.fileData)
    requireStorableImage(bytes, getQrContentType(body.fileType))
    const uploaded = await uploadQrCodeToR2(
      c.env.FILES,
      userId,
      recordId,
      body.fileType,
      bytes,
    )
    r2Key = uploaded.key
    fileSize = uploaded.size
  }

  const record = await store.createRecord({
    id: recordId,
    title: body.title,
    contentType: body.contentType,
    contentRaw: body.contentRaw,
    optionsJson,
    r2Key,
    fileType: normalizeQrFormat(body.fileType),
    fileSize,
    width: body.width,
    height: body.height,
  })

  return c.json({ ok: true, data: record }, 201)
})

toolsQrcodeRoutes.get('/records/:id', async (c) => {
  readBudget(getUserId(c))
  const store = getStore(c)
  const record = await store.getRecord(requireSafeId(c.req.param('id')))
  if (!record) {
    throw ApiError.notFound('Record not found')
  }
  return c.json({ ok: true, data: record })
})

toolsQrcodeRoutes.delete('/records/:id', async (c) => {
  const store = getStore(c)
  writeBudget(getUserId(c))
  const id = requireSafeId(c.req.param('id'))
  const deleted = await store.deleteRecord(id)
  if (!deleted) {
    throw ApiError.notFound('Record not found')
  }

  if (deleted.r2Key && c.env.FILES) {
    await deleteQrCodeFromR2(c.env.FILES, deleted.r2Key)
  }

  return c.json({ ok: true })
})

toolsQrcodeRoutes.get('/records/:id/file', async (c) => {
  readBudget(getUserId(c))
  const store = getStore(c)
  const record = await store.getRecord(requireSafeId(c.req.param('id')))
  if (!record) {
    throw ApiError.notFound('Record not found')
  }

  if (!record.r2Key) {
    throw ApiError.notFound('File not associated with this record')
  }

  const obj = await readQrCodeFromR2(c.env.FILES, record.r2Key)
  if (!obj) {
    throw ApiError.notFound('File not found in storage')
  }

  const contentType = getQrContentType(record.fileType)
  return new Response(obj.body, {
    headers: fileHeaders(contentType, obj.size),
  })
})

toolsQrcodeRoutes.get('/templates', async (c) => {
  readBudget(getUserId(c))
  const store = getStore(c)
  const rawCategory = c.req.query('category')
  let category: string | undefined
  if (rawCategory !== undefined && rawCategory !== '') {
    const parsed = QrTemplateCategorySchema.safeParse(rawCategory)
    if (!parsed.success) {
      throw ApiError.badRequest('Invalid category')
    }
    category = parsed.data
  }
  const templates = await store.listTemplates(category)
  return c.json({ ok: true, data: templates })
})

toolsQrcodeRoutes.post('/templates', async (c) => {
  const store = getStore(c)
  writeBudget(getUserId(c))
  const body = await parseBody(c, CreateQrTemplateSchema)
  const optionsJson = resolveOptionsJson(body.options, body.optionsJson)

  const template = await store.createTemplate({
    id: body.id,
    name: body.name,
    category: body.category,
    previewSvg: body.previewSvg,
    optionsJson,
    sort: body.sort,
  })

  return c.json({ ok: true, data: template }, 201)
})

toolsQrcodeRoutes.put('/templates/:id', async (c) => {
  const store = getStore(c)
  writeBudget(getUserId(c))
  const body = await parseBody(c, UpdateQrTemplateSchema)
  const optionsJson =
    body.options !== undefined || body.optionsJson !== undefined
      ? resolveOptionsJson(body.options, body.optionsJson)
      : undefined

  const template = await store.updateTemplate(requireSafeId(c.req.param('id')), {
    name: body.name,
    category: body.category,
    previewSvg: body.previewSvg,
    optionsJson,
    sort: body.sort,
  })

  return c.json({ ok: true, data: template })
})

toolsQrcodeRoutes.delete('/templates/:id', async (c) => {
  const store = getStore(c)
  writeBudget(getUserId(c))
  await store.deleteTemplate(requireSafeId(c.req.param('id')))
  return c.json({ ok: true })
})

toolsQrcodeRoutes.get('/settings', async (c) => {
  readBudget(getUserId(c))
  const store = getStore(c)
  const settings = await store.getSettings()
  return c.json({ ok: true, data: settings })
})

toolsQrcodeRoutes.put('/settings', async (c) => {
  const store = getStore(c)
  writeBudget(getUserId(c))
  const body = await parseBody(c, UpdateQrSettingsSchema)
  const settings = await store.saveSettings(body)
  return c.json({ ok: true, data: settings })
})
