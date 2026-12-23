import {
  D1_MAX_BOUND_PARAMETERS,
  D1_MAX_SQL_BYTES,
  MAX_QUERY_BYTES,
  MAX_QUERY_ROWS,
  MAX_SQL_LENGTH,
  type DatabaseCapabilities,
  type DatabaseDriverType,
  type QueryResult,
} from '@shared/development/database/types'
import { isWriteSql } from '@shared/development/database/sql-utils'
import { t } from '../../../lib/i18n'
import { runQuery, runBatch, runTransaction, MAX_BATCH_STATEMENTS } from './api'

export interface StudioQueryOptions {
  recordHistory?: boolean
  confirmProduction?: boolean
  foreignKeysOff?: boolean
  signal?: AbortSignal
}

export interface StudioStatement {
  sql: string
  params?: unknown[]
}

export function isAbortError(error: unknown): error is Error {
  return typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError'
}

function abortError(signal?: AbortSignal): Error {
  const reason = signal?.reason
  if (reason instanceof Error && reason.name === 'AbortError') return reason
  const error = new Error('The operation was aborted.')
  error.name = 'AbortError'
  return error
}

function mainThreadAbortError(): Error {
  const error = new Error('The main-thread SQLite fallback cannot interrupt an active query or transaction.')
  error.name = 'AbortError'
  return error
}

function transferableBuffer(bytes: Uint8Array): ArrayBuffer {
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength && bytes.buffer instanceof ArrayBuffer) {
    return bytes.buffer
  }
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}

export interface LocalSqliteRecent {
  id: string
  name: string
  size: number
  updatedAt: number
  storage: 'opfs' | 'handle'
  fingerprint?: string
}

export interface LocalSqliteStorageInfo {
  usage: number | null
  quota: number | null
  snapshots: number
  snapshotBytes: number
  orphanSnapshots: number
  orphanBytes: number
}

export interface LocalSqliteCleanupResult {
  removed: number
  freedBytes: number
}

export interface LocalSqliteSaveResult extends LocalSqliteRecent {
  handle?: FileSystemFileHandle
  dirty?: boolean
  /** Set only when an OPFS snapshot was written; a direct-file-only save must not point OPFS at it. */
  opfsId?: string
}

export interface LocalSqliteSaveOptions {
  handle?: FileSystemFileHandle
  saveAs?: boolean
}

export interface StudioDriver {
  readonly type: 'd1' | 'turso' | 'sqlite'
  readonly label: string
  readonly canCancelQuery?: boolean
  query(sql: string, params?: unknown[], options?: StudioQueryOptions): Promise<QueryResult>
  batch?(statements: string[], options?: StudioQueryOptions): Promise<void>
  transaction(statements: StudioStatement[], options?: StudioQueryOptions): Promise<void>
  exportFile?(): Promise<Uint8Array>
  save?(options?: LocalSqliteSaveOptions): Promise<LocalSqliteSaveResult>
  /** A Save As changes where the database lives; the live driver keeps its in-memory state. */
  rebindStorage?(storage: { opfsId?: string; handle?: FileSystemFileHandle }): void
  isDirty(): boolean
  markSaved(): void
  close(): void
}

export type DriverSource =
  | { kind: 'remote'; connectionId: string; type: 'd1' | 'turso'; label: string }
  | {
      kind: 'local'
      label: string
      file?: File
      opfsId?: string
      handle?: FileSystemFileHandle
      onDirtyChange?: (dirty: boolean) => void
      onWarning?: (message: string) => void
    }

export interface LocalSqliteOpenFile {
  name: string
  file?: File
  opfsId?: string
  handle?: FileSystemFileHandle
  recent?: LocalSqliteRecent
  notice?: string
}

export async function listRecentLocalSqliteFiles(): Promise<LocalSqliteRecent[]> {
  return (await import('./sqlite-memory')).listRecentLocalSqliteFiles()
}

export async function removeRecentLocalSqliteFile(id: string): Promise<void> {
  return (await import('./sqlite-memory')).removeRecentLocalSqliteFile(id)
}

export async function createLocalSqliteFile(name: string): Promise<LocalSqliteOpenFile> {
  return (await import('./sqlite-memory')).createLocalSqliteFile(name)
}

export async function openLocalSqliteFile(file: File, handle?: FileSystemFileHandle): Promise<LocalSqliteOpenFile> {
  return (await import('./sqlite-memory')).openLocalSqliteFile(file, handle)
}

export async function openRecentLocalSqliteFile(id: string): Promise<LocalSqliteOpenFile> {
  return (await import('./sqlite-memory')).openRecentLocalSqliteFile(id)
}

