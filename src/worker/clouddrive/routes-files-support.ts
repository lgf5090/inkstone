/** Helpers shared by CloudDrive file routes: capability checks, entry parsing and visibility filtering. */
import type { Context } from 'hono'
import { parentPathOf, type CloudDriveEntry } from '@shared/clouddrive/model'
import { writableCloudDriveDriver } from '@shared/clouddrive/drivers'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { isValidId } from '../lib/id'
import { buildEntry, parsePath, resolveEntry, resolveMount, tagsForFiles, type CloudDriveFileRow, type CloudDriveMountInfo } from './lib'
import { effectiveMetas, hiddenByPatterns, isMetaUnlocked, metaCookieName, type EffectiveCloudDriveMeta } from './meta'
import { getCookie } from 'hono/cookie'
import { isVaultUnlocked, VAULT_UNLOCK_HEADER } from './vault'
import { folderHiddenPatterns, rowsByPaths, tagsOf, type TransferResult } from './store-files'

export const BODY_LIMIT = 64 * 1024
export const MAX_BATCH = 200
/** The reading of a folder nobody has annotated: no rules, no header, no password. */
export const NO_META: EffectiveCloudDriveMeta = {
  header: '', footer: '', hidePatterns: [], passwordHash: '', passwordPath: null, vaultPath: null,
}
export const EXTERNAL_UPLOAD_MAX_BYTES = 90 * 1024 * 1024
export const EXTERNAL_WRITE_TYPES: ReadonlySet<string> = new Set(['s3', 'webdav'])
export const externalWritable = (type: string): boolean => EXTERNAL_WRITE_TYPES.has(type) || writableCloudDriveDriver(type)

export function  userIdOf(c: Context<AppBindings>): string {
  return c.get('userId')
}

export function  mountIdOf(value: unknown): string {
  return typeof value === 'string' && value.length > 0 ? value : 'primary'
}

export async function  mountFor(c: Context<AppBindings>, userId: string, mountId: string): Promise<CloudDriveMountInfo> {
  return await resolveMount(c.env.DB, userId, mountId)
}

export async function  writableExternalMount(c: Context<AppBindings>, userId: string, mountId: string): Promise<CloudDriveMountInfo> {
  const mount = await mountFor(c, userId, mountId)
  if (mount.storageId === 'primary') throw ApiError.badRequest('This is not an external mount')
  if (mount.readOnly) throw new ApiError(403, 'clouddrive_read_only', 'This mount is read-only')
  if (!externalWritable(mount.storageType)) throw new ApiError(403, 'clouddrive_read_only', 'This storage type does not support writes')
  return mount
}

export async function  entriesOf(
  db: D1Database,
  userId: string,
  mount: CloudDriveMountInfo,
  rows: readonly CloudDriveFileRow[],
): Promise<CloudDriveEntry[]> {
  const tags = await tagsForFiles(db, userId, rows.map((row) => row.id))
  return rows.map((row) => buildEntry(row, mount, tags.get(row.id) ?? []))
}

export async function  entryOf(
  db: D1Database,
  userId: string,
  mount: CloudDriveMountInfo,
  row: CloudDriveFileRow,
): Promise<CloudDriveEntry> {
  return buildEntry(row, mount, await tagsOf(db, userId, row.id))
}

export function  parseIdList(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) throw ApiError.badRequest(`${field} must be an array of ids`)
  if (value.length > MAX_BATCH) throw ApiError.badRequest(`${field} holds at most ${MAX_BATCH} ids`)
  const ids = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'string' || !isValidId(item)) throw ApiError.badRequest(`${field} contains an invalid id`)
    ids.add(item)
  }
  if (ids.size === 0) throw ApiError.badRequest(`${field} must name at least one entry`)
  return [...ids]
}

