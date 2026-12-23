import wasmUrl from 'sql.js/dist/sql-wasm.wasm?url'
import type { Database as SqlJsDatabase, SqlJsStatic } from 'sql.js'
import { createStore, del, get, set } from 'idb-keyval'
import type { QueryResult } from '@shared/development/database/types'
import { isWriteSql } from '@shared/development/database/sql-utils'
import { t } from '../../../lib/i18n'
import { runSqliteQuery, runSqliteTransaction } from './sqlite-query'
import { preferenceStorageKey } from './preferences'
import {
  isLocalSqliteFileName,
  MAX_LOCAL_SQLITE_FILE_BYTES,
  type LocalSqliteCleanupResult,
  type LocalSqliteOpenFile,
  type LocalSqliteRecent,
  type LocalSqliteSaveOptions,
  type LocalSqliteSaveResult,
  type LocalSqliteStorageInfo,
  type StudioDriver,
  type StudioQueryOptions,
  type StudioStatement,
} from './drivers'

const SQLITE_HEADER = new Uint8Array([83, 81, 76, 105, 116, 101, 32, 102, 111, 114, 109, 97, 116, 32, 51, 0])
const RECENT_FILES_KEY = 'inkstone.development.database.local-files.v1'
const RECENT_FILES_LIMIT = 12
const OPFS_DIRECTORY = 'database-studio'
const HANDLE_STORE = createStore('inkstone-database-studio', 'local-file-handles')
const LOCAL_ID_PATTERN = /^[a-zA-Z0-9-]+$/
const SNAPSHOT_FILE_PATTERN = /^([a-zA-Z0-9-]+)\.sqlite$/

let sqlPromise: Promise<SqlJsStatic> | null = null

export class LocalSqliteValidationError extends Error {
  constructor(
    readonly code: 'extension' | 'size' | 'header',
    message: string,
  ) {
    super(message)
    this.name = 'LocalSqliteValidationError'
  }
}

interface MemorySqliteOptions {
  opfsId?: string
  handle?: FileSystemFileHandle
  onDirtyChange?: (dirty: boolean) => void
  onWarning?: (message: string) => void
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function assertLocalName(name: string): void {
  if (!isLocalSqliteFileName(name)) {
    throw new LocalSqliteValidationError('extension', t('development.database.error.invalid_file_extension'))
  }
}

function assertLocalId(id: string): void {
  if (!LOCAL_ID_PATTERN.test(id)) throw new Error(t('development.database.error.invalid_storage_id'))
}

export function assertLocalSqliteHeader(bytes: Uint8Array): void {
  if (bytes.length < SQLITE_HEADER.length || SQLITE_HEADER.some((byte, index) => bytes[index] !== byte)) {
    throw new LocalSqliteValidationError('header', t('development.database.error.invalid_sqlite_header'))
  }
}

export function assertLocalSqliteBytes(bytes: Uint8Array, name: string): void {
  assertLocalName(name)
  if (bytes.length > MAX_LOCAL_SQLITE_FILE_BYTES) {
    throw new LocalSqliteValidationError('size', t('development.database.error.sqlite_too_large'))
  }
  assertLocalSqliteHeader(bytes)
}

function browserStorage(): Storage {
  if (typeof localStorage === 'undefined') throw new Error(t('development.database.error.local_storage_unavailable'))
  return localStorage
}

function isRecent(value: unknown): value is LocalSqliteRecent {
  if (!value || typeof value !== 'object') return false
  const entry = value as Partial<LocalSqliteRecent>
  return typeof entry.id === 'string'
    && LOCAL_ID_PATTERN.test(entry.id)
    && typeof entry.name === 'string'
    && isLocalSqliteFileName(entry.name)
    && typeof entry.size === 'number'
    && Number.isSafeInteger(entry.size)
    && entry.size >= 0
    && entry.size <= MAX_LOCAL_SQLITE_FILE_BYTES
    && typeof entry.updatedAt === 'number'
    && Number.isFinite(entry.updatedAt)
    && (entry.storage === 'opfs' || entry.storage === 'handle')
    && (entry.fingerprint === undefined || (typeof entry.fingerprint === 'string' && entry.fingerprint.length > 0 && entry.fingerprint.length <= 512))
}

function fileFingerprint(file: Pick<File, 'name' | 'size' | 'lastModified'>): string {
  return `${file.name}:${file.size}:${file.lastModified}`
}

export function listRecentLocalSqliteFiles(): LocalSqliteRecent[] {
  const raw = browserStorage().getItem(preferenceStorageKey(RECENT_FILES_KEY))
  if (!raw) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new Error(t('development.database.error.recent_metadata_read', { detail: errorMessage(error) }))
  }
  if (!Array.isArray(parsed) || !parsed.every(isRecent)) {
    throw new Error(t('development.database.error.recent_metadata_invalid'))
  }
  return parsed.toSorted((left, right) => right.updatedAt - left.updatedAt).slice(0, RECENT_FILES_LIMIT)
}

