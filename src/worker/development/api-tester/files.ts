import { Hono } from 'hono'
import type { Context } from 'hono'
import {
  FILE_CONTENT_TYPES,
  FILE_EXTENSIONS,
  FILE_KINDS,
  FILE_LIST_LIMIT,
  FILE_RATE_LIMIT,
  FILE_TTL_MS,
  IMAGE_EXTENSIONS,
  MAX_FILE_BYTES,
  MAX_FILE_BYTES_PER_USER,
  MAX_FILES_PER_USER,
} from '@shared/development/api-tester/limits'
import type { FileKind } from '@shared/development/api-tester/limits'
import { newApiTesterId } from '@shared/development/api-tester/ids'
import { FILE_UPLOAD_LIMIT, FileListQuerySchema } from '@shared/development/api-tester/schemas'
import type { ApiTesterFile } from '@shared/development/api-tester/types'
import type { AppBindings, Env } from '../../env'
import { ApiError, errorLogContext } from '../../lib/errors'
import { readFormDataWithinLimit } from '../../lib/request'
import { assertAttemptBudget, consumeAttemptBudget } from '../../lib/throttle'
import { decryptApiTesterFileKey, encryptApiTesterFileKey } from '../../lib/crypto'
import { fromBase64, fromUtf8, toBase64, utf8 } from '../../lib/encoding'

export const fileRoutes = new Hono<AppBindings>()

fileRoutes.use('/files', async (c, next) => {
  const userId = c.get('userId')
  if (!userId) throw ApiError.unauthenticated()
  await assertAttemptBudget(
    () => consumeAttemptBudget(c.env.DB, [{ key: `apitester-files:${userId}`, ...FILE_RATE_LIMIT }]),
    'Too many file operations',
  )
  await next()
})
fileRoutes.use('/files/*', async (c, next) => {
  const userId = c.get('userId')
  if (!userId) throw ApiError.unauthenticated()
  await assertAttemptBudget(
    () => consumeAttemptBudget(c.env.DB, [{ key: `apitester-files:${userId}`, ...FILE_RATE_LIMIT }]),
    'Too many file operations',
  )
  await next()
})

/** One path segment the server builds a key from: account ids and generated file ids only. */
const SAFE_KEY_SEGMENT = /^[A-Za-z0-9_-]{1,64}$/

interface FileRow {
  id: string
  kind: string
  name: string
  content_type: string
  size: number
  r2_key: string
  created_at: number
  expires_at: number
}

function requireUserId(c: Context<AppBindings>): string {
  const userId = c.get('userId')
  if (!userId) throw ApiError.unauthenticated()
  return userId
}

function requireBucket(env: Env): R2Bucket {
  if (!env.FILES) {
    throw new ApiError(503, 'storage_unavailable', 'File storage is not configured on this deployment')
  }
  return env.FILES
}

/**
 * Seals the bytes an object is stored under, and opens them again.
 *
 * A file can be a workspace export or a response body, both of which routinely carry tokens, and R2
 * keeps them in the clear. The object is sealed here with a key of its own, and only that key goes to
 * the vault — so the vault still sees a tiny request while an eight-megabyte upload is encrypted at
 * rest. The sealed form is `v1~<base64(iv)>~<vault-sealed key>~<base64(ciphertext)>`, so the object
 * carries everything it needs to be opened again and no column has to remember the key.
 */
export async function sealFileBytes(env: Env, fileId: string, bytes: Uint8Array): Promise<Uint8Array> {
  const key = (await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt'])) as CryptoKey
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes))
  const raw = (await crypto.subtle.exportKey('raw', key)) as ArrayBuffer
  const wrapped = await encryptApiTesterFileKey(env, fileId, toBase64(raw))
  return utf8(`v1~${toBase64(iv)}~${wrapped}~${toBase64(sealed)}`)
}

export async function openFileBytes(env: Env, fileId: string, stored: Uint8Array): Promise<Uint8Array> {
  const parts = fromUtf8(stored).split('~')
  const [version, iv, wrapped, ciphertext] = parts
  if (version !== 'v1' || !iv || !wrapped || !ciphertext || parts.length !== 4) {
    throw new ApiError(500, 'internal', 'The stored file could not be opened')
  }
  const storedKey = await decryptApiTesterFileKey(env, fileId, wrapped)
  if (!storedKey) throw new ApiError(500, 'internal', 'The stored file key could not be opened')
  const key = await crypto.subtle.importKey('raw', fromBase64(storedKey), { name: 'AES-GCM' }, false, ['decrypt'])
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64(iv) }, key, fromBase64(ciphertext)))
}