export async function getLocalSqliteStorageInfo(): Promise<LocalSqliteStorageInfo> {
  return (await import('./sqlite-memory')).getLocalSqliteStorageInfo()
}

export async function cleanupLocalSqliteStorage(): Promise<LocalSqliteCleanupResult> {
  return (await import('./sqlite-memory')).cleanupLocalSqliteStorage()
}

export async function validateLocalSqliteHeader(file: File): Promise<void> {
  const bytes = new Uint8Array(await file.slice(0, 16).arrayBuffer())
  const { assertLocalSqliteHeader } = await import('./sqlite-memory')
  assertLocalSqliteHeader(bytes)
}

export type LocalSqlitePickerResult =
  | { kind: 'selected'; handle: FileSystemFileHandle }
  | { kind: 'cancelled' }
  | { kind: 'unavailable'; error?: unknown }

export async function pickLocalSqliteSaveHandle(name: string): Promise<LocalSqlitePickerResult> {
  if (typeof window === 'undefined') return { kind: 'unavailable' }
  const picker = (window as Window & {
    showSaveFilePicker?: (options: {
      suggestedName: string
      types: Array<{ description: string; accept: Record<string, string[]> }>
    }) => Promise<FileSystemFileHandle>
  }).showSaveFilePicker
  if (!picker) return { kind: 'unavailable' }
  try {
    const handle = await picker.call(window, {
      suggestedName: name,
      types: [{ description: 'SQLite database', accept: { 'application/x-sqlite3': [...LOCAL_SQLITE_FILE_EXTENSIONS] } }],
    })
    return { kind: 'selected', handle }
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') return { kind: 'cancelled' }
    return { kind: 'unavailable', error }
  }
}

const D1_MAX_PARAMETERS = D1_MAX_BOUND_PARAMETERS
const STUDIO_MAX_SQL_BYTES = MAX_SQL_LENGTH
const STUDIO_MAX_PARAMETERS = 1_000

export const DATABASE_CAPABILITIES = {
  d1: {
    canCancelQuery: false,
    supportsSchemaRebuild: true,
    supportsForeignKeyToggle: false,
    maxSqlBytes: D1_MAX_SQL_BYTES,
    maxParameters: D1_MAX_PARAMETERS,
    maxResultBytes: MAX_QUERY_BYTES,
    maxResultRows: MAX_QUERY_ROWS,
    summary: `D1 uses an atomic batch transaction, not a cross-request manual transaction. Limits: ${D1_MAX_SQL_BYTES / 1024} KB SQL per statement, ${D1_MAX_PARAMETERS} parameters, ${MAX_QUERY_ROWS.toLocaleString()} rows / ${MAX_QUERY_BYTES / (1024 * 1024)} MB per result.`,
    unavailableReasons: {
      canCancelQuery: 'D1 HTTP queries cannot be cancelled after submission; the server only applies a timeout.',
      supportsForeignKeyToggle: 'D1 migrations cannot toggle PRAGMA foreign_keys through the HTTP API.',
    },
  },
  turso: {
    canCancelQuery: false,
    supportsSchemaRebuild: true,
    supportsForeignKeyToggle: false,
    maxSqlBytes: STUDIO_MAX_SQL_BYTES,
    maxParameters: STUDIO_MAX_PARAMETERS,
    maxResultBytes: MAX_QUERY_BYTES,
    maxResultRows: MAX_QUERY_ROWS,
    summary: `Turso uses libSQL atomic batches, not a cross-request manual transaction. Studio limits: ${STUDIO_MAX_SQL_BYTES.toLocaleString()} SQL bytes, ${STUDIO_MAX_PARAMETERS.toLocaleString()} parameters, ${MAX_QUERY_ROWS.toLocaleString()} rows / ${MAX_QUERY_BYTES / (1024 * 1024)} MB per result.`,
    unavailableReasons: {
      canCancelQuery: 'libSQL HTTP requests cannot be cancelled after submission.',
      supportsForeignKeyToggle: 'Remote libSQL migrations cannot toggle PRAGMA foreign_keys through this adapter.',
    },
  },
  sqlite: {
    canCancelQuery: true,
    supportsSchemaRebuild: true,
    supportsForeignKeyToggle: true,
    maxSqlBytes: STUDIO_MAX_SQL_BYTES,
    maxParameters: STUDIO_MAX_PARAMETERS,
    maxResultBytes: MAX_QUERY_BYTES,
    maxResultRows: MAX_QUERY_ROWS,
    summary: 'Local SQLite supports Worker cancellation, persistent transactions and OPFS snapshots, with optional File System Access direct writes. Browsers without OPFS keep changes in memory until download.',
    unavailableReasons: {
      canCancelQuery: 'The main-thread SQLite fallback cannot interrupt an active query; Worker cancellation requires a file-backed Worker.',
    },
  },
} as const satisfies Record<DatabaseDriverType, DatabaseCapabilities>

