import { parseDocument, DomUtils } from 'htmlparser2'
import type { Env } from '../env'
import { ApiError } from '../lib/errors'
import { decryptNavSecret } from '../lib/crypto'
import { acquireLease } from '../lib/lease'
import { parseBackupEndpoint } from '../backup/validation'
import { authHeader, baseUrl, childUrl, ensureDirs, webdavFetch } from '../backup/webdav'
import { readResponseBytesWithinLimit } from '../backup/common'
import { NAV_LIMITS } from '@shared/nav/model'
import { NavBackupSchema } from '@shared/nav/validation'
import type { NavBackup, NavBackupState } from '@shared/nav/model'
import type { WebdavConfig } from '@shared/types'
import { NavStore } from './store'
import { navWriteLeaseKey, withNavWriteLeaseForUser } from './lease'
import { getNavObject, selectNavStorage } from './storage'
import { restoreNavIcon } from './icon-store'

export interface NavBackupResult {
  ok: true
  filename: string
  verified: boolean
}

interface Connection {
  nav: NavStore
  config: WebdavConfig & { url: string }
  password: string
}

export interface NavBackupConnectionInput {
  url?: string
  username?: string
  password?: string
}

export interface NavWebdavBackupVersion {
  filename: string
  createdAt: number
}

const NAV_BACKUP_PREFIX = 'inkstone-nav-backup'
const NAV_TIMESTAMPED_RE = /^inkstone-nav-backup_(\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2})\.json$/
const PROPFIND_MAX_BYTES = 1024 * 1024
const PROPFIND_TIMEOUT_MS = 20_000

export function validateNavBackupFilename(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !NAV_TIMESTAMPED_RE.test(value)) {
    throw ApiError.badRequest('Invalid navigation backup filename')
  }
  return value
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let offset = 0; offset < bytes.byteLength; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
  }
  return btoa(binary)
}

export async function buildBackup(nav: NavStore, env: Env): Promise<NavBackup> {
  const [categories, links, visits, settings, iconRows] = await Promise.all([
    nav.categories(),
    nav.links(),
    nav.visits(),
    nav.settings(),
    env.DB.prepare('SELECT id, object_key, content_type FROM nav_icons WHERE user_id = ?1 ORDER BY created_at ASC, id ASC')
      .bind(nav.userId).all<{ id: string; object_key: string; content_type: string }>(),
  ])
  const kind = selectNavStorage(env)
  const icons: NonNullable<NavBackup['icons']> = []
  if (kind) {
    for (const row of iconRows.results) {
      const object = await getNavObject(env, kind, row.object_key)
      if (!object) continue
      const bytes = object.body instanceof ArrayBuffer
        ? new Uint8Array(object.body)
        : new Uint8Array(await new Response(object.body).arrayBuffer())
      icons.push({ id: row.id, contentType: row.content_type, data: bytesToBase64(bytes) })
    }
  }
  return {
    format: 'inkstone-nav-backup',
    version: 2,
    createdAt: Date.now(),
    categories: categories.map((category) => ({
      id: category.id,
      name: category.name,
      icon: category.icon,
      parentId: category.parentId,
      sortOrder: category.sortOrder,
      createdAt: category.createdAt,
      hasPassword: category.hasPassword,
      passwordMode: category.passwordMode,
      ...(category.kind ? { kind: category.kind } : {}),
    })),
    links: links.map((link) => ({
      id: link.id,
      title: link.title,
      url: link.url,
      icon: link.icon,
      description: link.description,
      tags: link.tags,
      categoryId: link.categoryId,
      pinned: link.pinned,
      pinnedOrder: link.pinnedOrder,
      sortOrder: link.sortOrder,
      createdAt: link.createdAt,
    })),
    visits,
    settings,
    ...(icons.length ? { icons } : {}),
  }
}

export async function restoreBackupIcons(env: Env, userId: string, icons: NavBackup['icons']): Promise<void> {
  if (!icons?.length) return
  await withNavWriteLeaseForUser(env.DB, userId, async () => {
    for (const icon of icons) await restoreNavIcon(env, userId, icon)
  })
}

