/** IndexedDB storage key map, shell cache state, outbox normalization and user namespacing. */
import { clear as clearStore, createStore, get, getMany, set, setMany, update as idbUpdate } from 'idb-keyval'
import * as idbKeyval from 'idb-keyval'
import type { UseStore } from 'idb-keyval'
import type { Folder, NoteSummary, NoteTemplate, NoteTemplateCategory, Tag } from '@shared/types'
import type { ProjectBoardBundle } from '@shared/project/model'
import type { QuickAddChoice, QuickAddSettings } from '@shared/quickadd'
import { CLIENT_DATABASE_NAME } from './runtime'
export const optionalIdbExport = (name: string): unknown => Object.prototype.hasOwnProperty.call(idbKeyval, name)
  ? Reflect.get(idbKeyval, name)
  : undefined

export const delMany = optionalIdbExport('delMany') as ((keys: IDBValidKey[], store?: UseStore) => Promise<void>) | undefined

export const entries = optionalIdbExport('entries') as (<KeyType extends IDBValidKey, ValueType = unknown>(store?: UseStore) => Promise<[KeyType, ValueType][]>) | undefined

export const store = createStore(CLIENT_DATABASE_NAME, 'kv')

export const KEY = {
  notes: 'notes',
  shellNoteIndex: 'shell-note-index-v2',
  shellNote: (id: string) => `shell-note-v2:${id}`,
  folders: 'folders',
  tags: 'tags',
  cursor: 'cursor',
  todosCursor: 'todosCursor',
  content: (id: string) => `note:${id}`,
  omnisearchBody: (id: string) => `omnisearchBody:${id}`,
  omnisearchCache: 'omnisearchCache',
  omnisearchHistory: 'omnisearchHistory',
  outbox: 'outbox',
  outboxReplayLease: 'outboxReplayLease',
  projectBoard: (id: string) => `projectBoard:${id}`,
  templateLibrary: 'templateLibrary',
  quickadd: 'quickadd',
  rssArticles: (id: string) => `rssArticles:${id}`,
  rssCache: 'rssCache',
  rssAi: 'rssAi',
  rssResults: 'rssResults',
  offlineAttachmentIndex: 'offlineAttachmentIndex',
  offlineAttachment: (id: string) => `offlineAttachment:${id}`,
  userId: 'userId',
  session: 'session',
} as const

export interface ShellData {
  notes: NoteSummary[]
  folders: Folder[]
  tags: Tag[]
  cursor: number
}

/** The store slices a shell snapshot is built from; identities decide whether to re-write. */
export interface ShellSources {
  notes: Record<string, NoteSummary>
  folders: Folder[]
  tags: Tag[]
  cursor: number
}

export const dbState = {
  shellSaveTimer: 0,
  pendingShell: null as (() => ShellSources) | null,
  pendingShellUserId: null as string | null,
  lastSavedShell: null as ShellSources | null,
  shellWriteChain: Promise.resolve(true) as Promise<boolean>,
  shellNoteCache: new Map<string, NoteSummary>(),
  shellNoteIds: [] as string[],
  shellNotesKeyed: false,
  activeUserId: null as string | null,
  localWritesDisabled: false,
  forceUserNamespaces: false,
}

export const supportsUserNamespaces = typeof entries === 'function' && typeof delMany === 'function'

/** The kind of record a queued write names; replay dispatches on it. */
export type OutboxEntity = 'note' | 'todo' | 'project'

export interface OutboxItem {
  id: string
  clientId: string
  writeId: string
  dependsOnWriteId?: string
  entity: OutboxEntity
  /** The note or task the write names; `noteId` in queues written before the queue was shared. */
  entityId: string
  payload: Record<string, unknown>
  attempts: number
  createdAt: number
  lastError?: string
  failed?: boolean
  conflict?: boolean
  nextAttemptAt?: number
}

export interface CachedProjectBoard {
  bundle: ProjectBoardBundle
  loadedCursors: string[]
  savedAt: number
}

