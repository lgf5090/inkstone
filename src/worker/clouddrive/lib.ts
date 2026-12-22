/**
 * Helpers shared by the CloudDrive file and settings routes.
 *
 * Everything that turns a path, a mount or a D1 row into the vocabulary the API speaks lives here, so
 * the routes only parse, call a store function and shape the response. D1 statements stay in the
 * store modules; this file owns the two lookups every request makes first (mount, then entry).
 */
import { pinyin } from 'pinyin-pro'
import type { Context } from 'hono'
import type { AppBindings } from '../env'
import {
  CLOUDDRIVE_CATEGORIES,
  CLOUDDRIVE_LIMITS,
  CLOUDDRIVE_SORT_KEYS,
  decodeCloudDriveCursor,
  encodeCloudDriveCursor,
  foldedName,
  normalizeCloudDrivePath,
  cloudDriveNameProblem,
  type CloudDriveCategory,
  type CloudDriveEntry,
  type CloudDriveSortDirection,
  type CloudDriveSortKey,
  type CloudDriveTagView,
} from '@shared/clouddrive/model'
import { clampInt, requestClientIp } from '../lib/request'
import { supportsThumbnail } from '../lib/image'
import { ApiError } from '../lib/errors'
import { ThrottleError, assertNotLocked, clearLoginFailures, recordLoginFailure } from '../lib/throttle'
import { readCloudDriveSettings } from './store'

/** One `CloudDrive_files` row, by column name. */
export interface CloudDriveFileRow {
  id: string
  user_id: string
  mount_id: string
  parent_id: string
  kind: 'folder' | 'file'
  name: string
  name_folded: string
  name_initials: string
  path: string
  category: string
  mime: string
  size: number
  etag: string | null
  checksum: string | null
  storage_kind: string
  storage_key: string | null
  metadata: string
  color: string
  starred_at: number | null
  last_viewed_at: number | null
  deleted_at: number | null
  trash_batch: string | null
  created_at: number
  updated_at: number
  uploaded_at: number
  modified_at: number
}

export interface CloudDriveMountInfo {
  id: string
  name: string
  mountPath: string
  storageId: string
  storageType: string
  readOnly: boolean
  enabled: boolean
  webProxy?: boolean
  webdavPolicy?: string
  folderSummary?: boolean
  /** Seconds an external listing stays cached in this isolate; zero disables the cache. */
  cacheTtl?: number
  /** Seconds a direct external link stays valid; null falls back to the driver default. */
  signExpires?: number | null
}

interface MountRow {
  id: string
  storage_id: string
  name: string
  mount_path: string
  read_only: number
  enabled: number
  web_proxy: number
  webdav_policy: string
  folder_summary: number
  cache_ttl: number
  sign_expires: number | null
}

export const PRIMARY_MOUNT = 'primary'

/** A thrown `invalid_path` from the shared model becomes the API's own code. */
export function pathInvalid(message = 'The path is invalid'): ApiError {
  return new ApiError(400, 'clouddrive_path_invalid', message)
}

/** Normalize a path, turning the shared model's `invalid_path` into the documented error code. */
export function parsePath(input: unknown, options: { allowRoot?: boolean } = {}): string {
  if (typeof input !== 'string') throw pathInvalid()
  try {
    return normalizeCloudDrivePath(input, options)
  } catch (error) {
    if (error instanceof Error && error.message === 'invalid_path') throw pathInvalid()
    throw error
  }
}

/**
 * A percent-encoded URL pathname, decoded exactly once and then validated.
 *
 * `c.req.path` keeps the escapes a WebDAV client sent (`%2e%2e`, `%20`); every other source already
 * arrives decoded. Decoding here rather than inside the shared model keeps that single decode at the
 * one boundary that has an encoded value, so a literal `%2F` in a name cannot alias another folder.
 */
export function parseEncodedPath(input: string, options: { allowRoot?: boolean } = {}): string {
  let decoded: string
  try {
    decoded = decodeURIComponent(input)
  } catch {
    throw pathInvalid()
  }
  return parsePath(decoded, options)
}

/** Validate a name segment the way a path segment is validated, with a readable message. */
export function parseName(input: unknown): string {
  if (typeof input !== 'string') throw pathInvalid('A name is required')
  const name = input.normalize('NFC')
  const problem = cloudDriveNameProblem(name)
  if (problem) throw pathInvalid(problem)
  return name
}