async function loadConnection(
  env: Env,
  userId: string,
  nav: NavStore,
  input: NavBackupConnectionInput = {},
): Promise<Connection> {
  const config = await nav.webdavConfig()
  const rawUrl = input.url ?? config.url
  const username = (input.username ?? config.username).trim()
  if (!rawUrl?.trim() || !username) throw ApiError.badRequest('WebDAV url and username are required')
  if (username.includes(':') || /[\u0000-\u001f\u007f]/u.test(username)) {
    throw ApiError.badRequest('Invalid WebDAV username')
  }
  let parsed: URL
  try {
    parsed = parseBackupEndpoint(rawUrl, 'WebDAV URL')
  } catch (error) {
    throw ApiError.badRequest(error instanceof Error ? error.message : 'Invalid WebDAV URL')
  }
  let password: string | null | undefined = input.password
  if (password === undefined) {
    const secret = await nav.webdavSecret()
    password = secret ? await decryptNavSecret(env, userId, secret) : undefined
  }
  if (!password) throw new ApiError(401, 'wrong_password', 'A WebDAV password is required')
  return {
    nav,
    config: { url: parsed.toString(), username, prefix: '', mode: 'archive' },
    password,
  }
}

function backupFilename(timestamped: boolean, now = new Date()): string {
  if (!timestamped) return `${NAV_BACKUP_PREFIX}.json`
  const stamp = now.toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19)
  return `${NAV_BACKUP_PREFIX}_${stamp}.json`
}

async function saveState(nav: NavStore, state: NavBackupState): Promise<void> {
  await nav.saveBackupState({ ...state, history: state.history.slice(0, 400) })
}

async function recordSuccess(nav: NavStore, filename: string, timestamped: boolean): Promise<NavBackupState> {
  const state = await nav.backupState()
  const next: NavBackupState = {
    ...state,
    lastRunAt: Date.now(),
    lastStatus: 'success',
    lastError: null,
    lastFilename: filename,
    history: timestamped
      ? [filename, ...state.history.filter((entry) => entry !== filename)]
      : state.history,
  }
  await saveState(nav, next)
  return next
}

async function recordFailure(nav: NavStore, error: unknown): Promise<void> {
  const state = await nav.backupState()
  await saveState(nav, {
    ...state,
    lastRunAt: Date.now(),
    lastStatus: 'failed',
    lastError: (error instanceof Error ? error.message : String(error)).slice(0, 500),
  })
}

async function deleteRemote(config: WebdavConfig, password: string, filename: string): Promise<void> {
  const base = baseUrl(config)
  const auth = authHeader(config, { password })
  const response = await webdavFetch(childUrl(base, filename), {
    method: 'DELETE',
    headers: { Authorization: auth },
    signal: AbortSignal.timeout(15000),
  }, base.origin)
  await response.body?.cancel().catch(() => null)
  if (!response.ok && response.status !== 404) throw new Error(`Delete ${filename} failed: HTTP ${response.status}`)
}

async function pruneBackups(connection: Connection, state: NavBackupState): Promise<void> {
  const retention = state.retention
  if (!Number.isInteger(retention) || retention <= 0) return
  const doomed = state.history.slice(retention).filter((filename) => NAV_TIMESTAMPED_RE.test(filename))
  if (!doomed.length) return
  const removed = new Set<string>()
  for (const filename of doomed) {
    try {
      await deleteRemote(connection.config, connection.password, filename)
      removed.add(filename)
    } catch (error) {
      console.warn('[inkstone] Navigation backup retention failed:', error instanceof Error ? error.message : error)
    }
  }
  await saveState(connection.nav, { ...state, history: state.history.filter((filename) => !removed.has(filename)) })
}

async function verifyFile(base: URL, auth: string, filename: string, signal?: AbortSignal): Promise<boolean> {
  const response = await webdavFetch(childUrl(base, filename), {
    method: 'PROPFIND',
    headers: { Authorization: auth, Depth: '0' },
    signal,
  }, base.origin)
  await response.body?.cancel().catch(() => null)
  return response.status === 207 || response.ok
}

