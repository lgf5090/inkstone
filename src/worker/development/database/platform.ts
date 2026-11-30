import { md5 } from '@noble/hashes/legacy.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import {
  D1_NATIVE_IMPORT_MAX_BYTES,
  D1_TIME_TRAVEL_RETENTION,
} from '@shared/development/database/types'
import type {
  D1DatabaseInfo,
  D1RestoreResult,
  D1TimeTravelInfo,
  D1TransferResult,
} from '@shared/development/database/types'
import { NO_REDIRECT, isRedirectResponse } from '../../lib/no-redirect'
import { D1ApiError, d1DatabasePath, requestD1Json } from './d1'

export interface D1DatabaseTarget {
  accountId: string
  apiToken: string
  databaseId: string
  signal?: AbortSignal
}

interface D1TransferPayload {
  status?: unknown
  success?: unknown
  at_bookmark?: unknown
  error?: unknown
  messages?: unknown
  filename?: unknown
  upload_url?: unknown
  signed_url?: unknown
  final_bookmark?: unknown
  num_queries?: unknown
  result?: unknown
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined
}

function assertTarget(target: D1DatabaseTarget): void {
  if (!target.accountId || !target.databaseId) {
    throw new D1ApiError(400, 'The D1 account and database ids are required')
  }
}

function assertBookmark(bookmark: string): void {
  if (!/^[A-Za-z0-9_-]{1,512}$/.test(bookmark)) {
    throw new D1ApiError(400, 'The D1 bookmark is not valid')
  }
}

function httpsUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username || url.password) return undefined
    return url.toString()
  } catch {
    return undefined
  }
}

function transferMessages(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((entry): entry is string => typeof entry === 'string')
    .slice(0, 50)
    .map((entry) => entry.slice(0, 500))
}

function transferResult(value: unknown): D1TransferResult {
  const payload = value && typeof value === 'object' && !Array.isArray(value)
    ? value as D1TransferPayload
    : {}
  const nested = payload.result && typeof payload.result === 'object' && !Array.isArray(payload.result)
    ? payload.result as D1TransferPayload
    : {}
  const failed = payload.status === 'error' || payload.success === false
  const result: D1TransferResult = {
    status: failed ? 'error' : payload.status === 'complete' ? 'complete' : 'pending',
    messages: transferMessages(payload.messages),
  }
  const currentBookmark = text(payload.at_bookmark)
  if (currentBookmark) result.currentBookmark = currentBookmark
  const error = text(payload.error)
  if (error) result.error = error
  const filename = text(nested.filename) ?? text(payload.filename)
  if (filename) result.filename = filename
  const signedUrl = httpsUrl(nested.signed_url)
  if (signedUrl) result.signedUrl = signedUrl
  const finalBookmark = text(nested.final_bookmark)
  if (finalBookmark) result.finalBookmark = finalBookmark
  if (typeof nested.num_queries === 'number' && Number.isFinite(nested.num_queries)) {
    result.numQueries = nested.num_queries
  }
  if (result.status === 'pending' && !result.currentBookmark) {
    throw new D1ApiError(502, 'Cloudflare API returned a pending D1 job without its bookmark')
  }
  if (result.status === 'complete' && result.signedUrl === undefined && result.finalBookmark === undefined && result.numQueries === undefined) {
    throw new D1ApiError(502, 'Cloudflare API returned an incomplete D1 job result')
  }
  return result
}

export async function createD1Database(options: {
  accountId: string
  apiToken: string
  name: string
  signal?: AbortSignal
}): Promise<D1DatabaseInfo> {
  const name = options.name.trim()
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(name)) {
    throw new D1ApiError(400, 'A D1 database name may contain 1-64 letters, numbers, underscores and hyphens')
  }
  const result = await requestD1Json<{ uuid?: unknown; name?: unknown }>({
    accountId: options.accountId,
    apiToken: options.apiToken,
    path: d1DatabasePath(options.accountId),
    method: 'POST',
    body: { name },
    signal: options.signal,
  })
  const uuid = text(result?.uuid)
  const returnedName = text(result?.name)
  if (!uuid || !returnedName) {
    throw new D1ApiError(502, 'Cloudflare API created a D1 database without returning its identity')
  }
  return { uuid, name: returnedName }
}

export async function deleteD1Database(target: D1DatabaseTarget): Promise<void> {
  assertTarget(target)
  await requestD1Json<unknown>({
    accountId: target.accountId,
    apiToken: target.apiToken,
    path: d1DatabasePath(target.accountId, target.databaseId),
    method: 'DELETE',
    signal: target.signal,
  })
}

export async function getD1TimeTravelInfo(
  target: D1DatabaseTarget & { timestamp?: string },
): Promise<D1TimeTravelInfo> {
  assertTarget(target)
  const database = await requestD1Json<{ version?: unknown }>({
    accountId: target.accountId,
    apiToken: target.apiToken,
    path: d1DatabasePath(target.accountId, target.databaseId),
    signal: target.signal,
  })
  const databaseVersion = text(database?.version)
  if (databaseVersion === 'alpha') {
    return {
      supported: false,
      databaseVersion,
      reason: 'Time Travel is unavailable for legacy alpha D1 databases; the production storage backend is required.',
      retention: D1_TIME_TRAVEL_RETENTION,
    }
  }
  const query = new URLSearchParams()
  if (target.timestamp) query.set('timestamp', target.timestamp)
  const bookmark = await requestD1Json<{ bookmark?: unknown }>({
    accountId: target.accountId,
    apiToken: target.apiToken,
    path: `${d1DatabasePath(target.accountId, target.databaseId, '/time_travel/bookmark')}?${query.toString()}`,
    signal: target.signal,
  })
  const value = text(bookmark?.bookmark)
  if (!value) throw new D1ApiError(502, 'Cloudflare API did not return a D1 Time Travel bookmark')
  return {
    supported: true,
    ...(databaseVersion ? { databaseVersion } : {}),
    bookmark: value,
    retention: D1_TIME_TRAVEL_RETENTION,
  }
}