function rememberRecent(entry: LocalSqliteRecent): void {
  const next = [
    entry,
    ...listRecentLocalSqliteFiles().filter((current) => current.id !== entry.id),
  ].toSorted((left, right) => right.updatedAt - left.updatedAt).slice(0, RECENT_FILES_LIMIT)
  try {
    browserStorage().setItem(preferenceStorageKey(RECENT_FILES_KEY), JSON.stringify(next))
  } catch (error) {
    throw new Error(t('development.database.error.recent_metadata_save', { detail: errorMessage(error) }))
  }
}

function touchRecent(entry: LocalSqliteRecent): LocalSqliteRecent {
  const recent = { ...entry, updatedAt: Date.now() }
  rememberRecent(recent)
  return recent
}

/** Removes a recent entry together with its OPFS snapshot and stored file handle. */
export async function removeRecentLocalSqliteFile(id: string): Promise<void> {
  assertLocalId(id)
  const remaining = listRecentLocalSqliteFiles().filter((entry) => entry.id !== id)
  browserStorage().setItem(preferenceStorageKey(RECENT_FILES_KEY), JSON.stringify(remaining))
  try {
    await del(handleKey(id), HANDLE_STORE)
  } catch (error) {
    console.warn('[inkstone] The local SQLite file handle could not be removed', error)
  }
  if (canUseOpfs()) {
    try {
      const directory = await opfsDirectory()
      await directory.removeEntry(`${id}.sqlite`)
    } catch (error) {
      // A handle-only entry has no OPFS snapshot; only unexpected failures deserve a warning.
      if (!(error instanceof DOMException && error.name === 'NotFoundError')) {
        console.warn('[inkstone] The local SQLite OPFS snapshot could not be removed', error)
      }
    }
  }
}

function handleKey(id: string): string {
  assertLocalId(id)
  return `handle:${id}`
}

function canUseOpfs(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.storage?.getDirectory === 'function'
}

async function opfsDirectory(): Promise<FileSystemDirectoryHandle> {
  if (!canUseOpfs()) throw new Error(t('development.database.error.opfs_unavailable'))
  const root = await navigator.storage.getDirectory()
  return root.getDirectoryHandle(OPFS_DIRECTORY, { create: true })
}

async function assertStorageQuota(needed: number, replaced: number): Promise<void> {
  if (typeof navigator === 'undefined' || typeof navigator.storage?.estimate !== 'function') return
  let estimate: StorageEstimate
  try {
    estimate = await navigator.storage.estimate()
  } catch (error) {
    console.warn('[inkstone] local SQLite storage quota could not be estimated', error)
    return
  }
  const quota = typeof estimate.quota === 'number' ? estimate.quota : 0
  const usage = typeof estimate.usage === 'number' ? estimate.usage : 0
  if (quota <= 0) return
  if (usage - replaced + needed > quota) {
    throw new Error(t('development.database.local.quota_exceeded'))
  }
}