/** The mount must exist, be enabled and belong to this user; a foreign id is simply absent. */
export async function resolveMount(
  db: D1Database,
  userId: string,
  mountId: string,
): Promise<CloudDriveMountInfo> {
  const row = await db.prepare(
    `SELECT id, storage_id, name, mount_path, read_only, enabled, web_proxy, webdav_policy, folder_summary,
            cache_ttl, sign_expires
       FROM CloudDrive_mounts
      WHERE user_id = ? AND id = ? AND enabled = 1`,
  ).bind(userId, mountId).first<MountRow>()
  if (!row) throw ApiError.notFound('Mount not found')

  let storageType = 'r2'
  if (row.storage_id !== PRIMARY_MOUNT) {
    const storage = await db.prepare(
      `SELECT type, status FROM CloudDrive_storages WHERE user_id = ? AND id = ?`,
    ).bind(userId, row.storage_id).first<{ type: string; status: string }>()
    if (!storage || storage.status !== 'enabled') {
      throw new ApiError(502, 'clouddrive_mount_unavailable', 'The mount storage is unavailable')
    }
    storageType = storage.type
  }

  return {
    id: row.id,
    name: row.name,
    mountPath: row.mount_path,
    storageId: row.storage_id,
    storageType,
    readOnly: row.read_only === 1,
    enabled: row.enabled === 1,
    webProxy: row.web_proxy === 1,
    webdavPolicy: row.webdav_policy,
    folderSummary: row.folder_summary === 1,
    cacheTtl: row.cache_ttl,
    signExpires: row.sign_expires,
  }
}

/** Mutating routes reject a read-only mount before touching a row. */
export function assertWritable(mount: CloudDriveMountInfo): void {
  if (mount.readOnly || mount.storageId !== PRIMARY_MOUNT) {
    throw new ApiError(403, 'clouddrive_read_only', 'This mount is read-only')
  }
}

function rootRow(userId: string, mountId: string): CloudDriveFileRow {
  return {
    id: '',
    user_id: userId,
    mount_id: mountId,
    parent_id: '',
    kind: 'folder',
    name: '',
    name_folded: '',
    name_initials: '',
    path: '/',
    category: 'other',
    mime: 'application/octet-stream',
    size: 0,
    etag: null,
    checksum: null,
    storage_kind: 'r2',
    storage_key: null,
    metadata: '{}',
    color: '',
    starred_at: null,
    last_viewed_at: null,
    deleted_at: null,
    trash_batch: null,
    created_at: 0,
    updated_at: 0,
    uploaded_at: 0,
    modified_at: 0,
  }
}

export async function getEntryById(
  db: D1Database,
  userId: string,
  mountId: string,
  id: string,
  options: { includeTrash?: boolean } = {},
): Promise<CloudDriveFileRow | null> {
  const sql = options.includeTrash
    ? `SELECT * FROM CloudDrive_files WHERE user_id = ? AND mount_id = ? AND id = ?`
    : `SELECT * FROM CloudDrive_files WHERE user_id = ? AND mount_id = ? AND id = ? AND deleted_at IS NULL`
  return await db.prepare(sql).bind(userId, mountId, id).first<CloudDriveFileRow>()
}

/**
 * Resolve an absolute path to its row. The root has no row of its own (children point at `''`), so
 * it is answered with a synthetic folder whose id is empty — callers then use `row.id` uniformly.
 */
export async function resolveEntry(
  db: D1Database,
  userId: string,
  mountId: string,
  path: string,
  options: { includeTrash?: boolean } = {},
): Promise<CloudDriveFileRow> {
  const normalized = parsePath(path)
  if (normalized === '/') return rootRow(userId, mountId)

  const live = await db.prepare(
    `SELECT * FROM CloudDrive_files
      WHERE user_id = ? AND mount_id = ? AND path = ? AND deleted_at IS NULL`,
  ).bind(userId, mountId, normalized).first<CloudDriveFileRow>()
  if (live) return live
  if (options.includeTrash) {
    // The partial unique index only covers live rows, so a trashed row can share the path with a
    // newer live one; the trash lookup takes the most recently deleted of that path.
    const trashed = await db.prepare(
      `SELECT * FROM CloudDrive_files
        WHERE user_id = ? AND mount_id = ? AND path = ? AND deleted_at IS NOT NULL
        ORDER BY deleted_at DESC LIMIT 1`,
    ).bind(userId, mountId, normalized).first<CloudDriveFileRow>()
    if (trashed) return trashed
  }
  throw ApiError.notFound('File not found')
}