function normalizeMime(value: string | undefined): string {
  return value?.split(';')[0]?.trim().toLowerCase() ?? ''
}

function imageExtension(mime: string | undefined): string {
  const normalized = normalizeMime(mime)
  if (!normalized) return FILE_EXTENSIONS.image
  return IMAGE_EXTENSIONS[normalized] ?? 'bin'
}

/**
 * The one place an object key is formed.
 *
 * The kind, the owner and the id are all path segments the server chose, and each is checked here
 * so no caller can smuggle a slash into a key. An image keeps the extension its MIME names; an
 * image whose type is unknown is stored as the opaque binary it effectively is.
 */
export function fileKey(kind: FileKind, userId: string, fileId: string, mime?: string): string {
  if (!FILE_KINDS.includes(kind)) throw ApiError.badRequest('Unsupported file kind')
  if (!SAFE_KEY_SEGMENT.test(userId) || !SAFE_KEY_SEGMENT.test(fileId)) {
    throw ApiError.badRequest('Invalid file key segment')
  }
  const extension = kind === 'image' ? imageExtension(mime) : FILE_EXTENSIONS[kind]
  return `development/apitester/${kind}/${userId}/${fileId}.${extension}`
}

function contentTypeFor(kind: FileKind, uploadType: string): string {
  if (kind !== 'image') return FILE_CONTENT_TYPES[kind]
  const mime = normalizeMime(uploadType)
  if (!mime) return FILE_CONTENT_TYPES.image
  return IMAGE_EXTENSIONS[mime] ? mime : FILE_CONTENT_TYPES.bin
}

function sanitizeFileName(raw: string): string {
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[/\\]/g, '_')
    .trim()
  return cleaned.slice(0, 200) || 'file'
}

function encodeRfc5987(value: string): string {
  return encodeURIComponent(value).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  )
}