export const OUTBOX_MAX_ATTEMPTS = 5

export function outboxRetryDelay(attempts: number): number {
  return Math.min(30_000, 1_000 * 2 ** Math.max(0, attempts - 1))
}

export interface CachedNoteContent {
  content: string
  rev: number
  updatedAt: number
  writeId?: string
  pendingTitle?: string
  contentDirty?: boolean
}

/** The whole client-side template library, persisted as one per-account record. */
export interface TemplateLibraryData {
  categories: NoteTemplateCategory[]
  templates: NoteTemplate[]
  seedVersion: number
  /** `savedAt` of the copy the account server holds, or 0 when never synced. */
  syncedAt: number
  /** Local changes that have not reached the account server yet. */
  pendingPush: boolean
}

/** The account's QuickAdd choices and options, persisted as one per-account record. */
export interface QuickAddData {
  settings: QuickAddSettings
  choices: QuickAddChoice[]
  /** `savedAt` of the copy the account server holds, or 0 when never synced. */
  syncedAt: number
  /** Local changes that have not reached the account server yet. */
  pendingPush: boolean
}

/**
 * One queue row, with the pre-`entity` shape folded into the shared one.
 *
 * Queues written before tasks were queued carry `noteId` and no `entity`. They are note writes — the
 * only kind that existed — and are migrated in memory on every read: an unreadable row is dropped, as
 * before, but an old row is never dropped just for being old.
 */
export function normalizeOutboxItem(value: unknown): OutboxItem | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const candidate = value as Partial<OutboxItem> & { noteId?: unknown }
  if (candidate.entity !== undefined && candidate.entity !== 'note'
      && candidate.entity !== 'todo' && candidate.entity !== 'project') return null
  const entity: OutboxEntity = candidate.entity === 'todo' || candidate.entity === 'project'
    ? candidate.entity : 'note'
  const entityId = typeof candidate.entityId === 'string'
    ? candidate.entityId
    : typeof candidate.noteId === 'string'
      ? candidate.noteId
      : null
  if (
    typeof candidate.id !== 'string' ||
    typeof candidate.clientId !== 'string' ||
    typeof candidate.writeId !== 'string' ||
    entityId === null ||
    !candidate.payload ||
    typeof candidate.payload !== 'object' ||
    Array.isArray(candidate.payload) ||
    typeof candidate.attempts !== 'number' ||
    !Number.isInteger(candidate.attempts) ||
    typeof candidate.createdAt !== 'number' ||
    !Number.isFinite(candidate.createdAt)
  ) return null
  return {
    id: candidate.id,
    clientId: candidate.clientId,
    writeId: candidate.writeId,
    ...(typeof candidate.dependsOnWriteId === 'string' ? { dependsOnWriteId: candidate.dependsOnWriteId } : {}),
    entity,
    entityId,
    payload: candidate.payload as Record<string, unknown>,
    attempts: candidate.attempts,
    createdAt: candidate.createdAt,
    ...(typeof candidate.lastError === 'string' ? { lastError: candidate.lastError } : {}),
    ...(candidate.failed === true ? { failed: true } : {}),
    ...(candidate.conflict === true ? { conflict: true } : {}),
    ...(typeof candidate.nextAttemptAt === 'number' && Number.isFinite(candidate.nextAttemptAt)
      ? { nextAttemptAt: candidate.nextAttemptAt }
      : {}),
  }
}

export function normalizeOutbox(value: unknown): OutboxItem[] {
  if (!Array.isArray(value)) return []
  const items: OutboxItem[] = []
  for (const valueItem of value) {
    const item = normalizeOutboxItem(valueItem)
    if (item) items.push(item)
  }
  return items
}

export async function safeGet<T>(key: string): Promise<T | undefined> {
  try {
    return await get<T>(key, store)
  } catch {
    return undefined
  }
}