async function writeOpfs(id: string, bytes: Uint8Array): Promise<void> {
  assertLocalId(id)
  assertLocalSqliteBytes(bytes, `${id}.sqlite`)
  const directory = await opfsDirectory()
  let existingSize = 0
  try {
    existingSize = (await (await directory.getFileHandle(`${id}.sqlite`)).getFile()).size
  } catch (error) {
    const missing = typeof error === 'object' && error !== null && 'name' in error
      && (error.name === 'NotFoundError' || (error instanceof Error && error.message.startsWith('Missing file')))
    if (!missing) console.warn('[inkstone] local SQLite snapshot size could not be read before writing', error)
  }
  await assertStorageQuota(bytes.byteLength, existingSize)
  const handle = await directory.getFileHandle(`${id}.sqlite`, { create: true })
  const writable = await handle.createWritable()
  const writableBytes = new Uint8Array(bytes.byteLength)
  writableBytes.set(bytes)
  try {
    await writable.write(writableBytes)
    await writable.close()
  } catch (error) {
    try {
      await writable.abort()
    } catch (abortError) {
      console.warn('[inkstone] local SQLite OPFS write could not be aborted', abortError)
    }
    throw error
  }
}

async function readOpfs(id: string, name: string): Promise<File> {
  assertLocalId(id)
  assertLocalName(name)
  const directory = await opfsDirectory()
  const handle = await directory.getFileHandle(`${id}.sqlite`)
  const file = await handle.getFile()
  assertLocalSqliteBytes(new Uint8Array(await file.arrayBuffer()), name)
  return file
}

async function writeHandle(handle: FileSystemFileHandle, bytes: Uint8Array): Promise<void> {
  assertLocalSqliteBytes(bytes, handle.name)
  const writable = await handle.createWritable()
  const writableBytes = new Uint8Array(bytes.byteLength)
  writableBytes.set(bytes)
  try {
    await writable.write(writableBytes)
    await writable.close()
  } catch (error) {
    try {
      await writable.abort()
    } catch (abortError) {
      console.warn('[inkstone] local SQLite direct write could not be aborted', abortError)
    }
    throw error
  }
}

export interface LocalSqliteByteSource {
  name: string
  opfsId?: string
  handle?: FileSystemFileHandle
  file?: File
}

export async function readLocalSqliteSourceBytes(source: LocalSqliteByteSource): Promise<Uint8Array | null> {
  const { handle, opfsId, file } = source
  const attempts: Array<() => Promise<Uint8Array>> = []
  if (handle) {
    attempts.push(async () => {
      const opened = await handle.getFile()
      const bytes = new Uint8Array(await opened.arrayBuffer())
      assertLocalSqliteBytes(bytes, opened.name)
      return bytes
    })
  }
  if (opfsId) {
    attempts.push(async () => {
      const stored = await readOpfs(opfsId, source.name)
      return new Uint8Array(await stored.arrayBuffer())
    })
  }
  if (file) {
    attempts.push(async () => {
      assertLocalName(file.name)
      const bytes = new Uint8Array(await file.arrayBuffer())
      assertLocalSqliteBytes(bytes, file.name)
      return bytes
    })
  }
  let lastError: unknown
  for (const attempt of attempts) {
    try {
      return await attempt()
    } catch (error) {
      // A revoked file handle or an OPFS quota failure must fall through to the next source,
      // not make an otherwise readable database look corrupt.
      lastError = error
    }
  }
  if (lastError) throw lastError
  return null
}

async function loadSql(): Promise<SqlJsStatic> {
  if (!sqlPromise) {
    sqlPromise = import('sql.js').then((module) => module.default({ locateFile: () => wasmUrl })).catch((error) => {
      sqlPromise = null
      throw error
    })
  }
  return sqlPromise
}