export async function navBackupStatus(nav: NavStore): Promise<ReturnType<typeof nav.webdavSettings> extends Promise<infer T> ? T & NavBackupState : never> {
  const [webdav, state] = await Promise.all([nav.webdavSettings(), nav.backupState()])
  return { ...webdav, ...state }
}

export async function performNavBackup(env: Env, userId: string, options: { timestamped: boolean }): Promise<NavBackupResult> {
  const nav = new NavStore(env.DB, userId)
  const release = await acquireLease(
    env.DB,
    navWriteLeaseKey(userId),
    30 * 60_000,
    'A navigation backup is already running',
  )
  try {
    const connection = await loadConnection(env, userId, nav)
    const backup = await buildBackup(nav, env)
    const filename = backupFilename(options.timestamped)
    const base = baseUrl(connection.config)
    const auth = authHeader(connection.config, { password: connection.password })
    const signal = AbortSignal.timeout(20000)
    await ensureDirs(base, auth, [], new Set(), signal)
    const payload = new TextEncoder().encode(JSON.stringify(backup))
    const response = await webdavFetch(childUrl(base, filename), {
      method: 'PUT',
      headers: { Authorization: auth, 'Content-Type': 'application/json', Overwrite: 'T' },
      body: payload as unknown as BodyInit,
      signal,
    }, base.origin)
    await response.body?.cancel().catch(() => null)
    if (!response.ok) throw new Error(`WebDAV upload failed: HTTP ${response.status}`)
    const verified = await verifyFile(base, auth, filename, signal)
    const state = await recordSuccess(nav, filename, options.timestamped)
    try {
      await pruneBackups(connection, state)
    } catch (error) {
      console.warn('[inkstone] Navigation backup retention failed:', error instanceof Error ? error.message : error)
    }
    return { ok: true, filename, verified }
  } catch (error) {
    await recordFailure(nav, error).catch(() => null)
    throw error
  } finally {
    await release()
  }
}

function localName(node: unknown): string {
  if (!node || typeof node !== 'object') return ''
  const name = (node as { name?: unknown }).name
  return typeof name === 'string' ? name.toLowerCase().split(':').pop() ?? '' : ''
}

function parseBackupVersions(xml: string, base: URL): NavWebdavBackupVersion[] {
  if (/<!DOCTYPE|<!ENTITY|[\u0000-\u0008\u000b\u000c\u000e-\u001f]/iu.test(xml)) {
    throw new ApiError(502, 'nav_webdav_failed', 'WebDAV returned unsafe XML')
  }
  const document = parseDocument(xml, { xmlMode: true, decodeEntities: true })
  const root = document.children.find((node) => node.type === 'tag')
  if (!root || localName(root) !== 'multistatus') {
    throw new ApiError(502, 'nav_webdav_failed', 'WebDAV returned an invalid directory listing')
  }
  const directory = new URL('.', base)
  const versions = new Map<string, NavWebdavBackupVersion>()
  for (const hrefElement of DomUtils.findAll((node) => localName(node) === 'href', document.children)) {
    const href = DomUtils.textContent(hrefElement).trim()
    if (!href) continue
    let target: URL
    try {
      target = new URL(href, base)
    } catch {
      throw new ApiError(502, 'nav_webdav_failed', 'WebDAV returned an invalid backup URL')
    }
    if (target.origin !== base.origin || target.username || target.password) {
      throw new ApiError(502, 'nav_webdav_failed', 'WebDAV returned a backup URL from another origin')
    }
    const relative = target.pathname.slice(directory.pathname.length)
    if (!target.pathname.startsWith(directory.pathname) || relative.includes('/')) continue
    const match = NAV_TIMESTAMPED_RE.exec(relative)
    if (!match) continue
    const createdAt = Date.parse(`${match[1]!.replace('_', 'T').replace(/-(\d{2})-(\d{2})$/, ':$1:$2')}Z`)
    if (!Number.isFinite(createdAt)) continue
    versions.set(relative, { filename: relative, createdAt })
  }
  return [...versions.values()].sort((left, right) => right.createdAt - left.createdAt || right.filename.localeCompare(left.filename))
}