export async function restoreD1Bookmark(
  target: D1DatabaseTarget & { bookmark: string },
): Promise<D1RestoreResult> {
  assertTarget(target)
  assertBookmark(target.bookmark)
  const query = new URLSearchParams({ bookmark: target.bookmark })
  const result = await requestD1Json<{
    bookmark?: unknown
    previous_bookmark?: unknown
    message?: unknown
  }>({
    accountId: target.accountId,
    apiToken: target.apiToken,
    path: `${d1DatabasePath(target.accountId, target.databaseId, '/time_travel/restore')}?${query.toString()}`,
    method: 'POST',
    signal: target.signal,
  })
  const bookmark = text(result?.bookmark)
  if (!bookmark) throw new D1ApiError(502, 'Cloudflare API restored D1 without returning the resulting bookmark')
  return {
    bookmark,
    ...(text(result?.previous_bookmark) ? { previousBookmark: text(result?.previous_bookmark) } : {}),
    ...(text(result?.message) ? { message: text(result?.message) } : {}),
  }
}

export async function requestD1Export(
  target: D1DatabaseTarget & { currentBookmark?: string },
): Promise<D1TransferResult> {
  assertTarget(target)
  if (target.currentBookmark) assertBookmark(target.currentBookmark)
  const result = await requestD1Json<unknown>({
    accountId: target.accountId,
    apiToken: target.apiToken,
    path: d1DatabasePath(target.accountId, target.databaseId, '/export'),
    method: 'POST',
    body: {
      output_format: 'polling',
      ...(target.currentBookmark ? { current_bookmark: target.currentBookmark } : {}),
    },
    signal: target.signal,
  })
  const transfer = transferResult(result)
  if (transfer.status === 'complete' && !transfer.signedUrl) {
    throw new D1ApiError(502, 'Cloudflare API completed a D1 export without a signed download URL')
  }
  return transfer
}

function md5Hex(sql: string): string {
  return bytesToHex(md5(new TextEncoder().encode(sql)))
}

export async function startD1SqlImport(
  target: D1DatabaseTarget & { sql: string },
): Promise<D1TransferResult> {
  assertTarget(target)
  if (!target.sql.trim()) throw new D1ApiError(400, 'The SQL import cannot be empty')
  const bytes = new TextEncoder().encode(target.sql)
  if (bytes.byteLength > D1_NATIVE_IMPORT_MAX_BYTES) {
    throw new D1ApiError(413, `Native D1 SQL imports are limited to ${D1_NATIVE_IMPORT_MAX_BYTES} bytes in Studio`)
  }
  const etag = md5Hex(target.sql)
  const path = d1DatabasePath(target.accountId, target.databaseId, '/import')
  const init = await requestD1Json<D1TransferPayload>({
    accountId: target.accountId,
    apiToken: target.apiToken,
    path,
    method: 'POST',
    body: { action: 'init', etag },
    signal: target.signal,
  })
  const uploadUrl = httpsUrl(init?.upload_url)
  if (!uploadUrl) return transferResult(init)

  const filename = text(init?.filename)
  if (!filename) throw new D1ApiError(502, 'Cloudflare API did not return the D1 import filename')
  const upload = await fetch(uploadUrl, {
    method: 'PUT',
    headers: { 'Content-Length': String(bytes.byteLength) },
    body: target.sql,
    signal: target.signal,
    redirect: NO_REDIRECT,
  })
  if (isRedirectResponse(upload)) {
    await upload.body?.cancel()
    throw new D1ApiError(502, 'Cloudflare R2 responded with a redirect')
  }
  if (!upload.ok) {
    await upload.body?.cancel()
    throw new D1ApiError(upload.status, `Cloudflare R2 rejected the D1 SQL upload with status ${upload.status}`)
  }
  const uploadedEtag = upload.headers.get('ETag')?.replace(/^"|"$/g, '')
  if (uploadedEtag !== etag) {
    throw new D1ApiError(502, 'Cloudflare R2 upload ETag did not match the SQL contents')
  }
  const ingest = await requestD1Json<unknown>({
    accountId: target.accountId,
    apiToken: target.apiToken,
    path,
    method: 'POST',
    body: { action: 'ingest', etag, filename },
    signal: target.signal,
  })
  return transferResult(ingest)
}

export async function pollD1SqlImport(
  target: D1DatabaseTarget & { currentBookmark: string },
): Promise<D1TransferResult> {
  assertTarget(target)
  assertBookmark(target.currentBookmark)
  const result = await requestD1Json<unknown>({
    accountId: target.accountId,
    apiToken: target.apiToken,
    path: d1DatabasePath(target.accountId, target.databaseId, '/import'),
    method: 'POST',
    body: { action: 'poll', current_bookmark: target.currentBookmark },
    signal: target.signal,
  })
  return transferResult(result)
}