async function emptySqliteBytes(): Promise<Uint8Array> {
  const SQL = await loadSql()
  const db = new SQL.Database()
  try {
    return db.export()
  } finally {
    db.close()
  }
}

function newLocalId(): string {
  return crypto.randomUUID()
}

function inMemoryFile(name: string, bytes: Uint8Array): File {
  return new File([new Uint8Array(bytes)], name, { type: 'application/x-sqlite3' })
}

export async function createLocalSqliteFile(name: string): Promise<LocalSqliteOpenFile> {
  assertLocalName(name)
  const bytes = await emptySqliteBytes()
  if (!canUseOpfs()) {
    return {
      name,
      file: inMemoryFile(name, bytes),
      notice: t('development.database.local.notice_opfs_unavailable_create'),
    }
  }
  try {
    const id = newLocalId()
    await writeOpfs(id, bytes)
    const recent = { id, name, size: bytes.length, updatedAt: Date.now(), storage: 'opfs' as const }
    rememberRecent(recent)
    return { name, opfsId: id, recent }
  } catch (error) {
    return {
      name,
      file: inMemoryFile(name, bytes),
      notice: t('development.database.local.notice_opfs_persistence_failed_create', { detail: errorMessage(error) }),
    }
  }
}

export async function openLocalSqliteFile(file: File, handle?: FileSystemFileHandle): Promise<LocalSqliteOpenFile> {
  assertLocalName(file.name)
  if (file.size > MAX_LOCAL_SQLITE_FILE_BYTES) {
    throw new LocalSqliteValidationError('size', t('development.database.error.sqlite_too_large'))
  }
  const bytes = new Uint8Array(await file.arrayBuffer())
  assertLocalSqliteBytes(bytes, file.name)

  if (canUseOpfs()) {
    try {
      const fingerprint = fileFingerprint(file)
      const existing = listRecentLocalSqliteFiles().find((entry) => entry.fingerprint === fingerprint && entry.storage === 'opfs')
      const id = existing?.id ?? newLocalId()
      await writeOpfs(id, bytes)
      const recent: LocalSqliteRecent = { id, name: file.name, size: bytes.length, updatedAt: Date.now(), storage: 'opfs', fingerprint }
      rememberRecent(recent)
      return { name: file.name, opfsId: id, recent, ...(handle ? { handle } : {}) }
    } catch (error) {
      return {
        name: file.name,
        file,
        ...(handle ? { handle } : {}),
        notice: t('development.database.local.notice_opfs_persistence_failed_open', { detail: errorMessage(error) }),
      }
    }
  }

  if (handle) {
    try {
      const id = newLocalId()
      await set(handleKey(id), handle, HANDLE_STORE)
      const recent = { id, name: handle.name, size: bytes.length, updatedAt: Date.now(), storage: 'handle' as const }
      rememberRecent(recent)
      return { name: handle.name, file, handle, recent }
    } catch (error) {
      return {
        name: file.name,
        file,
        handle,
        notice: t('development.database.local.notice_recent_metadata_failed', { detail: errorMessage(error) }),
      }
    }
  }

  return {
    name: file.name,
    file,
    notice: t('development.database.local.notice_opfs_unavailable_open'),
  }
}

export async function openRecentLocalSqliteFile(id: string): Promise<LocalSqliteOpenFile> {
  const entry = listRecentLocalSqliteFiles().find((recent) => recent.id === id)
  if (!entry) throw new Error(t('development.database.error.recent_not_found'))

  if (entry.storage === 'opfs') {
    const file = await readOpfs(entry.id, entry.name)
    const recent = touchRecent(entry)
    return { name: entry.name, file, opfsId: entry.id, recent }
  }

  let handleError: unknown
  try {
    const handle = await get<FileSystemFileHandle | undefined>(handleKey(entry.id), HANDLE_STORE)
    if (handle) {
      const file = await handle.getFile()
      const bytes = new Uint8Array(await file.arrayBuffer())
      assertLocalSqliteBytes(bytes, entry.name)
      const recent = touchRecent(entry)
      return { name: entry.name, file, handle, recent }
    }
    handleError = new Error(t('development.database.error.handle_unavailable'))
  } catch (error) {
    handleError = error
  }

  try {
    const file = await readOpfs(entry.id, entry.name)
    const fallback = touchRecent({ ...entry, storage: 'opfs' })
    return {
      name: entry.name,
      file,
      opfsId: entry.id,
      recent: fallback,
      notice: t('development.database.local.notice_handle_fallback', { detail: errorMessage(handleError) }),
    }
  } catch (opfsError) {
    throw new Error(t('development.database.error.recent_open_failed', { direct: errorMessage(handleError), opfs: errorMessage(opfsError) }))
  }
}