export function getDatabaseCapabilities(type: DatabaseDriverType): DatabaseCapabilities {
  return DATABASE_CAPABILITIES[type]
}

export function createDriver(source: DriverSource): StudioDriver {
  if (source.kind === 'local') {
    // Every local database runs in the Worker when the platform can create one: queries, transactions
    // and exports are synchronous sql.js calls, so the main thread may only do async byte I/O.
    if (typeof Worker === 'function') return new SqliteWorkerDriver(source)
    return new LazyMemorySqliteDriver(source.file, source.label, source)
  }
  return new RemoteDriver(source.connectionId, source.type, source.label)
}

function assertD1ParameterCount(type: 'd1' | 'turso', params: readonly unknown[]): void {
  if (type === 'd1' && params.length > D1_MAX_PARAMETERS) {
    throw new Error(`D1 accepts at most ${D1_MAX_PARAMETERS} bound parameters per statement, got ${params.length}.`)
  }
}

export class RemoteDriver implements StudioDriver {
  readonly canCancelQuery = false

  constructor(
    private readonly connectionId: string,
    readonly type: 'd1' | 'turso',
    readonly label: string,
  ) {}

  query(sql: string, params: unknown[] = [], options?: StudioQueryOptions): Promise<QueryResult> {
    assertD1ParameterCount(this.type, params)
    return runQuery(
      this.connectionId,
      sql,
      params,
      options?.recordHistory === true,
      options?.confirmProduction === true,
      options?.signal,
    )
  }

  async batch(statements: string[], options?: StudioQueryOptions): Promise<void> {
    for (let index = 0; index < statements.length; index += MAX_BATCH_STATEMENTS) {
      await runBatch(
        this.connectionId,
        statements.slice(index, index + MAX_BATCH_STATEMENTS).map((sql) => ({ sql })),
        options?.recordHistory === true,
        options?.confirmProduction === true,
        options?.signal,
      )
    }
  }

  async transaction(statements: StudioStatement[], options?: StudioQueryOptions): Promise<void> {
    for (const statement of statements) assertD1ParameterCount(this.type, statement.params ?? [])
    await runTransaction(this.connectionId, statements, options?.confirmProduction === true, options?.signal)
  }

  isDirty(): boolean {
    return false
  }

  markSaved(): void {}

  close(): void {}
}

export const MAX_LOCAL_SQLITE_FILE_BYTES = 100 * 1024 * 1024

export const LOCAL_SQLITE_FILE_EXTENSIONS = ['.db', '.sqlite', '.sqlite3', '.db3'] as const

export function isLocalSqliteFileName(name: string): boolean {
  const lower = name.toLowerCase()
  return LOCAL_SQLITE_FILE_EXTENSIONS.some((extension) => lower.endsWith(extension))
}

interface WorkerReply {
  id: number
  ok: boolean
  result?: unknown
  error?: string
}

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
}

export class SqliteWorkerDriver implements StudioDriver {
  readonly type = 'sqlite' as const
  readonly canCancelQuery = true
  readonly label: string

  private worker: Worker | null = null
  private pending = new Map<number, PendingRequest>()
  private seq = 0
  private opened: Promise<void> | null = null
  private closed = false
  private dirty = false
  private mutationRevision = 0
  private opfsId: string | undefined
  private handle: FileSystemFileHandle | undefined

  constructor(private readonly source: Extract<DriverSource, { kind: 'local' }>) {
    this.label = source.label
    this.opfsId = source.opfsId
    this.handle = source.handle
    if (source.file && source.file.size > MAX_LOCAL_SQLITE_FILE_BYTES) {
      throw new Error('The SQLite file is larger than the 100 MB limit.')
    }
  }

  private setDirty(dirty: boolean): void {
    if (this.dirty === dirty) return
    this.dirty = dirty
    this.source.onDirtyChange?.(dirty)
  }