async function listRemoteBackups(connection: Connection): Promise<NavWebdavBackupVersion[]> {
  const base = baseUrl(connection.config)
  const response = await webdavFetch(base.toString(), {
    method: 'PROPFIND',
    headers: {
      Authorization: authHeader(connection.config, { password: connection.password }),
      Depth: '1',
      'Content-Type': 'application/xml; charset=utf-8',
    },
    signal: AbortSignal.timeout(PROPFIND_TIMEOUT_MS),
  }, base.origin)
  if (response.status === 401) {
    await response.body?.cancel().catch(() => null)
    throw new ApiError(401, 'wrong_password', 'Incorrect WebDAV username or password')
  }
  if (response.status !== 207 && !response.ok) {
    await response.body?.cancel().catch(() => null)
    throw new ApiError(502, 'nav_webdav_failed', `WebDAV directory listing failed: HTTP ${response.status}`)
  }
  let bytes: Uint8Array
  try {
    bytes = await readResponseBytesWithinLimit(response, PROPFIND_MAX_BYTES)
  } catch (error) {
    throw new ApiError(502, 'nav_webdav_failed', error instanceof Error ? error.message : 'WebDAV directory listing is too large')
  }
  let xml: string
  try {
    xml = new TextDecoder().decode(bytes)
  } catch {
    throw new ApiError(502, 'nav_webdav_failed', 'WebDAV returned an unreadable directory listing')
  }
  return parseBackupVersions(xml, base)
}

export async function listNavBackups(
  env: Env,
  userId: string,
  input: NavBackupConnectionInput = {},
): Promise<{ versions: NavWebdavBackupVersion[] }> {
  const nav = new NavStore(env.DB, userId)
  const connection = await loadConnection(env, userId, nav, input)
  return { versions: await listRemoteBackups(connection) }
}

async function downloadBackup(
  connection: Connection,
  filename: string,
): Promise<NavBackup> {
  const base = baseUrl(connection.config)
  const response = await webdavFetch(childUrl(base, filename), {
    method: 'GET',
    headers: { Authorization: authHeader(connection.config, { password: connection.password }) },
    signal: AbortSignal.timeout(20000),
  }, base.origin)
  if (response.status === 404) {
    await response.body?.cancel().catch(() => null)
    throw new ApiError(404, 'not_found', 'Backup file not found')
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => null)
    throw new ApiError(502, 'nav_webdav_failed', `WebDAV download failed: HTTP ${response.status}`)
  }
  const bytes = await readResponseBytesWithinLimit(response, NAV_LIMITS.restoreBytes)
  let raw: unknown
  try {
    raw = JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    throw ApiError.badRequest('Backup file is not valid JSON')
  }
  const parsed = NavBackupSchema.safeParse(raw)
  if (!parsed.success) throw ApiError.badRequest('Backup file has an unsupported format')
  return parsed.data as NavBackup
}

export async function restoreNavBackup(
  env: Env,
  userId: string,
  input: NavBackupConnectionInput & { filename?: string } = {},
): Promise<{
  restoredLinks: number
  restoredCategories: number
  restoredVisits: number
  unlockedCategoryNames: string[]
  filename: string
}> {
  const selectedFilename = validateNavBackupFilename(input.filename)
  const nav = new NavStore(env.DB, userId)
  const connection = await loadConnection(env, userId, nav, input)
  const filenames = selectedFilename
    ? [selectedFilename]
    : (await listRemoteBackups(connection)).map((version) => version.filename)
  if (!filenames.length) throw new ApiError(404, 'not_found', 'No navigation backups were found')
  let downloaded: { backup: NavBackup; filename: string } | null = null
  for (const filename of filenames) {
    try {
      const backup = await downloadBackup(connection, filename)
      downloaded = { backup, filename }
      break
    } catch (error) {
      if (selectedFilename || !(error instanceof ApiError) || error.status !== 404) throw error
    }
  }
  if (!downloaded) throw new ApiError(404, 'not_found', 'Backup file not found')
  const result = await nav.restore(downloaded.backup)
  await restoreBackupIcons(env, userId, downloaded.backup.icons)
  return { ...result, filename: downloaded.filename }
}