export interface LocalSqlitePersistOptions {
  bytes: Uint8Array
  name: string
  opfsId?: string
  handle?: FileSystemFileHandle
  /** A Save As target; it takes precedence over the currently bound handle. */
  nextHandle?: FileSystemFileHandle
  saveAs?: boolean
  onWarning?: (message: string) => void
}

export interface LocalSqlitePersisted {
  result: LocalSqliteSaveResult
  /** The live storage pointers; a failed OPFS write must not be remembered as the source. */
  opfsId?: string
  handle?: FileSystemFileHandle
}

export async function persistLocalSqliteBytes(options: LocalSqlitePersistOptions): Promise<LocalSqlitePersisted> {
  const { bytes, name } = options
  assertLocalSqliteBytes(bytes, name)
  const id = options.saveAs || !options.opfsId ? newLocalId() : options.opfsId
  const directHandle = options.nextHandle ?? (options.saveAs ? undefined : options.handle)
  let directSaved = false
  let opfsSaved = false
  let directError: unknown
  let opfsError: unknown
  if (directHandle) {
    try {
      await writeHandle(directHandle, bytes)
      directSaved = true
    } catch (error) {
      directError = error
    }
  }
  if (!directSaved) {
    try {
      await writeOpfs(id, bytes)
      opfsSaved = true
    } catch (error) {
      opfsError = error
    }
  }

  if (!directSaved && !opfsSaved) {
    const detail = [
      directHandle ? t('development.database.error.save_direct_part', { detail: errorMessage(directError) }) : '',
      t('development.database.error.save_browser_part', { detail: errorMessage(opfsError) }),
    ].filter(Boolean).join(' ')
    throw new Error(t('development.database.error.save_failed', { detail }))
  }

  if (directHandle && !directSaved) {
    options.onWarning?.(t('development.database.local.warning_direct_failed', { detail: errorMessage(directError) }))
  }

  let storedHandle = directSaved ? directHandle : undefined
  if (storedHandle) {
    try {
      await set(handleKey(id), storedHandle, HANDLE_STORE)
    } catch (error) {
      if (!opfsSaved) throw new Error(t('development.database.error.save_handle_failed', { detail: errorMessage(error) }))
      options.onWarning?.(t('development.database.local.warning_handle_recent_failed', { detail: errorMessage(error) }))
      storedHandle = undefined
    }
  }
  if (directSaved && canUseOpfs()) {
    try {
      const directory = await opfsDirectory()
      await directory.removeEntry(`${id}.sqlite`)
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'NotFoundError')) {
        console.warn('[inkstone] local SQLite previous snapshot could not be removed after direct save', error)
      }
    }
  }

  const recentList = listRecentLocalSqliteFiles()
  let fingerprint = recentList.find((entry) => entry.id === id)?.fingerprint
    ?? (options.opfsId ? recentList.find((entry) => entry.id === options.opfsId)?.fingerprint : undefined)
  if (storedHandle) {
    try {
      fingerprint = fileFingerprint(await storedHandle.getFile())
    } catch (error) {
      console.warn('[inkstone] local SQLite handle metadata could not be read after saving', error)
    }
  }
  const recent: LocalSqliteRecent = {
    id,
    name,
    size: bytes.length,
    updatedAt: Date.now(),
    storage: storedHandle ? 'handle' : 'opfs',
    ...(fingerprint ? { fingerprint } : {}),
  }
  rememberRecent(recent)
  if (options.opfsId && options.opfsId !== id) {
    try {
      await removeRecentLocalSqliteFile(options.opfsId)
    } catch (error) {
      console.warn('[inkstone] local SQLite previous snapshot could not be removed', error)
    }
  }
  return {
    result: {
      ...recent,
      ...(storedHandle ? { handle: storedHandle } : {}),
      ...(opfsSaved ? { opfsId: id } : {}),
    },
    ...(opfsSaved ? { opfsId: id } : {}),
    ...(storedHandle ? { handle: storedHandle } : {}),
  }
}

