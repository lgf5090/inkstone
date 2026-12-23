import type { Env } from '../../env'
import { ApiError } from '../../lib/errors'
import { sha256Hex } from '../../lib/encoding'
import { readImageSize } from '../../lib/image'
import type { IconJob } from '@shared/development/icons/types'
import { ICON_MAX_PIXELS } from '@shared/development/icons/limits'
import { sanitizeSvgText } from './svg-sanitize'
import { inspectIco, icoSizesToken } from './ico'
import { iconPublicUrl, putIconObject, spriteObjectUrl, userShard } from './r2'
import { getJobAssets, getJobItems, recordJobOutput, setJobItemOutcome, syncJobProgress } from './icons-store-jobs'
import { usageFor } from './icons-store-support'
import { finalizeBrowserJob } from './convert'

const MAX_PNG_OUTPUT_BYTES = 2 * 1024 * 1024
const MAX_ICO_OUTPUT_BYTES = 256 * 1024
const MAX_SPRITE_PNG_BYTES = 8 * 1024 * 1024
const MAX_SPRITE_SVG_BYTES = 4 * 1024 * 1024
const MAX_SPRITE_JSON_BYTES = 2 * 1024 * 1024
const MAX_SPRITE_CSS_BYTES = 512 * 1024
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47]
const CSS_URL_PATTERN = /url\s*\(\s*(['"]?)([^)'"]*)\1\s*\)/gi
const CSS_FORBIDDEN_PATTERN = /<|@import|expression\s*\(|(?:javascript|data|vbscript)\s*:/i

interface PendingWrite {
  outputName: string
  filename: string
  key: string
  bytes: Uint8Array
  contentType: string
}

function hasPngSignature(bytes: Uint8Array): boolean {
  return PNG_SIGNATURE.every((value, index) => bytes[index] === value)
}

function decodeText(bytes: Uint8Array, label: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes)
  } catch {
    throw new ApiError(415, 'icons_invalid_format', `The ${label} is not valid UTF-8`)
  }
}

function assertJobItemOpen(items: Awaited<ReturnType<typeof getJobItems>>, assetId: string): void {
  const item = items.find((entry) => entry.assetId === assetId)
  if (!item) throw ApiError.notFound('The conversion item was not found')
  if (item.status === 'done' || item.status === 'skipped') {
    throw new ApiError(409, 'icons_job_conflict', 'The conversion item is already finished')
  }
}

function validateCss(text: string): void {
  if (CSS_FORBIDDEN_PATTERN.test(text)) throw ApiError.badRequest('The sprite stylesheet contains forbidden content')
  for (const match of text.matchAll(CSS_URL_PATTERN)) {
    const target = (match[2] ?? '').trim()
    if (target !== 'sprite.png' && target !== 'sprite@2x.png') {
      throw ApiError.badRequest('The sprite stylesheet references an external URL')
    }
  }
}

export async function uploadJobOutputs(
  env: Env,
  userId: string,
  job: IconJob,
  assetId: string,
  form: FormData,
): Promise<{ outputs: Record<string, string>; status: IconJob['status'] }> {
  if (job.status === 'canceled') throw new ApiError(409, 'icons_job_canceled', 'The conversion task was canceled')
  if (job.mode !== 'browser') throw new ApiError(409, 'icons_job_conflict', 'This conversion task runs on the server')
  if (job.kind !== 'png' && job.kind !== 'ico') throw ApiError.badRequest('This conversion task does not accept per-icon outputs')
  assertJobItemOpen(await getJobItems(env.DB, userId, job.id), assetId)
  const kind = String(form.get('kind') ?? '')
  if (kind !== job.kind) throw ApiError.badRequest('Unsupported conversion kind')
  const shard = await userShard(userId)
  const writes: PendingWrite[] = []
  let totalBytes = 0

  if (kind === 'png') {
    const options = job.options as Extract<IconJob['options'], { kind: 'png' }>
    const received: File[] = []
    for (const entry of form.entries()) {
      if (entry[1] instanceof File) received.push(entry[1])
    }
    if (!received.length) throw ApiError.badRequest('No output files were uploaded')
    if (received.length > options.sizes.length) throw ApiError.badRequest('Too many output files were uploaded')
    let reported: unknown
    try {
      reported = JSON.parse(String(form.get('sizes') ?? '[]'))
    } catch {
      throw ApiError.badRequest('The PNG sizes are not valid')
    }
    if (!Array.isArray(reported) || reported.length !== received.length) throw ApiError.badRequest('The PNG sizes are not valid')
    const allowed = new Set<number>(options.sizes)
    const seen = new Set<number>()
    for (let index = 0; index < received.length; index += 1) {
      const bytes = new Uint8Array(await received[index]!.arrayBuffer())
      if (bytes.byteLength > MAX_PNG_OUTPUT_BYTES) throw new ApiError(413, 'icons_file_too_large', 'A PNG output is too large')
      if (!hasPngSignature(bytes)) throw new ApiError(415, 'icons_invalid_format', 'A PNG output is not a PNG')
      const size = Number(reported[index])
      if (!Number.isInteger(size) || !allowed.has(size) || seen.has(size)) {
        throw ApiError.badRequest('A PNG output size is not part of the task')
      }
      seen.add(size)
      const info = readImageSize(bytes, 'image/png')
      if (!info || info.width !== size || info.height !== size) {
        throw new ApiError(415, 'icons_invalid_format', 'A PNG output does not match its declared size')
      }
      const sha = await sha256Hex(bytes)
      const key = `development/icons/png/u${shard}/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}-w${size}.png`
      writes.push({ outputName: String(size), filename: String(size), key, bytes, contentType: 'image/png' })
      totalBytes += bytes.byteLength
    }
  } else {
    const file = form.get('file')
    if (!(file instanceof File)) throw ApiError.badRequest('An ICO file is required')
    const bytes = new Uint8Array(await file.arrayBuffer())
    if (bytes.byteLength > MAX_ICO_OUTPUT_BYTES) throw new ApiError(413, 'icons_file_too_large', 'The ICO file is too large')
    const info = inspectIco(bytes)
    const icoOptions = job.options as Extract<IconJob['options'], { kind: 'ico' }>
    if (icoSizesToken(info.sizes) !== icoSizesToken(icoOptions.sizes)) {
      throw new ApiError(415, 'icons_invalid_format', 'The ICO sizes do not match the task')
    }
    const token = icoSizesToken(info.sizes)
    const sha = await sha256Hex(bytes)
    const key = `development/icons/ico/u${shard}/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}-ico-${token}.ico`
    writes.push({ outputName: 'ico', filename: 'ico', key, bytes, contentType: 'image/x-icon' })
    totalBytes += bytes.byteLength
  }

  const usage = await usageFor(env.DB, userId)
  if (usage.usedBytes + totalBytes > usage.quotaBytes) {
    throw new ApiError(413, 'icons_quota_exceeded', 'The icon storage quota is exceeded')
  }
  const outputs: Record<string, string> = {}
  for (const write of writes) {
    await putIconObject(env, write.key, write.bytes, write.contentType)
    await recordJobOutput(env.DB, userId, job.id, assetId, write.outputName, write.key, write.bytes.byteLength, await sha256Hex(write.bytes))
    outputs[write.outputName] = iconPublicUrl(write.key)
  }
  await setJobItemOutcome(env.DB, userId, job.id, assetId, 'done', outputs)
  const counts = await syncJobProgress(env.DB, userId, job.id)
  const status = counts.pending === 0 ? await finalizeBrowserJob(env, userId, job.id) : 'running'
  return { outputs, status }
}

interface SpriteField {
  required: boolean
  filename: string
  contentType: string
  maxBytes: number
}

function spriteFields(job: IconJob): Record<string, SpriteField> {
  const fields: Record<string, SpriteField> = {
    sprite: job.kind === 'sprite_svg'
      ? { required: true, filename: 'sprite.svg', contentType: 'image/svg+xml', maxBytes: MAX_SPRITE_SVG_BYTES }
      : { required: true, filename: 'sprite.png', contentType: 'image/png', maxBytes: MAX_SPRITE_PNG_BYTES },
    index: { required: true, filename: 'sprite.json', contentType: 'application/json', maxBytes: MAX_SPRITE_JSON_BYTES },
  }
  if (job.kind === 'sprite_png') {
    const options = job.options as Extract<IconJob['options'], { kind: 'sprite_png' }>
    fields.css = { required: false, filename: 'sprite.css', contentType: 'text/css', maxBytes: MAX_SPRITE_CSS_BYTES }
    if (options.scss) fields.scss = { required: false, filename: 'sprite.scss', contentType: 'text/x-scss', maxBytes: MAX_SPRITE_CSS_BYTES }
    if (options.scales.includes(2)) fields.sprite2x = { required: false, filename: 'sprite@2x.png', contentType: 'image/png', maxBytes: MAX_SPRITE_PNG_BYTES }
  }
  return fields
}

function validateSpriteFile(field: SpriteField, raw: Uint8Array): Uint8Array {
  if (raw.byteLength > field.maxBytes) throw new ApiError(413, 'icons_file_too_large', 'A sprite output is too large')
  if (field.contentType === 'image/svg+xml') {
    const sanitized = sanitizeSvgText(decodeText(raw, 'sprite SVG'), field.maxBytes)
    return new TextEncoder().encode(sanitized)
  }
  if (field.contentType === 'image/png') {
    if (!hasPngSignature(raw)) throw new ApiError(415, 'icons_invalid_format', 'A sprite output is not a PNG')
    const info = readImageSize(raw, 'image/png')
    if (!info || info.width < 1 || info.height < 1 || info.width > 8192 || info.height > 8192 || info.width * info.height > ICON_MAX_PIXELS) {
      throw new ApiError(415, 'icons_invalid_format', 'A sprite output has invalid dimensions')
    }
    return raw
  }
  if (field.contentType === 'application/json') {
    const text = decodeText(raw, 'sprite index')
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      throw new ApiError(415, 'icons_invalid_format', 'The sprite index is not valid JSON')
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new ApiError(415, 'icons_invalid_format', 'The sprite index is not a JSON object')
    }
    return raw
  }
  validateCss(decodeText(raw, 'sprite stylesheet'))
  return raw
}

export async function uploadSpriteOutputs(
  env: Env,
  userId: string,
  job: IconJob,
  form: FormData,
): Promise<{ outputs: Record<string, string>; status: IconJob['status'] }> {
  if (job.status === 'canceled') throw new ApiError(409, 'icons_job_canceled', 'The conversion task was canceled')
  if (job.mode !== 'browser') throw new ApiError(409, 'icons_job_conflict', 'This conversion task runs on the server')
  if (job.kind !== 'sprite_svg' && job.kind !== 'sprite_png') {
    throw ApiError.badRequest('This conversion task does not produce a sprite')
  }
  const setHash = form.get('setHash')
  if (typeof setHash !== 'string' || !/^[0-9a-f]{64}$/.test(setHash)) throw ApiError.badRequest('The sprite set hash is not valid')
  const fields = spriteFields(job)
  const shard = await userShard(userId)
  const base = `development/icons/sprite/u${shard}/${setHash}`
  const writes: PendingWrite[] = []
  let totalBytes = 0
  for (const [key, value] of form.entries()) {
    if (key === 'setHash') continue
    if (!(value instanceof File) || !fields[key]) throw ApiError.badRequest('An unexpected sprite upload field was received')
  }
  for (const [fieldName, field] of Object.entries(fields)) {
    const value = form.get(fieldName)
    if (!(value instanceof File)) {
      if (field.required) throw ApiError.badRequest('The sprite upload is incomplete')
      continue
    }
    const bytes = validateSpriteFile(field, new Uint8Array(await value.arrayBuffer()))
    writes.push({
      outputName: field.filename,
      filename: field.filename,
      key: `${base}/${field.filename}`,
      bytes,
      contentType: field.contentType,
    })
    totalBytes += bytes.byteLength
  }
  const usage = await usageFor(env.DB, userId)
  if (usage.usedBytes + totalBytes > usage.quotaBytes) {
    throw new ApiError(413, 'icons_quota_exceeded', 'The icon storage quota is exceeded')
  }
  const outputs: Record<string, string> = {}
  for (const write of writes) {
    await putIconObject(env, write.key, write.bytes, write.contentType)
    await recordJobOutput(env.DB, userId, job.id, job.id, write.outputName, write.key, write.bytes.byteLength, await sha256Hex(write.bytes))
    outputs[write.filename.replace(/\.|@/g, '_')] = spriteObjectUrl(shard, setHash, write.filename)
  }
  const assets = await getJobAssets(env.DB, userId, job.id, true)
  for (const asset of assets) await setJobItemOutcome(env.DB, userId, job.id, asset.id, 'done', outputs)
  const status = await finalizeBrowserJob(env, userId, job.id)
  return { outputs, status }
}