/**
 * First letters of the Han characters in a name, so a Chinese title can be found by its initials.
 *
 * `pinyin-pro` is a dictionary call that can throw on input it cannot segment; a name whose reading
 * is unavailable is still a perfectly good name, so the index is left empty and the filename search
 * still works.
 */
export function initialsOf(name: string): string {
  try {
    const parts = pinyin(name.normalize('NFC'), {
      pattern: 'first',
      toneType: 'none',
      type: 'array',
      nonZh: 'removed',
    })
    return parts.join('').toLocaleLowerCase().replace(/[^a-z0-9]/g, '')
  } catch (error) {
    console.warn('[clouddrive] pinyin initials failed:', error)
    return ''
  }
}

export function parseSort(value: string | undefined): CloudDriveSortKey {
  return CLOUDDRIVE_SORT_KEYS.includes(value as CloudDriveSortKey)
    ? value as CloudDriveSortKey
    : 'name'
}

export function parseDir(value: string | undefined): CloudDriveSortDirection {
  return value === 'desc' ? 'desc' : 'asc'
}

export function parseLimit(value: string | undefined, fallback: number = CLOUDDRIVE_LIMITS.listLimit): number {
  return clampInt(value, 1, CLOUDDRIVE_LIMITS.listMax, fallback)
}