async function listOpfsSnapshots(): Promise<Array<{ id: string; size: number }>> {
  if (!canUseOpfs()) return []
  const directory = await opfsDirectory()
  const entries = (directory as FileSystemDirectoryHandle & {
    entries?: () => AsyncIterable<[string, FileSystemHandle]>
  }).entries
  if (typeof entries !== 'function') return []
  const snapshots: Array<{ id: string; size: number }> = []
  for await (const [name, handle] of entries.call(directory)) {
    const match = SNAPSHOT_FILE_PATTERN.exec(name)
    if (!match || handle.kind !== 'file') continue
    try {
      const file = await (handle as FileSystemFileHandle).getFile()
      snapshots.push({ id: match[1]!, size: file.size })
    } catch (error) {
      console.warn('[inkstone] local SQLite snapshot size could not be read', error)
    }
  }
  return snapshots
}

export async function getLocalSqliteStorageInfo(): Promise<LocalSqliteStorageInfo> {
  let usage: number | null = null
  let quota: number | null = null
  if (typeof navigator !== 'undefined' && typeof navigator.storage?.estimate === 'function') {
    try {
      const estimate = await navigator.storage.estimate()
      usage = typeof estimate.usage === 'number' ? estimate.usage : null
      quota = typeof estimate.quota === 'number' ? estimate.quota : null
    } catch (error) {
      console.warn('[inkstone] browser storage estimate is unavailable', error)
    }
  }
  const snapshots = await listOpfsSnapshots()
  const referenced = new Set(listRecentLocalSqliteFiles().map((entry) => entry.id))
  let snapshotBytes = 0
  let orphanSnapshots = 0
  let orphanBytes = 0
  for (const snapshot of snapshots) {
    snapshotBytes += snapshot.size
    if (!referenced.has(snapshot.id)) {
      orphanSnapshots += 1
      orphanBytes += snapshot.size
    }
  }
  return {
    usage,
    quota,
    snapshots: snapshots.length,
    snapshotBytes,
    orphanSnapshots,
    orphanBytes,
  }
}

export async function cleanupLocalSqliteStorage(): Promise<LocalSqliteCleanupResult> {
  const snapshots = await listOpfsSnapshots()
  const referenced = new Set(listRecentLocalSqliteFiles().map((entry) => entry.id))
  const orphans = snapshots.filter((snapshot) => !referenced.has(snapshot.id))
  if (orphans.length === 0) return { removed: 0, freedBytes: 0 }
  const directory = await opfsDirectory()
  let removed = 0
  let freedBytes = 0
  for (const snapshot of orphans) {
    try {
      await directory.removeEntry(`${snapshot.id}.sqlite`)
      removed += 1
      freedBytes += snapshot.size
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'NotFoundError')) {
        console.warn('[inkstone] local SQLite orphan snapshot could not be removed', error)
      }
    }
  }
  return { removed, freedBytes }
}

export class MemorySqliteDriver implements StudioDriver {
  readonly type = 'sqlite' as const