function contentDisposition(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeRfc5987(name)}`
}

function toFileView(row: FileRow): ApiTesterFile {
  return {
    id: row.id,
    kind: row.kind as FileKind,
    name: row.name,
    contentType: row.content_type,
    size: row.size,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    url: `/api/development/api-tester/files/${row.id}`,
  }
}

const FILE_COLUMNS = 'id, kind, name, content_type, size, r2_key, created_at, expires_at'

function findFileRow(db: D1Database, userId: string, id: string): Promise<FileRow | null> {
  return db
    .prepare(
      `SELECT ${FILE_COLUMNS}
         FROM development_apitester_files
        WHERE user_id = ? AND id = ?`,
    )
    .bind(userId, id)
    .first<FileRow>()
}

/**
 * Drops expired rows and their objects. Cleanup is triggered by the routes that touch the library,
 * and a failure is logged rather than allowed to fail the user's own upload or listing.
 */
async function cleanupExpiredFiles(env: Env, userId: string): Promise<void> {
  const bucket = env.FILES
  if (!bucket) return
  const now = Date.now()
  let keys: string[]
  try {
    const { results } = await env.DB.prepare(
      `SELECT r2_key FROM development_apitester_files WHERE user_id = ? AND expires_at <= ?`,
    )
      .bind(userId, now)
      .all<{ r2_key: string }>()
    keys = results.map((row) => row.r2_key)
  } catch (error) {
    console.warn('[inkstone] Listing expired API tester files failed:', errorLogContext(error))
    return
  }
  if (keys.length === 0) return
  try {
    await bucket.delete(keys)
  } catch (error) {
    // The rows still go: an expired file is unreachable either way, and an object R2 refuses to
    // delete now is a lifecycle-rule problem rather than a reason to keep serving it.
    console.warn('[inkstone] Removing expired API tester objects failed:', errorLogContext(error))
  }
  try {
    await env.DB.prepare(
      `DELETE FROM development_apitester_files WHERE user_id = ? AND expires_at <= ?`,
    )
      .bind(userId, now)
      .run()
  } catch (error) {
    console.warn('[inkstone] Deleting expired API tester rows failed:', errorLogContext(error))
  }
}

fileRoutes.post('/files', async (c) => {
  const userId = requireUserId(c)
  const bucket = requireBucket(c.env)

  let form: FormData
  try {
    form = await readFormDataWithinLimit(c.req, FILE_UPLOAD_LIMIT)
  } catch (error) {
    if (error instanceof ApiError && error.status === 413) {
      throw new ApiError(413, 'apitester_file_too_large', `Files are limited to ${MAX_FILE_BYTES} bytes`)
    }
    throw error
  }

  const file = form.get('file')
  if (!file || typeof file === 'string' || typeof (file as Blob).arrayBuffer !== 'function') {
    throw ApiError.badRequest('The upload must include a file field')
  }
  const kind = form.get('kind')
  if (typeof kind !== 'string' || !FILE_KINDS.includes(kind as FileKind)) {
    throw ApiError.badRequest('The upload kind is not supported')
  }
  const fileKind = kind as FileKind
  const requestedName = form.get('name')
  const name = sanitizeFileName(typeof requestedName === 'string' && requestedName ? requestedName : file.name)
  if (file.size > MAX_FILE_BYTES) {
    throw new ApiError(413, 'apitester_file_too_large', `Files are limited to ${MAX_FILE_BYTES} bytes`)
  }

  await cleanupExpiredFiles(c.env, userId)
  const now = Date.now()

  const bytes = new Uint8Array(await file.arrayBuffer())
  if (bytes.byteLength > MAX_FILE_BYTES) {
    throw new ApiError(413, 'apitester_file_too_large', `Files are limited to ${MAX_FILE_BYTES} bytes`)
  }

  const id = newApiTesterId()
  const contentType = contentTypeFor(fileKind, file.type)
  const key = fileKey(fileKind, userId, id, contentType)
  const expiresAt = now + FILE_TTL_MS

  // One conditional INSERT is the quota decision: checking the count and the sum in the same
  // statement keeps two concurrent uploads from both passing the old read-then-write check.
  try {
    const inserted = await c.env.DB.prepare(
      `INSERT INTO development_apitester_files
         (id, user_id, kind, name, content_type, size, r2_key, created_at, expires_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9
        WHERE (SELECT COUNT(*) FROM development_apitester_files
                WHERE user_id = ?2 AND expires_at > ?10) < ?11
          AND (SELECT COALESCE(SUM(size), 0) FROM development_apitester_files
                WHERE user_id = ?2 AND expires_at > ?10) + ?6 <= ?12`,
    )
      .bind(
        id, userId, fileKind, name, contentType, bytes.byteLength, key, now, expiresAt,
        now, MAX_FILES_PER_USER, MAX_FILE_BYTES_PER_USER,
      )
      .run()
    if (!inserted.meta.changes) {
      throw new ApiError(409, 'apitester_quota_exceeded', 'The API tester file quota has been reached')
    }
  } catch (error) {
    if (error instanceof ApiError) throw error
    console.warn('[inkstone] Recording an API tester file failed:', errorLogContext(error))
    throw new ApiError(500, 'internal', 'The uploaded file could not be recorded')
  }

  try {
    await bucket.put(key, await sealFileBytes(c.env, id, bytes), { httpMetadata: { contentType } })
  } catch (error) {
    try {
      await c.env.DB.prepare('DELETE FROM development_apitester_files WHERE user_id = ? AND id = ?')
        .bind(userId, id)
        .run()
    } catch (cleanupError) {
      console.warn('[inkstone] Removing an unrecorded API tester file row failed:', errorLogContext(cleanupError))
    }
    console.warn('[inkstone] Storing an API tester file failed:', errorLogContext(error))
    throw new ApiError(500, 'internal', 'The uploaded file could not be stored')
  }

  return c.json(
    toFileView({
      id,
      kind: fileKind,
      name,
      content_type: contentType,
      size: bytes.byteLength,
      r2_key: key,
      created_at: now,
      expires_at: expiresAt,
    }),
  )
})

fileRoutes.get('/files', async (c) => {
  const userId = requireUserId(c)
  requireBucket(c.env)
  const parsed = FileListQuerySchema.safeParse({ kind: c.req.query('kind') || undefined })
  if (!parsed.success) throw ApiError.badRequest('The file kind is not supported')
  const kind = parsed.data.kind

  await cleanupExpiredFiles(c.env, userId)
  const now = Date.now()
  const statement = kind
    ? c.env.DB.prepare(
        `SELECT id, kind, name, content_type, size, r2_key, created_at, expires_at
           FROM development_apitester_files
          WHERE user_id = ? AND kind = ? AND expires_at > ?
          ORDER BY created_at DESC, id DESC
          LIMIT ?`,
      ).bind(userId, kind, now, FILE_LIST_LIMIT)
    : c.env.DB.prepare(
        `SELECT id, kind, name, content_type, size, r2_key, created_at, expires_at
           FROM development_apitester_files
          WHERE user_id = ? AND expires_at > ?
          ORDER BY created_at DESC, id DESC
          LIMIT ?`,
      ).bind(userId, now, FILE_LIST_LIMIT)
  const { results } = await statement.all<FileRow>()
  return c.json(results.map(toFileView))
})

fileRoutes.get('/files/:id', async (c) => {
  const userId = requireUserId(c)
  const bucket = requireBucket(c.env)
  const row = await findFileRow(c.env.DB, userId, c.req.param('id'))
  if (!row || row.expires_at <= Date.now()) throw ApiError.notFound('File not found')

  const object = await bucket.get(row.r2_key)
  if (!object) throw ApiError.notFound('File data is missing')
  const plain = await openFileBytes(c.env, row.id, new Uint8Array(await object.arrayBuffer()))
  return new Response(plain as BodyInit, {
    headers: {
      'Content-Type': row.content_type,
      'Content-Disposition': contentDisposition(row.name),
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    },
  })
})

fileRoutes.delete('/files/:id', async (c) => {
  const userId = requireUserId(c)
  requireBucket(c.env)
  const id = c.req.param('id')
  const row = await findFileRow(c.env.DB, userId, id)
  if (!row) throw ApiError.notFound('File not found')

  await c.env.DB.prepare('DELETE FROM development_apitester_files WHERE user_id = ? AND id = ?')
    .bind(userId, id)
    .run()
  try {
    await c.env.FILES?.delete(row.r2_key)
  } catch (error) {
    console.warn('[inkstone] Removing the object of a deleted API tester file failed:', errorLogContext(error))
  }
  return c.json({ ok: true })
})

/**
 * Removes uploaded objects and rows for a workspace that is being deleted. Best effort by design.
 *
 * A state may name thousands of file ids, and one query plus one delete per id is a subrequest
 * budget the request cannot survive. The rows are read and deleted in one statement each, the
 * objects in one R2 call, and the list is capped at what a reader can actually own — anything past
 * the cap expires on its own rather than being chased here.
 */
export async function deleteOwnedFiles(env: Env, userId: string, fileIds: readonly string[]): Promise<void> {
  const ids = fileIds.slice(0, MAX_FILES_PER_USER)
  if (ids.length === 0) return
  const placeholders = ids.map((_, index) => `?${index + 2}`).join(', ')
  let rows: FileRow[]
  try {
    const { results } = await env.DB
      .prepare(`SELECT ${FILE_COLUMNS} FROM development_apitester_files WHERE user_id = ?1 AND id IN (${placeholders})`)
      .bind(userId, ...ids)
      .all<FileRow>()
    rows = results
  } catch (error) {
    console.warn('[inkstone] Listing a deleted workspace file rows failed:', errorLogContext(error))
    return
  }
  if (rows.length === 0) return
  try {
    await env.DB
      .prepare(`DELETE FROM development_apitester_files WHERE user_id = ?1 AND id IN (${placeholders})`)
      .bind(userId, ...ids)
      .run()
  } catch (error) {
    console.warn('[inkstone] Removing a deleted workspace file rows failed:', errorLogContext(error))
  }
  const bucket = env.FILES
  if (!bucket) return
  try {
    await bucket.delete(rows.map((row) => row.r2_key))
  } catch (error) {
    console.warn('[inkstone] Removing deleted workspace file objects failed:', errorLogContext(error))
  }
}

/**
 * The bytes of a file the caller owns, for a relay request body.
 *
 * `budgetBytes` is checked against the recorded size before the object is fetched, so a multipart body
 * that is already over its ceiling is refused without pulling megabytes out of R2 first.
 */
export async function readOwnedFileBytes(env: Env, userId: string, fileId: string, budgetBytes = MAX_FILE_BYTES): Promise<Uint8Array> {
  const bucket = requireBucket(env)
  const row = await findFileRow(env.DB, userId, fileId)
  if (!row || row.expires_at <= Date.now()) throw ApiError.notFound('File not found')
  if (row.size > budgetBytes) {
    throw new ApiError(413, 'apitester_file_too_large', `Files are limited to ${budgetBytes} bytes`)
  }

  const object = await bucket.get(row.r2_key)
  if (!object) throw ApiError.notFound('File data is missing')
  const bytes = await openFileBytes(env, row.id, new Uint8Array(await object.arrayBuffer()))
  if (bytes.byteLength > budgetBytes) {
    throw new ApiError(413, 'apitester_file_too_large', `Files are limited to ${budgetBytes} bytes`)
  }
  return bytes
}