export function parseTimestamp(value: string | undefined): number | null {
  if (value === undefined || value.trim() === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed >= 0 ? Math.trunc(parsed) : null
}

export function parseFlag(value: string | undefined): boolean {
  return value === '1' || value === 'true'
}

/**
 * The opaque cursor is the shared base64url helper over the sort key and value the ordering used.
 * Encoding the key alongside the value means a client cannot change `sort` mid-listing and silently
 * get the wrong page.
 */
export function encodeCursor(
  sortKey: CloudDriveSortKey,
  value: string | number | null,
  id: string,
): string {
  return encodeCloudDriveCursor({ v: JSON.stringify({ k: sortKey, v: value }), id })
}

export function decodeCursor(
  cursor: string,
  sortKey: CloudDriveSortKey,
): { v: string | number | null; id: string } {
  let decoded: { v: string | number | null; id: string }
  try {
    decoded = decodeCloudDriveCursor(cursor)
  } catch {
    throw ApiError.badRequest('The cursor is invalid')
  }
  let state: { k?: unknown; v?: unknown }
  try {
    state = JSON.parse(String(decoded.v)) as { k?: unknown; v?: unknown }
  } catch {
    throw ApiError.badRequest('The cursor is invalid')
  }
  const validValue = typeof state.v === 'string' || typeof state.v === 'number' || state.v === null
  if (!state || state.k !== sortKey || !validValue) {
    throw ApiError.badRequest('The cursor does not match this listing')
  }
  return { v: state.v as string | number | null, id: decoded.id }
}

function categoryOf(value: string): CloudDriveCategory {
  return (CLOUDDRIVE_CATEGORIES as readonly string[]).includes(value)
    ? value as CloudDriveCategory
    : 'other'
}

function storageKindOf(value: string): CloudDriveEntry['storageKind'] {
  return value === 'distributed' || value === 'external' ? value : 'r2'
}

/**
 * The capture time an image row carries in its `metadata`. Only media reads it: a folder's metadata
 * holds notes and hiding rules, and a stray number there must not become a photo date.
 */
function takenAtOf(row: CloudDriveFileRow): number | null {
  if (row.kind !== 'file' || (row.category !== 'images' && row.category !== 'videos')) return null
  let value: unknown
  try {
    value = JSON.parse(row.metadata)
  } catch {
    return null
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const takenAt = (value as Record<string, unknown>).takenAt
  return typeof takenAt === 'number' && Number.isSafeInteger(takenAt) && takenAt > 0 ? takenAt : null
}

/** The core row → entry conversion; mount-specific fields are empty until {@link buildEntry}. */
export function rowToEntry(row: CloudDriveFileRow, tags: CloudDriveTagView[] = []): CloudDriveEntry {
  const folderMeta = row.kind === 'folder' ? parseFolderMeta(row.metadata) : null
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    path: row.path,
    mountId: row.mount_id,
    mountName: '',
    category: categoryOf(row.category),
    mime: row.mime,
    size: row.size,
    uploadedAt: row.uploaded_at,
    modifiedAt: row.modified_at,
    starredAt: row.starred_at,
    takenAt: takenAtOf(row),
    readOnly: false,
    hasThumbnail: row.kind === 'file' && row.category === 'images' && row.storage_kind === 'r2'
      && supportsThumbnail(row.mime),
    storage: row.storage_kind === 'r2' ? 'primary' : row.storage_kind,
    storageKind: storageKindOf(row.storage_kind),
    color: row.kind === 'folder' && row.color ? row.color : null,
    tags,
    note: folderMeta?.note ?? null,
    hiddenPatterns: folderMeta?.hiddenPatterns ?? [],
  }
}

export interface FolderMeta {
  note: string | null
  hiddenPatterns: string[]
}

export function parseFolderMeta(metadata: string): FolderMeta {
  let value: unknown
  try {
    value = JSON.parse(metadata)
  } catch {
    return { note: null, hiddenPatterns: [] }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { note: null, hiddenPatterns: [] }
  const record = value as Record<string, unknown>
  const note = typeof record.note === 'string' && record.note.trim() ? record.note.slice(0, 4000) : null
  const hidden = Array.isArray(record.hidePatterns)
    ? record.hidePatterns
      .filter((pattern): pattern is string => typeof pattern === 'string')
      .map((pattern) => pattern.trim())
      .filter((pattern) => pattern.length > 0 && pattern.length <= 100)
      .slice(0, 20)
    : []
  return { note, hiddenPatterns: [...new Set(hidden)] }
}

/** An entry with the mount context the listing surface needs. */
export function buildEntry(
  row: CloudDriveFileRow,
  mount: CloudDriveMountInfo,
  tags: CloudDriveTagView[] = [],
): CloudDriveEntry {
  const entry = rowToEntry(row, tags)
  return {
    ...entry,
    mountName: mount.name,
    readOnly: mount.readOnly,
    storage: mount.storageId === PRIMARY_MOUNT ? 'primary' : mount.storageType,
  }
}

/** Tags for many rows in one pass, chunked because D1 caps the placeholders a statement may bind. */
export async function tagsForFiles(
  db: D1Database,
  userId: string,
  fileIds: readonly string[],
): Promise<Map<string, CloudDriveTagView[]>> {
  const map = new Map<string, CloudDriveTagView[]>()
  const unique = [...new Set(fileIds.filter((id) => id.length > 0))]
  for (let offset = 0; offset < unique.length; offset += 90) {
    const chunk = unique.slice(offset, offset + 90)
    if (chunk.length === 0) continue
    const placeholders = chunk.map(() => '?').join(', ')
    const { results } = await db.prepare(
      `SELECT file_id, tag, color FROM CloudDrive_file_tags
        WHERE user_id = ? AND file_id IN (${placeholders})
        ORDER BY created_at, tag_folded`,
    ).bind(userId, ...chunk).all<{ file_id: string; tag: string; color: string }>()
    for (const row of results ?? []) {
      const tags = map.get(row.file_id) ?? []
      tags.push({ name: row.tag, color: row.color })
      map.set(row.file_id, tags)
    }
  }
  return map
}

/** `foldedName` in one place, so a caller does not repeat NFC + lowercase. */
export function foldName(name: string): string {
  return foldedName(name)
}

/**
 * Search and sort an external driver's listing.
 *
 * An external mount has no rows to filter in SQL, so the toolbar's search box and sort menu would
 * quietly do nothing there unless the same vocabulary is applied to what the driver returned. Only the
 * name is matched: a driver can hold tens of thousands of entries, and computing pinyin initials for
 * every one of them on each request is work the primary mount pays once at write time instead.
 */
export function queryExternalEntries(
  entries: readonly CloudDriveEntry[],
  options: { q?: string; type?: string; sort: CloudDriveSortKey; dir: CloudDriveSortDirection },
): CloudDriveEntry[] {
  const needle = options.q ? foldedName(options.q.trim()) : ''
  const type = options.type && (CLOUDDRIVE_CATEGORIES as readonly string[]).includes(options.type)
    ? options.type
    : ''
  const direction = options.dir === 'desc' ? -1 : 1
  return entries
    .filter((entry) => (!needle || foldedName(entry.name).includes(needle))
      && (!type || entry.category === type))
    .sort((left, right) => direction * compareExternalEntries(left, right, options.sort))
}

function compareExternalEntries(
  left: CloudDriveEntry,
  right: CloudDriveEntry,
  sort: CloudDriveSortKey,
): number {
  const byName = foldedName(left.name).localeCompare(foldedName(right.name))
  switch (sort) {
    case 'size':
      return left.size - right.size || byName
    case 'uploaded':
      return left.uploadedAt - right.uploadedAt || byName
    case 'modified':
      return left.modifiedAt - right.modifiedAt || byName
    case 'type':
      return left.category.localeCompare(right.category) || byName
    case 'name':
    default:
      return byName
  }
}

/**
 * The passcode budget shared by every CloudDrive secret a stranger can knock on: a share password, a
 * file-request password, a folder lock and the WebDAV Basic credentials.
 *
 * Each of those answers a wrong secret with a scrypt derivation, so without a lock one anonymous
 * visitor with a link can spend the worker's CPU indefinitely while guessing. The keys are scoped to
 * the client IP plus the thing being unlocked, so guessing one link cannot lock out another.
 */
const PASSCODE_FREE_FAILS = 5

export function passcodeThrottleKey(kind: string, target: string, request: Request): string {
  return `clouddrive-${kind}:${requestClientIp(request)}:${target.slice(0, 96)}`
}

export async function assertPasscodeAttemptsLeft(db: D1Database, key: string): Promise<void> {
  try {
    await assertNotLocked(db, [{ key, freeFails: PASSCODE_FREE_FAILS }])
  } catch (error) {
    if (error instanceof ThrottleError) {
      throw new ApiError(429, 'too_many_attempts', 'Too many attempts', { retryAfter: error.retryAfterSec })
    }
    throw error
  }
}

export async function notePasscodeFailure(db: D1Database, key: string): Promise<void> {
  // A throttle write must not replace the 401 the caller is about to answer with.
  await recordLoginFailure(db, [{ key, freeFails: PASSCODE_FREE_FAILS }])
    .catch((error: unknown) => console.warn('[clouddrive] could not record a failed passcode attempt:', error))
}

export async function notePasscodeSuccess(db: D1Database, key: string): Promise<void> {
  await clearLoginFailures(db, [{ key }])
    .catch((error: unknown) => console.warn('[clouddrive] could not clear the passcode throttle:', error))
}

/** How many statements one `db.batch` may carry before D1 stops answering. */
export const D1_BATCH_CHUNK = 90

/**
 * Run a long statement list in D1-sized chunks.
 *
 * The WebDAV copy path learned the hard way that a batch of a few hundred statements is refused, so a
 * folder copy or a 200-part upload cannot build one giant batch. Each chunk is its own transaction: a
 * failure mid-list leaves earlier chunks applied, which is why the callers report per-entry results
 * rather than assuming all-or-nothing.
 */
export async function chunkedBatch(
  db: D1Database,
  statements: readonly D1PreparedStatement[],
  chunk: number = D1_BATCH_CHUNK,
): Promise<void> {
  for (let offset = 0; offset < statements.length; offset += chunk) {
    await db.batch(statements.slice(offset, offset + chunk))
  }
}

/**
 * Best-effort cleanup for the object a failed write has already orphaned. The caller is reporting a
 * bigger failure, and a bucket that will not delete is not worth replacing that message with.
 */
export async function deleteObjectQuietly(bucket: R2Bucket, key: string): Promise<void> {
  try {
    await bucket.delete(key)
  } catch (error) {
    console.warn('[clouddrive] cleanup could not delete an object:', key, error)
  }
}

/** The object bucket every primary-mount write goes through, or the 503 that says it is not bound. */
export async function requireBucket(c: Context<AppBindings>): Promise<R2Bucket> {
  const bucket = c.env.FILES
  if (!bucket) throw new ApiError(503, 'clouddrive_mount_unavailable', 'Object storage is not bound on this deployment')
  return bucket
}

/**
 * The owner's member switches, enforced at the doors a member can knock on. Reading them from the
 * owner's row is what makes the setting on the page a policy instead of a personal preference.
 */
export async function assertMemberAllowed(
  db: D1Database,
  userId: string,
  role: string | undefined,
  setting: 'shareAllowMemberShares' | 'syncAllowMemberSync',
): Promise<void> {
  if (role === 'owner') return
  const settings = await readCloudDriveSettings(db, userId)
  if (settings[setting]) return
  const code = setting === 'shareAllowMemberShares' ? 'clouddrive_member_shares_disabled' : 'clouddrive_member_sync_disabled'
  throw new ApiError(403, code, 'The owner has disabled this feature for members')
}