  private markWorkerLost(): void {
    if (!this.dirty) return
    this.setDirty(false)
    this.source.onWarning?.(t('development.database.local.unsaved_discarded'))
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker
    const worker = new Worker(new URL('./sqlite-worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (event: MessageEvent<WorkerReply>) => {
      const reply = event.data
      const pending = this.pending.get(reply.id)
      if (!pending) return
      this.pending.delete(reply.id)
      if (reply.ok) pending.resolve(reply.result)
      else pending.reject(new Error(reply.error ?? 'The local database request failed.'))
    }
    worker.onerror = (event) => {
      const error = new Error(event.message || 'The local database worker failed.')
      if (this.worker === worker) {
        this.worker = null
        this.opened = null
        this.markWorkerLost()
      }
      for (const pending of this.pending.values()) pending.reject(error)
      this.pending.clear()
    }
    this.worker = worker
    return worker
  }

  private cancelWorker(error: Error): void {
    const worker = this.worker
    this.worker = null
    this.opened = null
    if (worker) {
      // sql.js runs synchronously inside the Worker, so the message cannot preempt the active call;
      // terminating the Worker is the interruption boundary for both queries and transactions.
      try {
        worker.postMessage({ id: 0, type: 'cancel' })
      } catch (cause) {
        console.warn('[inkstone] local SQLite worker could not be told to cancel', cause)
      }
      worker.terminate()
    }
    this.markWorkerLost()
    for (const pending of this.pending.values()) pending.reject(error)
    this.pending.clear()
  }

  private request<T>(message: Record<string, unknown>, transfer: Transferable[] = [], signal?: AbortSignal): Promise<T> {
    if (this.closed) return Promise.reject(new Error('The local database is closed.'))
    if (signal?.aborted) return Promise.reject(abortError(signal))
    const id = ++this.seq
    return new Promise<T>((resolve, reject) => {
      const cleanup = () => signal?.removeEventListener('abort', onAbort)
      const pending: PendingRequest = {
        resolve: (value) => {
          cleanup()
          resolve(value as T)
        },
        reject: (error) => {
          cleanup()
          reject(error)
        },
      }
      const onAbort = () => {
        if (!this.pending.delete(id)) return
        const error = abortError(signal)
        this.cancelWorker(error)
        pending.reject(error)
      }
      this.pending.set(id, pending)
      signal?.addEventListener('abort', onAbort, { once: true })
      try {
        this.ensureWorker().postMessage({ ...message, id }, transfer)
      } catch (error) {
        this.pending.delete(id)
        cleanup()
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  private ensureOpen(signal?: AbortSignal): Promise<void> {
    if (this.closed) return Promise.reject(new Error('The local database is closed.'))
    if (signal?.aborted) return Promise.reject(abortError(signal))
    if (!this.opened) {
      const opening = (async () => {
        let bytes: Uint8Array | null = null
        if (this.opfsId || this.handle || this.source.file) {
          const { readLocalSqliteSourceBytes } = await import('./sqlite-memory')
          bytes = await readLocalSqliteSourceBytes({
            name: this.label,
            ...(this.opfsId ? { opfsId: this.opfsId } : {}),
            ...(this.handle ? { handle: this.handle } : {}),
            ...(this.source.file ? { file: this.source.file } : {}),
          })
        }
        if (signal?.aborted) throw abortError(signal)
        if (bytes) {
          const buffer = transferableBuffer(bytes)
          await this.request({ type: 'open', mode: 'restore', bytes: buffer }, [buffer], signal)
        } else {
          await this.request({ type: 'open', mode: 'empty' }, [], signal)
        }
      })()
      this.opened = opening
      void opening.catch((error) => {
        if (this.opened === opening) this.opened = null
        if (!isAbortError(error)) console.warn('[inkstone] local SQLite worker could not open', error)
      })
    }
    return this.opened
  }

  async query(sql: string, params: unknown[] = [], options?: StudioQueryOptions): Promise<QueryResult> {
    await this.ensureOpen(options?.signal)
    const result = await this.request<QueryResult>({ type: 'query', sql, params }, [], options?.signal)
    if (isWriteSql(sql)) {
      this.mutationRevision += 1
      this.setDirty(true)
    }
    return result
  }

  async batch(statements: string[], options?: StudioQueryOptions): Promise<void> {
    await this.transaction(statements.map((sql) => ({ sql })), options)
  }

  async transaction(statements: StudioStatement[], options?: StudioQueryOptions): Promise<void> {
    await this.ensureOpen(options?.signal)
    await this.request({ type: 'batch', statements, foreignKeysOff: options?.foreignKeysOff === true }, [], options?.signal)
    if (statements.some((statement) => isWriteSql(statement.sql))) {
      this.mutationRevision += 1
      this.setDirty(true)
    }
  }

  async exportFile(): Promise<Uint8Array> {
    await this.ensureOpen()
    const bytes = await this.request<Uint8Array>({ type: 'export' })
    return bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes as ArrayBuffer)
  }

  async save(options: LocalSqliteSaveOptions = {}): Promise<LocalSqliteSaveResult> {
    const revision = this.mutationRevision
    // Byte export runs inside the Worker; only the async OPFS/handle writes happen here.
    const { persistLocalSqliteBytes } = await import('./sqlite-memory')
    const persisted = await persistLocalSqliteBytes({
      bytes: await this.exportFile(),
      name: options.handle?.name ?? this.label,
      ...(this.opfsId ? { opfsId: this.opfsId } : {}),
      ...(this.handle ? { handle: this.handle } : {}),
      ...(options.handle ? { nextHandle: options.handle } : {}),
      ...(options.saveAs ? { saveAs: true } : {}),
      ...(this.source.onWarning ? { onWarning: this.source.onWarning } : {}),
    })
    this.opfsId = persisted.opfsId
    this.handle = persisted.handle
    if (revision === this.mutationRevision) this.setDirty(false)
    return { ...persisted.result, dirty: this.dirty }
  }

  rebindStorage(storage: { opfsId?: string; handle?: FileSystemFileHandle }): void {
    this.opfsId = storage.opfsId
    this.handle = storage.handle
  }

  isDirty(): boolean {
    return this.dirty
  }

  markSaved(): void {
    this.setDirty(false)
  }

  close(): void {
    this.closed = true
    const worker = this.worker
    this.worker = null
    if (worker) {
      try {
        worker.postMessage({ id: 0, type: 'close' })
      } catch (error) {
        console.warn('[inkstone] local SQLite worker could not be told to close', error)
      }
      worker.terminate()
    }
    const error = new Error('The local database is closed.')
    for (const pending of this.pending.values()) pending.reject(error)
    this.pending.clear()
  }
}

class LazyMemorySqliteDriver implements StudioDriver {
  readonly type = 'sqlite' as const
  readonly canCancelQuery = false
  private impl: Promise<import('./sqlite-memory').MemorySqliteDriver> | null = null
  private dirty = false
  private closed = false

  constructor(
    private readonly file: File | undefined,
    readonly label: string,
    private readonly source: Extract<DriverSource, { kind: 'local' }>,
  ) {
    if (file && file.size > MAX_LOCAL_SQLITE_FILE_BYTES) {
      throw new Error('The SQLite file is larger than the 100 MB limit.')
    }
  }

  private setDirty(dirty: boolean): void {
    if (this.dirty === dirty) return
    this.dirty = dirty
    this.source.onDirtyChange?.(dirty)
  }

  private load(): Promise<import('./sqlite-memory').MemorySqliteDriver> {
    if (this.closed) return Promise.reject(new Error('The local database is closed.'))
    this.impl ??= import('./sqlite-memory').then((module) => new module.MemorySqliteDriver(this.file, this.label, {
      opfsId: this.source.opfsId,
      handle: this.source.handle,
      onDirtyChange: (dirty) => this.setDirty(dirty),
      onWarning: this.source.onWarning,
    }))
    return this.impl
  }

  async query(sql: string, params: unknown[] = [], options?: StudioQueryOptions): Promise<QueryResult> {
    if (options?.signal?.aborted) throw mainThreadAbortError()
    const impl = await this.load()
    if (options?.signal?.aborted) throw mainThreadAbortError()
    const result = await impl.query(sql, params, options)
    if (isWriteSql(sql)) this.setDirty(true)
    return result
  }

  async batch(statements: string[], options?: StudioQueryOptions): Promise<void> {
    return this.transaction(statements.map((sql) => ({ sql })), options)
  }

  async transaction(statements: StudioStatement[], options?: StudioQueryOptions): Promise<void> {
    if (options?.signal?.aborted) throw mainThreadAbortError()
    const impl = await this.load()
    if (options?.signal?.aborted) throw mainThreadAbortError()
    await impl.transaction(statements, options)
    if (statements.some((statement) => isWriteSql(statement.sql))) this.setDirty(true)
  }

  async exportFile(): Promise<Uint8Array> {
    return (await this.load()).exportFile()
  }

  async save(options?: LocalSqliteSaveOptions): Promise<LocalSqliteSaveResult> {
    const result = await (await this.load()).save(options)
    this.setDirty(result.dirty ?? false)
    return result
  }

  rebindStorage(storage: { opfsId?: string; handle?: FileSystemFileHandle }): void {
    void this.load().then((driver) => driver.rebindStorage?.(storage)).catch((error) => {
      console.warn('[inkstone] local SQLite storage could not be rebound', error)
    })
  }

  isDirty(): boolean {
    return this.dirty
  }

  markSaved(): void {
    this.setDirty(false)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    void this.impl?.then((driver) => driver.close()).catch((error) => {
      console.warn('[inkstone] local SQLite fallback could not be closed', error)
    })
  }
}