export async function  resolveIdList(
  db: D1Database,
  userId: string,
  mountId: string,
  body: { ids?: unknown; paths?: unknown },
): Promise<string[]> {
  if (body.ids !== undefined) return parseIdList(body.ids, 'ids')
  if (body.paths === undefined) throw ApiError.badRequest('ids or paths is required')
  if (!Array.isArray(body.paths)) throw ApiError.badRequest('paths must be an array of paths')
  if (body.paths.length > MAX_BATCH) throw ApiError.badRequest(`paths holds at most ${MAX_BATCH} paths`)
  const paths = body.paths.map((item) => parsePath(item))
  const live = new Map((await rowsByPaths(db, userId, mountId, paths))
    .filter((row) => row.deleted_at === null)
    .map((row) => [row.path, row.id]))
  const ids: string[] = []
  for (const path of paths) {
    // One query resolved every path that names a live row; `resolveEntry` still answers the root and
    // the unknown paths, which is where the same 404 this loop used to raise comes from.
    ids.push(live.get(path) ?? (await resolveEntry(db, userId, mountId, path)).id)
  }
  if (ids.length === 0) throw ApiError.badRequest('paths must name at least one entry')
  return [...new Set(ids)]
}

export function  metadataObject(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

export function  parseConflict(value: unknown): { mode: 'rename' | 'overwrite' | 'skip' } {
  if (value === undefined || value === 'rename') return { mode: 'rename' }
  if (value === 'overwrite' || value === 'skip') return { mode: value }
  throw ApiError.badRequest('conflict must be rename, overwrite or skip')
}

export function  transferResponse(c: { json: (body: unknown, status?: number) => Response }, results: TransferResult[]): Response {
  const partial = results.some((result) => !result.ok || result.sourceRetained)
  return c.json({ results }, partial ? 207 : 200)
}

/**
 * Whether this reader may see inside a directory that carries a password. `cache` holds the answer per
 * locked path for the request, because a hundred rows can sit under the same lock and each check is a
 * D1 read plus a hash comparison.
 */
export async function  isMetaOpen(
  c: Context<AppBindings>,
  userId: string,
  mountId: string,
  meta: EffectiveCloudDriveMeta,
  cache: Map<string, boolean>,
): Promise<boolean> {
  const cacheKey = `${meta.passwordPath ?? ''}\u0000${meta.vaultPath ?? ''}`
  const known = cache.get(cacheKey)
  if (known !== undefined) return known
  if (meta.vaultPath && !await isVaultUnlocked(c.env.DB, userId, mountId, meta.vaultPath, c.req.header(VAULT_UNLOCK_HEADER))) {
    cache.set(cacheKey, false)
    return false
  }
  if (!meta.passwordHash || !meta.passwordPath) return true
  const cookie = getCookie(c, await metaCookieName(mountId, meta.passwordPath))
  const open = await isMetaUnlocked(c.env.DB, userId, mountId, meta.passwordPath, cookie)
  cache.set(cacheKey, open)
  return open
}

export async function  filterMetaVisible<T extends { name: string; path: string }>(
  c: Context<AppBindings>,
  userId: string,
  mountId: string,
  rows: readonly T[],
): Promise<T[]> {
  if (rows.length === 0) return []
  const parents = rows.map((row) => parentPathOf(row.path))
  const [metas, folderRules] = await Promise.all([
    effectiveMetas(c.env.DB, userId, mountId, parents),
    folderHiddenPatterns(c.env.DB, userId, mountId, parents),
  ])
  // A folder's rules live in two places — the metadata table the mount-path view writes and the row's
  // own JSON the inspector writes — and the directory listing honours both, so anything that shows a
  // list has to as well or the same file hides in one view and not another.
  const unlocked = new Map<string, boolean>()
  const visible: T[] = []
  for (const row of rows) {
    const parent = parentPathOf(row.path)
    const meta = metas.get(parent) ?? NO_META
    if (hiddenByPatterns(row.name, [...meta.hidePatterns, ...(folderRules.get(parent) ?? [])])) continue
    if (await isMetaOpen(c, userId, mountId, meta, unlocked)) visible.push(row)
  }
  return visible
}