  private db: SqlJsDatabase | null = null
  private initPromise: Promise<SqlJsDatabase> | null = null
  private closed = false
  private dirty = false
  private mutationRevision = 0
  private opfsId: string | undefined
  private handle: FileSystemFileHandle | undefined

  constructor(
    private readonly file: File | undefined,
    readonly label: string,
    private readonly options: MemorySqliteOptions = {},
  ) {
    this.opfsId = options.opfsId
    this.handle = options.handle
    if (file && file.size > MAX_LOCAL_SQLITE_FILE_BYTES) {
      throw new Error(t('development.database.error.sqlite_too_large'))
    }
  }

  private setDirty(dirty: boolean): void {
    if (this.dirty === dirty) return
    this.dirty = dirty
    this.options.onDirtyChange?.(dirty)
  }

  private getDb(): Promise<SqlJsDatabase> {
    if (this.closed) return Promise.reject(new Error(t('development.database.error.local_db_closed')))
    if (this.db) return Promise.resolve(this.db)
    if (!this.initPromise) {
      const init = (async () => {
        const SQL = await loadSql()
        const bytes = await readLocalSqliteSourceBytes({
          name: this.label,
          ...(this.opfsId ? { opfsId: this.opfsId } : {}),
          ...(this.handle ? { handle: this.handle } : {}),
          ...(this.file ? { file: this.file } : {}),
        })
        const db = bytes ? new SQL.Database(bytes) : new SQL.Database()
        if (this.closed) {
          db.close()
          throw new Error(t('development.database.error.local_db_closed'))
        }
        this.db = db
        return db
      })()
      this.initPromise = init.catch((error) => {
        this.initPromise = null
        throw error
      })
    }
    return this.initPromise
  }

  async query(sql: string, params: unknown[] = [], _options?: StudioQueryOptions): Promise<QueryResult> {
    const result = runSqliteQuery(await this.getDb(), sql, params)
    if (isWriteSql(sql)) {
      this.mutationRevision += 1
      this.setDirty(true)
    }
    return result
  }

  async exportFile(): Promise<Uint8Array> {
    return (await this.getDb()).export()
  }

  async save(options: LocalSqliteSaveOptions = {}): Promise<LocalSqliteSaveResult> {
    const revision = this.mutationRevision
    const persisted = await persistLocalSqliteBytes({
      bytes: await this.exportFile(),
      name: options.handle?.name ?? this.label,
      ...(this.opfsId ? { opfsId: this.opfsId } : {}),
      ...(this.handle ? { handle: this.handle } : {}),
      ...(options.handle ? { nextHandle: options.handle } : {}),
      ...(options.saveAs ? { saveAs: true } : {}),
      ...(this.options.onWarning ? { onWarning: this.options.onWarning } : {}),
    })
    this.opfsId = persisted.opfsId
    this.handle = persisted.handle
    if (revision === this.mutationRevision) this.setDirty(false)
    return { ...persisted.result, dirty: this.dirty }
  }

  async batch(statements: string[]): Promise<void> {
    return this.transaction(statements.map((sql) => ({ sql })))
  }

  async transaction(statements: StudioStatement[], options?: StudioQueryOptions): Promise<void> {
    const db = await this.getDb()
    await runSqliteTransaction(db, statements, { foreignKeysOff: options?.foreignKeysOff === true })
    if (statements.some((statement) => isWriteSql(statement.sql))) {
      this.mutationRevision += 1
      this.setDirty(true)
    }
  }

  isDirty(): boolean {
    return this.dirty
  }

  rebindStorage(storage: { opfsId?: string; handle?: FileSystemFileHandle }): void {
    this.opfsId = storage.opfsId
    this.handle = storage.handle
  }

  markSaved(): void {
    this.setDirty(false)
  }

  close(): void {
    this.closed = true
    const db = this.db
    this.db = null
    this.initPromise = null
    if (!db) return
    try {
      db.close()
    } catch (error) {
      console.warn('[inkstone] local SQLite database could not be closed', error)
    }
  }
}
