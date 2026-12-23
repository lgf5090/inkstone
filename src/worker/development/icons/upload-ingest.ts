import type { Env } from '../../env'
import type { IconUploadResult } from '@shared/development/icons/types'
import { iconFormatFromMime } from '@shared/development/icons/formats'
import { ICON_MAX_PIXELS } from '@shared/development/icons/limits'
import { ApiError } from '../../lib/errors'
import { newId } from '../../lib/id'
import { sha256Hex } from '../../lib/encoding'
import { readImageSize, hasReasonableImageDimensions, hasExpectedImageSignature } from '../../lib/image'
import {
  assertCollectionOwned,
  ensureSettings,
  findAssetBySha,
  getAsset,
  insertAsset,
  usageFor,
} from './store'
import {
  iconObjectKey,
  iconThumbKey,
  putIconObject,
  userShard,
} from './r2'
import { optimizeSvgText, readSvgGeometry, sanitizeSvgText } from './svg-sanitize'
import { webpThumbnail } from './raster'
import { detectColorMode } from './import'
import { reviveDeletedAsset } from './trash'
import { snapshotAssetRevision } from './revisions'

export interface StoreIconInput {
  raw: Uint8Array
  mime: string
  filename: string
  collectionIdRaw?: string | null
  optimize?: boolean
  license?: string
  author?: string
  sourceUrl?: string
  providedName?: string
}

export async function storeIconBytes(c: { env: Env }, uid: string, input: StoreIconInput): Promise<{ result: IconUploadResult; created: boolean }> {
  const settings = await ensureSettings(c.env.DB, uid)
  const format = iconFormatFromMime(input.mime)
  if (!format) throw new ApiError(415, 'icons_invalid_format', 'Unsupported icon format')
  const limit = format === 'svg' ? settings.maxSvgBytes : settings.maxRasterBytes
  if (input.raw.byteLength > limit) throw new ApiError(413, 'icons_file_too_large', 'The icon exceeds the configured size limit')
  if (format !== 'svg' && !hasExpectedImageSignature(input.raw, input.mime)) throw new ApiError(415, 'icons_invalid_format', 'The image signature is not valid')
  let content: Uint8Array
  let width: number | null = null
  let height: number | null = null
  let viewBox: string | null = null
  if (format === 'svg') {
    const rawSvg = new TextDecoder().decode(input.raw)
    const cleanSvg = sanitizeSvgText(rawSvg, settings.maxSvgBytes)
    const sanitized = input.optimize ? optimizeSvgText(cleanSvg, settings.maxSvgBytes, 'safe').svg : cleanSvg
    const geometry = readSvgGeometry(sanitized)
    width = geometry.width ?? 24
    height = geometry.height ?? 24
    viewBox = geometry.viewBox ?? `0 0 ${width} ${height}`
    content = new TextEncoder().encode(sanitized)
  } else {
    const dimensions = readImageSize(input.raw, input.mime)
    if (!dimensions || !hasReasonableImageDimensions(dimensions)) throw new ApiError(415, 'icons_invalid_format', 'The image dimensions are not valid')
    width = dimensions.width
    height = dimensions.height
    viewBox = `0 0 ${width} ${height}`
    content = input.raw
  }
  if (width > settings.maxDimension || height > settings.maxDimension || width * height > ICON_MAX_PIXELS) {
    throw ApiError.badRequest('The image dimensions exceed the configured limit')
  }
  const storedMime = format === 'svg' ? 'image/svg+xml' : input.mime
  const sha256 = await sha256Hex(content)
  const existing = await findAssetBySha(c.env.DB, uid, format, sha256)
  if (existing) return { result: { asset: await getAsset(c.env.DB, uid, existing), deduped: true }, created: false }
  const revived = await reviveDeletedAsset(c.env.DB, uid, format, sha256)
  if (revived) return { result: { asset: await getAsset(c.env.DB, uid, revived), deduped: true }, created: false }
  let collectionId: string | null = null
  const rawCollectionId = input.collectionIdRaw
  if (typeof rawCollectionId === 'string' && rawCollectionId.trim()) {
    collectionId = rawCollectionId.trim()
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(collectionId)) throw ApiError.badRequest('The collection id is not valid')
    await assertCollectionOwned(c.env.DB, uid, collectionId)
  }
  const usage = await usageFor(c.env.DB, uid)
  if (usage.usedBytes + content.byteLength > settings.quotaBytes) throw new ApiError(413, 'icons_quota_exceeded', 'The icon storage quota is exceeded')
  const shard = await userShard(uid)
  const key = iconObjectKey(format, shard, sha256)
  await putIconObject(c.env, key, content, storedMime)
  let thumbKey: string | null = null
  try {
    const thumb = await webpThumbnail(c.env, content, storedMime, 96)
    if (thumb) {
      const key96 = iconThumbKey(shard, sha256, 96)
      await putIconObject(c.env, key96, thumb, 'image/webp')
      thumbKey = key96
      const thumb2x = await webpThumbnail(c.env, content, storedMime, 192)
      if (thumb2x) await putIconObject(c.env, iconThumbKey(shard, sha256, 192), thumb2x, 'image/webp')
    }
  } catch (error) {
    console.warn('[inkstone] icon thumbnail generation failed:', error)
  }
  const id = newId()
  const now = Date.now()
  const fallbackName = input.filename.replace(/\.[^.]+$/, '').trim()
  const name = (input.providedName?.trim() ?? '').slice(0, 200) || fallbackName.slice(0, 200) || 'icon'
  await insertAsset(c.env.DB, uid, {
    id,
    collectionId,
    name,
    format,
    mime: storedMime,
    bytes: content.byteLength,
    width,
    height,
    viewBox,
    sha256,
    r2Key: key,
    thumbKey,
    colorMode: format === 'svg' ? detectColorMode(new TextDecoder().decode(content)) : 'multi',
    sanitized: format === 'svg' ? 1 : 0,
    license: input.license ?? '',
    author: input.author ?? '',
    sourceUrl: input.sourceUrl ?? '',
    createdAt: now,
  })
  return { result: { asset: await getAsset(c.env.DB, uid, id), deduped: false }, created: true }
}