export async function safeSet(key: string, value: unknown): Promise<void> {
  if (dbState.localWritesDisabled) return
  try {
    await set(key, value, store)
  } catch {
    // A cache write is best-effort: the caller's in-memory state already holds the value, so a
    // browser that refuses IndexedDB (private mode, a full disk) must not fail the edit behind it.
  }
}

export function update<T = any>(key: IDBValidKey, updater: (oldValue: T | undefined) => T, customStore?: UseStore): Promise<void> {
  if (dbState.localWritesDisabled) return Promise.reject(new Error('local writes are disabled'))
  return idbUpdate(key, updater, customStore)
}

export function userScopedKey(key: string, userId = dbState.activeUserId): string {
  return userId && (supportsUserNamespaces || dbState.forceUserNamespaces) ? `user:${userId}:${key}` : key
}

export function resetShellNoteCache(): void {
  dbState.shellNoteCache = new Map()
  dbState.shellNoteIds = []
  dbState.shellNotesKeyed = false
}

export function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index])
}

export function isLegacyDataKey(key: unknown): key is string {
  return key === KEY.notes || key === KEY.folders || key === KEY.tags || key === KEY.cursor ||
    key === KEY.outbox || key === KEY.outboxReplayLease || key === KEY.templateLibrary ||
    (typeof key === 'string' && key.startsWith('note:'))
}

export async function migrateLegacyData(userId: string): Promise<void> {
  if (!supportsUserNamespaces) return
  const legacy = (await (entries as NonNullable<typeof entries>)<string, unknown>(store)).filter(([key]) => isLegacyDataKey(key))
  if (!legacy.length) return
  const scopedKeys = await getMany(legacy.map(([key]) => userScopedKey(key, userId)), store)
  const writes: [string, unknown][] = []
  for (let index = 0; index < legacy.length; index++) {
    if (scopedKeys[index] === undefined) {
      writes.push([userScopedKey(legacy[index]![0], userId), legacy[index]![1]])
    }
  }
  if (writes.length) await setMany(writes, store)
  await (delMany as NonNullable<typeof delMany>)(legacy.map(([key]) => key), store)
}

export async function bindLocalUser(userId: string): Promise<void> {
  if (dbState.activeUserId !== userId) {
    resetShellNoteCache()
    dbState.lastSavedShell = null
  }
  if (dbState.activeUserId === userId) {
    if (dbState.forceUserNamespaces && !supportsUserNamespaces) {
      await clearLocalData()
      dbState.forceUserNamespaces = false
      await set(KEY.userId, userId, store)
    }
    dbState.localWritesDisabled = false
    return
  }
  if (!supportsUserNamespaces) {
    const storedUserId = await safeGet<string>(KEY.userId)
    if (storedUserId !== userId) {
      try {
        await clearLocalData()
        dbState.forceUserNamespaces = false
      } catch (error) {
        dbState.activeUserId = userId
        dbState.forceUserNamespaces = true
        throw error
      }
    }
    dbState.activeUserId = userId
    await set(KEY.userId, userId, store)
    dbState.localWritesDisabled = false
    return
  }
  dbState.activeUserId = userId
  const legacyUserId = await safeGet<string>(KEY.userId)
  if (legacyUserId === userId) await migrateLegacyData(userId)
  await set(KEY.userId, userId, store)
  dbState.localWritesDisabled = false
}


export async function clearLocalData(): Promise<void> {
  dbState.localWritesDisabled = true
  window.clearTimeout(dbState.shellSaveTimer)
  dbState.shellSaveTimer = 0
  dbState.pendingShell = null
  dbState.pendingShellUserId = null
  dbState.lastSavedShell = null
  dbState.shellWriteChain = Promise.resolve(true)
  resetShellNoteCache()
  await clearStore(store)
  try {
    const { clearLocalSnapshots } = await import('./local-snapshots')
    await clearLocalSnapshots()
  } catch (error) {
    // Clearing account data must not stop at the snapshot database; the caller still removes the main cache.
    console.warn('[inkstone] local snapshot cleanup failed during clear:', error)
  }
}