export async function replaceStoredAsset(c: { env: Env }, uid: string, id: string, input: StoreIconInput): Promise<IconUploadResult> {
  const current = await c.env.DB.prepare(
    `SELECT format FROM development_icons_assets WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL`,
  ).bind(uid, id).first<{ format: string }>()
  if (!current) throw ApiError.notFound('The icon was not found')
  const format = iconFormatFromMime(input.mime)
  if (!format) throw new ApiError(415, 'icons_invalid_format', 'Unsupported icon format')
  if (format !== current.format) throw ApiError.badRequest('Replacement must keep the same icon format')
  const settings = await ensureSettings(c.env.DB, uid)
  const limit = format === 'svg' ? settings.maxSvgBytes : settings.maxRasterBytes
  if (input.raw.byteLength > limit) throw new ApiError(413, 'icons_file_too_large', 'The icon exceeds the configured size limit')
  if (format !== 'svg' && !hasExpectedImageSignature(input.raw, input.mime)) throw new ApiError(415, 'icons_invalid_format', 'The image signature is not valid')
  let content: Uint8Array
  let width: number | null = null
  let height: number | null = null
  let viewBox: string | null = null
  if (format === 'svg') {
    const cleanSvg = sanitizeSvgText(new TextDecoder().decode(input.raw), settings.maxSvgBytes)
    const sanitized = input.optimize ? optimizeSvgText(cleanSvg, settings.maxSvgBytes, 'safe').svg : cleanSvg
    const geometry = readSvgGeometry(sanitized)
    width = geometry.width ?? 24
    height = geometry.height ?? 24
    viewBox = geometry.viewBox ?? `0 0 ${width} ${height}`
    content = new TextEncoder().encode(sanitized)
  } else {
    const dimensions = readImageSize(input.raw, input.mime)
    if (!dimensions || !hasReasonableImageDimensions(dimensions)) throw new ApiError(415, 'icons_invalid_format', 'The image dimensions are not valid')
    width = dimensions.width
    height = dimensions.height
    viewBox = `0 0 ${width} ${height}`
    content = input.raw
  }
  if (width > settings.maxDimension || height > settings.maxDimension || width * height > ICON_MAX_PIXELS) {
    throw ApiError.badRequest('The image dimensions exceed the configured limit')
  }
  const storedMime = format === 'svg' ? 'image/svg+xml' : input.mime
  const sha256 = await sha256Hex(content)
  const existing = await findAssetBySha(c.env.DB, uid, format, sha256)
  if (existing && existing !== id) throw ApiError.conflict('An identical icon already exists')
  const shard = await userShard(uid)
  const key = iconObjectKey(format, shard, sha256)
  await putIconObject(c.env, key, content, storedMime)
  let thumbKey: string | null = null
  try {
    const thumb = await webpThumbnail(c.env, content, storedMime, 96)
    if (thumb) {
      const key96 = iconThumbKey(shard, sha256, 96)
      await putIconObject(c.env, key96, thumb, 'image/webp')
      thumbKey = key96
      const thumb2x = await webpThumbnail(c.env, content, storedMime, 192)
      if (thumb2x) await putIconObject(c.env, iconThumbKey(shard, sha256, 192), thumb2x, 'image/webp')
    }
  } catch (error) {
    console.warn('[inkstone] icon thumbnail generation failed:', error)
  }
  await snapshotAssetRevision(c.env.DB, uid, id, input.optimize ? 'replace-optimized' : 'replace')
  await c.env.DB.prepare(
    `UPDATE development_icons_assets
        SET sha256 = ?3, bytes = ?4, r2_key = ?5, thumb_key = ?6, width = ?7, height = ?8, view_box = ?9,
            color_mode = ?10, sanitized = ?11, updated_at = ?12
      WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL`,
  ).bind(
    uid, id, sha256, content.byteLength, key, thumbKey, width, height, viewBox,
    format === 'svg' ? detectColorMode(new TextDecoder().decode(content)) : 'multi',
    format === 'svg' ? 1 : 0,
    Date.now(),
  ).run()
  if (input.providedName?.trim()) {
    const name = input.providedName.trim().slice(0, 200)
    await c.env.DB.prepare(`UPDATE development_icons_assets SET name = ?3, name_key = ?4 WHERE user_id = ?1 AND id = ?2`)
      .bind(uid, id, name, name.toLowerCase()).run()
  }
  return { asset: await getAsset(c.env.DB, uid, id), deduped: false }
}

function isPrivateHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || host === 'metadata.google.internal') return true
  if (host.includes(':')) {
    if (host === '::' || host === '::1') return true
    if (/^(?:fc|fd|fe80|ff|::ffff:)/.test(host)) return true
    return false
  }
  const parts = host.split('.')
  if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part))) return false
  const octets = parts.map(Number)
  if (octets.some((octet) => octet > 255)) return true
  const [a, b] = octets
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19))
}

export function validateRemoteIconUrl(raw: string): URL {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw ApiError.badRequest('The icon URL is not valid')
  }
  if (url.protocol !== 'https:') throw ApiError.badRequest('Only https URLs are supported')
  if (url.username || url.password) throw ApiError.badRequest('URL credentials are not allowed')
  if (url.port && url.port !== '443') throw ApiError.badRequest('Only the default https port is allowed')
  if (isPrivateHostname(url.hostname)) throw ApiError.badRequest('Private or local network hosts are not allowed')
  return url
}

async function readLimitedBytes(response: Response, maxBytes: number): Promise<Uint8Array> {
  const lengthHeader = response.headers.get('content-length')
  if (lengthHeader && Number(lengthHeader) > maxBytes) throw new ApiError(413, 'icons_file_too_large', 'The remote file is too large')
  const reader = response.body?.getReader()
  if (!reader) {
    const buffer = new Uint8Array(await response.arrayBuffer())
    if (buffer.byteLength > maxBytes) throw new ApiError(413, 'icons_file_too_large', 'The remote file is too large')
    return buffer
  }
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (!value) continue
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel()
      throw new ApiError(413, 'icons_file_too_large', 'The remote file is too large')
    }
    chunks.push(value)
  }
  const output = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    output.set(chunk, offset)
    offset += chunk.byteLength
  }
  return output
}

async function fetchRemoteIcon(initial: URL, maxBytes: number): Promise<{ bytes: Uint8Array; mime: string; finalUrl: string }> {
  let current = initial
  for (let redirects = 0; redirects < 4; redirects += 1) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 12000)
    let response: Response
    try {
      response = await fetch(current.toString(), { redirect: 'manual', signal: controller.signal, headers: { accept: 'image/svg+xml,image/png,image/jpeg,image/webp' } })
    } catch {
      throw new ApiError(502, 'icons_import_fetch_failed', 'The remote icon could not be fetched')
    } finally {
      clearTimeout(timer)
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      if (!location) throw ApiError.badRequest('The remote redirect is not valid')
      current = validateRemoteIconUrl(new URL(location, current).toString())
      continue
    }
    if (!response.ok) throw new ApiError(502, 'icons_import_fetch_failed', 'The remote icon could not be fetched')
    const mime = (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()
    if (!iconFormatFromMime(mime)) throw new ApiError(415, 'icons_invalid_format', 'The remote file is not a supported icon')
    const bytes = await readLimitedBytes(response, maxBytes)
    return { bytes, mime, finalUrl: current.toString() }
  }
  throw ApiError.badRequest('Too many redirects')
}

export async function importIconFromUrl(c: { env: Env }, uid: string, input: { url: string; collectionId?: string | null; optimize?: boolean; license?: string }): Promise<{ result: IconUploadResult; created: boolean }> {
  const settings = await ensureSettings(c.env.DB, uid)
  const limit = Math.max(settings.maxSvgBytes, settings.maxRasterBytes)
  const remote = await fetchRemoteIcon(validateRemoteIconUrl(input.url), limit)
  let segment = 'icon'
  try {
    segment = decodeURIComponent(new URL(remote.finalUrl).pathname.split('/').pop() || 'icon')
  } catch {
    segment = 'icon'
  }
  return storeIconBytes(c, uid, {
    raw: remote.bytes,
    mime: remote.mime,
    filename: segment,
    collectionIdRaw: input.collectionId ?? null,
    optimize: input.optimize ?? false,
    license: input.license ?? '',
    sourceUrl: remote.finalUrl,
  })
}