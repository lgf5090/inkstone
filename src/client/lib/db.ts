import { clear as clearStore, createStore, del, get, getMany, set, setMany, update as idbUpdate } from 'idb-keyval'
import * as idbKeyval from 'idb-keyval'
import type { UseStore } from 'idb-keyval'
import type { Folder, Note, NoteSummary, NoteTemplate, NoteTemplateCategory, PublicUser, SessionInfo, SiteInfo, Tag } from '@shared/types'
import type { ProjectBoardBundle } from '@shared/project/model'
import { parseQuickAddRecord } from '@shared/quickadd'
import { parseFeedCache, type RssFeedCache } from '@shared/rss/model'
import type { QuickAddChoice, QuickAddSettings } from '@shared/quickadd'
import { CLIENT_DATABASE_NAME } from './runtime'

const optionalIdbExport = (name: string): unknown => Object.prototype.hasOwnProperty.call(idbKeyval, name)
  ? Reflect.get(idbKeyval, name)
  : undefined
const delMany = optionalIdbExport('delMany') as ((keys: IDBValidKey[], store?: UseStore) => Promise<void>) | undefined
const entries = optionalIdbExport('entries') as (<KeyType extends IDBValidKey, ValueType = unknown>(store?: UseStore) => Promise<[KeyType, ValueType][]>) | undefined

const store = createStore(CLIENT_DATABASE_NAME, 'kv')

const KEY = {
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
  userId: 'userId',
  session: 'session',
} as const

interface ShellData {
  notes: NoteSummary[]
  folders: Folder[]
  tags: Tag[]
  cursor: number
}

/** The store slices a shell snapshot is built from; identities decide whether to re-write. */
interface ShellSources {
  notes: Record<string, NoteSummary>
  folders: Folder[]
  tags: Tag[]
  cursor: number
}

let shellSaveTimer = 0
let pendingShell: (() => ShellSources) | null = null
let pendingShellUserId: string | null = null
let lastSavedShell: ShellSources | null = null
let shellWriteChain: Promise<boolean> = Promise.resolve(true)
let shellNoteCache = new Map<string, NoteSummary>()
let shellNoteIds: string[] = []
let shellNotesKeyed = false
let activeUserId: string | null = null
let localWritesDisabled = false
const supportsUserNamespaces = typeof entries === 'function' && typeof delMany === 'function'
let forceUserNamespaces = false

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

function normalizeOutbox(value: unknown): OutboxItem[] {
  if (!Array.isArray(value)) return []
  const items: OutboxItem[] = []
  for (const valueItem of value) {
    const item = normalizeOutboxItem(valueItem)
    if (item) items.push(item)
  }
  return items
}

async function safeGet<T>(key: string): Promise<T | undefined> {
  try {
    return await get<T>(key, store)
  } catch {
    return undefined
  }
}

async function safeSet(key: string, value: unknown): Promise<void> {
  if (localWritesDisabled) return
  try {
    await set(key, value, store)
  } catch {
    // A cache write is best-effort: the caller's in-memory state already holds the value, so a
    // browser that refuses IndexedDB (private mode, a full disk) must not fail the edit behind it.
  }
}

function update<T = any>(key: IDBValidKey, updater: (oldValue: T | undefined) => T, customStore?: UseStore): Promise<void> {
  if (localWritesDisabled) return Promise.reject(new Error('local writes are disabled'))
  return idbUpdate(key, updater, customStore)
}

function userScopedKey(key: string, userId = activeUserId): string {
  return userId && (supportsUserNamespaces || forceUserNamespaces) ? `user:${userId}:${key}` : key
}

function resetShellNoteCache(): void {
  shellNoteCache = new Map()
  shellNoteIds = []
  shellNotesKeyed = false
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index])
}

function isLegacyDataKey(key: unknown): key is string {
  return key === KEY.notes || key === KEY.folders || key === KEY.tags || key === KEY.cursor ||
    key === KEY.outbox || key === KEY.outboxReplayLease || key === KEY.templateLibrary ||
    (typeof key === 'string' && key.startsWith('note:'))
}

async function migrateLegacyData(userId: string): Promise<void> {
  if (!supportsUserNamespaces) return
  const legacy = (await entries<string, unknown>(store)).filter(([key]) => isLegacyDataKey(key))
  if (!legacy.length) return
  const scopedKeys = await getMany(legacy.map(([key]) => userScopedKey(key, userId)), store)
  const writes: [string, unknown][] = []
  for (let index = 0; index < legacy.length; index++) {
    if (scopedKeys[index] === undefined) {
      writes.push([userScopedKey(legacy[index]![0], userId), legacy[index]![1]])
    }
  }
  if (writes.length) await setMany(writes, store)
  await delMany(legacy.map(([key]) => key), store)
}

async function bindLocalUser(userId: string): Promise<void> {
  if (activeUserId !== userId) {
    resetShellNoteCache()
    lastSavedShell = null
  }
  if (activeUserId === userId) {
    if (forceUserNamespaces && !supportsUserNamespaces) {
      await clearLocalData()
      forceUserNamespaces = false
      await set(KEY.userId, userId, store)
    }
    localWritesDisabled = false
    return
  }
  if (!supportsUserNamespaces) {
    const storedUserId = await safeGet<string>(KEY.userId)
    if (storedUserId !== userId) {
      try {
        await clearLocalData()
        forceUserNamespaces = false
      } catch (error) {
        activeUserId = userId
        forceUserNamespaces = true
        throw error
      }
    }
    activeUserId = userId
    await set(KEY.userId, userId, store)
    localWritesDisabled = false
    return
  }
  activeUserId = userId
  const legacyUserId = await safeGet<string>(KEY.userId)
  if (legacyUserId === userId) await migrateLegacyData(userId)
  await set(KEY.userId, userId, store)
  localWritesDisabled = false
}

export const localDb = {
  async loadSession(): Promise<SessionInfo | null> {
    const value = await safeGet<unknown>(KEY.session)
    if (!isRecord(value) || !isPublicUser(value.user) || !isSiteInfo(value.site)) return null
    if (value.settings !== null && !isRecord(value.settings)) return null
    if (await safeGet<string>(KEY.userId) !== value.user.id) return null
    try {
      await bindLocalUser(value.user.id)
    } catch {
      return null
    }
    return value as unknown as SessionInfo
  },

  async saveSession(info: SessionInfo): Promise<void> {
    if (!info.user || localWritesDisabled) return
    // Mirroring a session the caller already holds in memory and the server already has in its cookie.
    // This copy only lets the next start skip a round trip, so a refused write (quota, a database that
    // closed under us) costs that fast start and nothing else.
    try {
      await bindLocalUser(info.user.id)
      await set(KEY.session, info, store)
    } catch {
    }
  },

  // Dropping the cached session on sign-out. The read side re-checks the stored user id before it trusts
  // this row, so a delete that fails leaves a record nothing will hand to a later boot; the sign-out the
  // reader asked for is already finished by the time this runs.
  clearSession: () => del(KEY.session, store).catch(() => {}),

  async loadShell(): Promise<{
    notes: NoteSummary[]
    folders: Folder[]
    tags: Tag[]
    cursor: number
  } | null> {
    const facetKeys = [KEY.folders, KEY.tags, KEY.cursor].map((key) => userScopedKey(key))
    const keyed = await getMany([userScopedKey(KEY.shellNoteIndex), ...facetKeys], store).catch(() => null)
    if (keyed) {
      const [index, folders, tags, cursor] = keyed as [unknown, unknown, unknown, unknown]
      if (
        Array.isArray(index) && index.every((id) => typeof id === 'string' && id.length > 0) &&
        new Set(index).size === index.length &&
        Array.isArray(folders) && folders.every(isFolder) &&
        Array.isArray(tags) && tags.every(isTag) &&
        typeof cursor === 'number' && Number.isSafeInteger(cursor) && cursor >= 0
      ) {
        const values = await getMany(index.map((id) => userScopedKey(KEY.shellNote(id))), store).catch(() => null)
        if (values && values.every(isNoteSummary)) {
          const notes = values as NoteSummary[]
          shellNoteCache = new Map(notes.map((note) => [note.id, note]))
          shellNoteIds = [...index]
          shellNotesKeyed = true
          return { notes, folders, tags, cursor }
        }
      }
    }

    // A missing or unreadable keyed manifest falls back to the legacy whole-array shell.
    const shellKeys = [KEY.notes, ...facetKeys].map((key) => userScopedKey(key))
    try {
      const values = await getMany(shellKeys, store)
      const [notes, folders, tags, cursor] = values as [
        NoteSummary[] | undefined,
        Folder[] | undefined,
        Tag[] | undefined,
        number | undefined,
      ]
      if (
        !Array.isArray(notes) || !notes.every(isNoteSummary) ||
        !Array.isArray(folders) || !folders.every(isFolder) ||
        !Array.isArray(tags) || !tags.every(isTag) ||
        typeof cursor !== 'number' || !Number.isSafeInteger(cursor) || cursor < 0
      ) {
        return null
      }
      shellNoteCache = new Map(notes.map((note) => [note.id, note]))
      shellNoteIds = notes.map((note) => note.id)
      shellNotesKeyed = false
      return {
        notes,
        folders,
        tags,
        cursor,
      }
    } catch {
      return null
    }
  },

  async saveShell(data: ShellData, userId = activeUserId): Promise<boolean> {
    if (localWritesDisabled || !userId) return false
    try {
      const ids = data.notes.map((note) => note.id)
      const idsChanged = !shellNotesKeyed || !sameStringArray(shellNoteIds, ids)
      const entries: Array<[string, unknown]> = []
      for (const note of data.notes) {
        if (!shellNotesKeyed || shellNoteCache.get(note.id) !== note) {
          entries.push([userScopedKey(KEY.shellNote(note.id), userId), note])
        }
      }
      if (idsChanged) entries.push([userScopedKey(KEY.shellNoteIndex, userId), ids])
      entries.push(
        [userScopedKey(KEY.folders, userId), data.folders],
        [userScopedKey(KEY.tags, userId), data.tags],
        [userScopedKey(KEY.cursor, userId), data.cursor],
      )
      await setMany(entries, store)
      shellNoteCache = new Map(data.notes.map((note) => [note.id, note]))
      shellNoteIds = ids
      shellNotesKeyed = true
      return true
    } catch (error) {
      console.warn('[inkstone] The local note shell could not be written:', error)
      return false
    }
  },

  /**
   * Takes a getter so a keystroke only stores a closure: materialising 5000 summaries per
   * change used to cost ~1.9 ms even though the debounced write happens once.
   */
  scheduleShellSave(sources: () => ShellSources) {
    pendingShell = sources
    pendingShellUserId = activeUserId
    window.clearTimeout(shellSaveTimer)
    shellSaveTimer = window.setTimeout(() => {
      const build = pendingShell
      const userId = pendingShellUserId
      pendingShell = null
      pendingShellUserId = null
      if (!build || !userId) return
      const current = build()
      const write = shellWriteChain.then(async () => {
        if (lastSavedShell
          && lastSavedShell.notes === current.notes
          && lastSavedShell.folders === current.folders
          && lastSavedShell.tags === current.tags
          && lastSavedShell.cursor === current.cursor) return true
        return localDb.saveShell({
          notes: Object.values(current.notes),
          folders: current.folders,
          tags: current.tags,
          cursor: current.cursor,
        }, userId)
      })
      shellWriteChain = write
      void write.then((saved) => {
        if (saved) lastSavedShell = current
      })
    }, 1200)
  },

  async getContent(id: string): Promise<CachedNoteContent | undefined> {
    const value = await safeGet<unknown>(userScopedKey(KEY.content(id)))
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
    const cached = value as Partial<CachedNoteContent>
    if (
      typeof cached.content !== 'string' ||
      !Number.isSafeInteger(cached.rev) ||
      cached.rev! < 1 ||
      typeof cached.updatedAt !== 'number' ||
      !Number.isFinite(cached.updatedAt) ||
      (cached.writeId !== undefined && typeof cached.writeId !== 'string') ||
      (cached.pendingTitle !== undefined && typeof cached.pendingTitle !== 'string') ||
      (cached.contentDirty !== undefined && typeof cached.contentDirty !== 'boolean')
    ) {
      return undefined
    }
    return cached as CachedNoteContent
  },
  setContent: (id: string, value: CachedNoteContent) =>
    safeSet(userScopedKey(KEY.content(id)), value),
  // The batch form is the one the editor's hot path fires without awaiting: these keys record what a note
  // looked like at last read, and every reader of them falls back to the server when the entry is missing
  // or fails the shape check above. Unsaved work is the outbox's, not this store's, so a refused batch
  // costs a round trip on the next open and cannot lose an edit. `dropContent` is the same reasoning for
  // the key a deleted note no longer names.
  setContentBatch: (entries: Array<[string, CachedNoteContent]>) =>
    entries.length
      ? setMany(entries.map(([id, value]) => [userScopedKey(KEY.content(id)), value] as [string, CachedNoteContent]), store).catch(() => {})
      : Promise.resolve(),
  dropContent: (id: string) => del(userScopedKey(KEY.content(id)), store).catch(() => {}),

  /**
   * The bodies the local search index kept for excerpts. They live under their own key because
   * `note:<id>` is what the editor opens: a body truncated to the indexing cap would otherwise be
   * written back over the real note.
   */
  async getOmnisearchBodies(ids: readonly string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map()
    const keys = ids.map((id) => userScopedKey(KEY.omnisearchBody(id)))
    const values = await getMany<string | undefined>(keys, store).catch(() => [] as (string | undefined)[])
    const out = new Map<string, string>()
    values.forEach((value, index) => {
      const id = ids[index]
      if (typeof value === 'string' && id) out.set(id, value)
    })
    return out
  },
  // Excerpt bodies are the search index's own copy of text the library still holds, so both directions of
  // this cache are rebuildable: a batch the index wrote and this store refused is re-written the next time
  // the note is indexed, and a key the deletion missed stops being named once the index drops the document.
  // The `getMany` read beside them already answers a failure with an empty list for the same reason.
  setOmnisearchBodies: (entries: Array<[string, string]>) =>
    entries.length
      ? setMany(
        entries.map(([id, value]) => [userScopedKey(KEY.omnisearchBody(id)), value] as [string, string]),
        store,
      ).catch(() => {})
      : Promise.resolve(),
  async dropOmnisearchBodies(ids: readonly string[]): Promise<void> {
    const keys = ids.map((id) => userScopedKey(KEY.omnisearchBody(id)))
    if (!keys.length) return
    if (delMany) {
      await delMany(keys, store).catch(() => {})
      return
    }
    await Promise.all(keys.map((key) => del(key, store).catch(() => {})))
  },

  async loadOmnisearchCache(): Promise<unknown> {
    return safeGet<unknown>(userScopedKey(KEY.omnisearchCache))
  },
  saveOmnisearchCache: (value: unknown) => safeSet(userScopedKey(KEY.omnisearchCache), value),
  // Clearing a derived index snapshot on sign-out. Its reader falls back to building from the library, and
  // the key is user-scoped, so nothing downstream can hand this row to another account.
  clearOmnisearchCache: () => del(userScopedKey(KEY.omnisearchCache), store).catch(() => {}),

  async loadOmnisearchHistory(): Promise<unknown> {
    return safeGet<unknown>(userScopedKey(KEY.omnisearchHistory))
  },
  saveOmnisearchHistory: (value: unknown) => safeSet(userScopedKey(KEY.omnisearchHistory), value),

  /**
   * Reads the per-account template library, dropping any stored entry that no
   * longer matches the shape. A corrupt record degrades to an unseeded library
   * rather than throwing the gallery into an error state.
   */
  async loadTemplateLibrary(): Promise<TemplateLibraryData | null> {
    const value = await safeGet<unknown>(userScopedKey(KEY.templateLibrary))
    if (!isRecord(value)) return null
    const categories = Array.isArray(value.categories)
      ? value.categories.filter(isNoteTemplateCategory)
      : []
    const templates = Array.isArray(value.templates)
      ? value.templates.filter(isNoteTemplate)
      : []
    const seedVersion = isFiniteNumber(value.seedVersion) ? value.seedVersion : 0
    const syncedAt = isFiniteNumber(value.syncedAt) ? value.syncedAt : 0
    return { categories, templates, seedVersion, syncedAt, pendingPush: value.pendingPush === true }
  },

  saveTemplateLibrary: (data: TemplateLibraryData) =>
    safeSet(userScopedKey(KEY.templateLibrary), data),

  /**
   * The per-account QuickAdd record. A choice list that no longer parses is dropped whole rather
   * than half-trusted: a silent, unrunnable choice is worse than an empty library the user notices.
   */
  async loadQuickAdd(): Promise<QuickAddData | null> {
    const value = await safeGet<unknown>(userScopedKey(KEY.quickadd))
    if (!isRecord(value)) return null
    const parsed = parseQuickAddRecord(value)
    if (!parsed.data) return null
    const syncedAt = isFiniteNumber(value.syncedAt) ? value.syncedAt : 0
    return {
      settings: parsed.data.settings,
      choices: parsed.data.choices,
      syncedAt,
      pendingPush: value.pendingPush === true,
    }
  },

  saveQuickAdd: (data: QuickAddData) =>
    safeSet(userScopedKey(KEY.quickadd), {
      settings: data.settings,
      choices: data.choices,
      syncedAt: data.syncedAt,
      pendingPush: data.pendingPush,
    }),

  /**
   * The articles one device fetched for one feed.
   *
   * They are rebuildable from the network, so they stay out of the account library and travel
   * through no wire but the feed itself; a record that no longer parses is dropped whole rather
   * than half-trusted, which is the same rule the QuickAdd store follows.
   */
  async loadRssArticles(feedId: string): Promise<RssFeedCache | null> {
    return parseFeedCache(await safeGet<unknown>(userScopedKey(KEY.rssArticles(feedId))))
  },
  saveRssArticles: (cache: RssFeedCache) =>
    safeSet(userScopedKey(KEY.rssArticles(cache.feedId)), cache),
  // The feed's own row is removed from state by the caller, and these articles are the part the docs above
  // this method already call rebuildable from the network. Bytes left under a feed id the list no longer
  // names are trimmed by the cache-size pass; nothing reads them back.
  dropRssArticles: (feedId: string) => del(userScopedKey(KEY.rssArticles(feedId)), store).catch(() => {}),

  /** Which feeds the device holds and how large each is, so the cache can be trimmed without
   * reading every value back to find out.
   */
  async loadRssCacheIndex(): Promise<unknown> {
    return safeGet<unknown>(userScopedKey(KEY.rssCache))
  },
  /** The RSS cache record is also the outbox for unsaved marks, so failure must reach the caller. */
  persistRssCacheIndex: (value: unknown) => localWritesDisabled
    ? Promise.reject(new Error('local writes are disabled'))
    : Promise.resolve().then(() => set(userScopedKey(KEY.rssCache), value, store)),

  /** The AI endpoint a reader configured here. The key is stored on this device and never sent
   * anywhere except the relay it is about to be used against.
   */
  async loadRssAi(): Promise<unknown> {
    return safeGet<unknown>(userScopedKey(KEY.rssAi))
  },
  saveRssAi: (value: unknown) => safeSet(userScopedKey(KEY.rssAi), value),

  /**
   * What a model already answered about an article, on this device.
   *
   * A summary is a paid, streamed answer the reader should not have to ask for twice, and it is not
   * the kind of thing to put in the account row: it belongs to whoever configured a key. One blob,
   * trimmed by the store when it grows.
   */
  async loadRssResults(): Promise<unknown> {
    return safeGet<unknown>(userScopedKey(KEY.rssResults))
  },
  saveRssResults: (value: unknown) => safeSet(userScopedKey(KEY.rssResults), value),

  async getProjectBoardCache(boardId: string): Promise<CachedProjectBoard | undefined> {
    const value = await safeGet<unknown>(userScopedKey(KEY.projectBoard(boardId)))
    if (!isRecord(value) || !isRecord(value.bundle)) return undefined
    const bundle = value.bundle
    if (!isRecord(bundle.board) || bundle.board.id !== boardId || typeof bundle.cursor !== 'number'
      || !Array.isArray(bundle.cards) || !Array.isArray(bundle.properties) || !Array.isArray(bundle.views)
      || !Array.isArray(bundle.contents) || !Array.isArray(bundle.comments) || !Array.isArray(bundle.members)) return undefined
    return {
      bundle: bundle as unknown as ProjectBoardBundle,
      loadedCursors: Array.isArray(value.loadedCursors) ? value.loadedCursors.filter((cursor): cursor is string => typeof cursor === 'string') : [],
      savedAt: typeof value.savedAt === 'number' ? value.savedAt : 0,
    }
  },
  async setProjectBoardCache(boardId: string, value: CachedProjectBoard): Promise<void> {
    try {
      await update<CachedProjectBoard>(userScopedKey(KEY.projectBoard(boardId)), (current) => {
        if (isRecord(current) && isRecord(current.bundle) && typeof current.bundle.cursor === 'number'
          && current.bundle.cursor >= value.bundle.cursor) return current
        return value
      }, store)
    } catch (error) {
      console.warn('[inkstone] project board cache write failed:', error)
    }
  },

  getOutbox: async (): Promise<OutboxItem[]> => normalizeOutbox(await safeGet<unknown>(userScopedKey(KEY.outbox))),

  enqueueOutbox(item: OutboxItem): Promise<void> {
    return update<OutboxItem[]>(
      userScopedKey(KEY.outbox),
      (current) => {
        const items = normalizeOutbox(current)
        const previous = items.find((entry) => entry.id === item.id)
        return [
          ...items.filter((entry) => entry.id !== item.id),
          { ...item, createdAt: previous?.createdAt ?? item.createdAt },
        ]
      },
      store,
    )
  },

  /**
   * One transaction for a whole flush. enqueueOutbox() reads and rewrites the entire queue,
   * so calling it per queued write costs K reads plus K clones of an array that grows with K.
   */
  enqueueOutboxBatch(items: OutboxItem[]): Promise<void> {
    if (!items.length) return Promise.resolve()
    return update<OutboxItem[]>(
      userScopedKey(KEY.outbox),
      (current) => {
        // Map insertion order is the queue order: deleting and re-setting a key moves it to the tail,
        // exactly like the old remove-and-append loop, without re-scanning or cloning the queue per row.
        const merged = new Map<string, OutboxItem>()
        for (const item of normalizeOutbox(current)) merged.set(item.id, item)
        for (const item of items) {
          const previous = merged.get(item.id)
          merged.delete(item.id)
          merged.set(item.id, { ...item, createdAt: previous?.createdAt ?? item.createdAt })
        }
        return [...merged.values()]
      },
      store,
    )
  },

  completeOutboxItem(id: string, writeId: string): Promise<void> {
    return this.completeOutboxBatch([{ id, writeId }])
  },

  /** Clear one replay wave atomically; a newer write reusing an id must survive stale completion. */
  completeOutboxBatch(items: readonly Pick<OutboxItem, 'id' | 'writeId'>[]): Promise<void> {
    if (!items.length) return Promise.resolve()
    const completed = new Set(items.map((item) => JSON.stringify([item.id, item.writeId])))
    return update<OutboxItem[]>(
      userScopedKey(KEY.outbox),
      (current) => normalizeOutbox(current)
        .filter((item) => !completed.has(JSON.stringify([item.id, item.writeId]))),
      store,
    )
  },

  updateOutboxRevision(
    id: string,
    writeId: string,
    rev: number,
    preserveVersion = false,
  ): Promise<void> {
    return update<OutboxItem[]>(
      userScopedKey(KEY.outbox),
      (current) => normalizeOutbox(current)
        .map((item) => item.id === id && item.writeId === writeId
          ? {
              ...item,
              dependsOnWriteId: undefined,
              payload: {
                ...item.payload,
                rev,
                ...(preserveVersion ? { preserveVersion: true } : {}),
              },
            }
          : item),
      store,
    )
  },

  setOutboxRecoveryId(id: string, writeId: string, recoveryId: string): Promise<void> {
    return update<OutboxItem[]>(
      userScopedKey(KEY.outbox),
      (current) => normalizeOutbox(current)
        .map((item) => item.id === id && item.writeId === writeId
          ? { ...item, payload: { ...item.payload, recoveryId } }
          : item),
      store,
    )
  },

  advanceOutboxDependents(
    entityId: string,
    sourceWriteId: string,
    expectedRev: number,
    nextRev: number,
  ): Promise<void> {
    return update<OutboxItem[]>(
      userScopedKey(KEY.outbox),
      (current) => normalizeOutbox(current)
        .map((item) => item.entity === 'note' &&
            item.entityId === entityId &&
            item.dependsOnWriteId === sourceWriteId &&
            item.payload.rev === expectedRev
          ? { ...item, dependsOnWriteId: undefined, payload: { ...item.payload, rev: nextRev } }
          : item),
      store,
    )
  },

  /**
   * Re-names the queued writes of one entity after a create landed.
   *
   * A task created offline is addressed by a local id until the server mints the real one. Every
   * later queued write for that task names the local id, so they all move together: leaving one
   * behind would replay an edit against a row that never existed.
   */
  retargetOutboxEntity(entity: OutboxEntity, fromId: string, toId: string): Promise<void> {
    return update<OutboxItem[]>(
      userScopedKey(KEY.outbox),
      (current) => normalizeOutbox(current)
        .map((item) => item.entity === entity && item.entityId === fromId
          ? { ...item, entityId: toId }
          : item),
      store,
    )
  },

  /**
   * Move every queued write of one task that still names an older revision up to `nextRev`.
   *
   * The task queue is strictly ordered, so a later edit was typed on top of the row an earlier write
   * produced. Without this, replaying three offline edits would make the second and third conflict
   * with the first one's own result — a conflict this device caused and can settle itself.
   */
  advanceOutboxEntityRevisions(entity: OutboxEntity, entityId: string, nextRev: number): Promise<void> {
    return update<OutboxItem[]>(
      userScopedKey(KEY.outbox),
      (current) => normalizeOutbox(current)
        .map((item) => item.entity === entity && item.entityId === entityId &&
            typeof item.payload.rev === 'number' && item.payload.rev < nextRev
          ? { ...item, dependsOnWriteId: undefined, payload: { ...item.payload, rev: nextRev } }
          : item),
      store,
    )
  },

  /**
   * Turn the queued first write of a note that was created offline into a patch.
   *
   * Once the server has the note, any later content queued under the same note must be applied
   * against the revision the create produced; leaving `create` on it would make the next replay
   * ask the idempotent create endpoint for the note it already has, which answers with the row
   * it created and discards the newer text.
   */
  settleOfflineCreate(entityId: string, rev: number): Promise<void> {
    return update<OutboxItem[]>(
      userScopedKey(KEY.outbox),
      (current) => normalizeOutbox(current).map((item) => {
        if (item.entity !== 'note' || item.entityId !== entityId || item.payload.create !== true)
          return item
        const { create: _create, ...payload } = item.payload
        return { ...item, dependsOnWriteId: undefined, payload: { ...payload, rev } }
      }),
      store,
    )
  },

  markOutboxFailure(id: string, writeId: string, message: string, options: { permanent?: boolean, conflict?: boolean, retryAfterMs?: number } = {}): Promise<void> {
    return update<OutboxItem[]>(
      userScopedKey(KEY.outbox),
      (current) => normalizeOutbox(current)
        .map((item) => {
          if (item.id !== id || item.writeId !== writeId) return item
          const attempts = item.attempts + 1
          const failed = options.permanent === true || attempts >= OUTBOX_MAX_ATTEMPTS
          return {
            ...item,
            attempts,
            lastError: message,
            failed,
            ...(options.conflict ? { conflict: true } : {}),
            nextAttemptAt: failed ? undefined : Date.now() + (options.retryAfterMs ?? outboxRetryDelay(attempts)),
          }
        }),
      store,
    )
  },

  retryOutboxItem(id: string, writeId: string): Promise<void> {
    return update<OutboxItem[]>(
      userScopedKey(KEY.outbox),
      (current) => normalizeOutbox(current)
        .map((item) => item.id === id && item.writeId === writeId
          ? { ...item, attempts: 0, failed: false, conflict: undefined, nextAttemptAt: undefined, lastError: undefined }
          : item),
      store,
    )
  },

  discardOutboxItem(id: string, writeId: string): Promise<void> {
    return update<OutboxItem[]>(
      userScopedKey(KEY.outbox),
      (current) => normalizeOutbox(current).filter((item) => item.id !== id || item.writeId !== writeId),
      store,
    )
  },

  async withOutboxReplayLock(owner: string, task: () => Promise<void>): Promise<boolean> {
    const lockName = activeUserId ? `inkstone-outbox-replay:${activeUserId}` : 'inkstone-outbox-replay'
    if (typeof navigator !== 'undefined' && navigator.locks?.request) {
      let acquired = false
      await navigator.locks.request(
        lockName,
        async () => {
          acquired = true
          await task()
        },
      )
      return acquired
    }

    const leaseMs = 90_000
    /**
     * How long a browser without the Locks API waits before it asks again whether the lease is free.
     * The lease is taken by a compare-and-set on storage, so polling is the only way to notice it was
     * released; this is the price of noticing, and the deadline below is the limit on paying it.
     */
    const retryMs = 50
    let acquired = false
    const deadline = Date.now() + 30_000
    while (!acquired && Date.now() < deadline) {
      const now = Date.now()
      await update<{ owner: string; expiresAt: number } | null>(
        userScopedKey(KEY.outboxReplayLease),
        (current) => {
          if (!current || current.expiresAt <= now) {
            acquired = true
            return { owner, expiresAt: now + leaseMs }
          }
          return current
        },
        store,
      )
      if (!acquired) {
        await new Promise<void>((resolve) => globalThis.setTimeout(resolve, retryMs))
      }
    }
    if (!acquired) return false

    const heartbeat = globalThis.setInterval(() => {
      // Keeping a lease the storage itself times out: `expiresAt` is set 90 s behind every successful
      // renewal, so a renewal that never lands stops extending the lease rather than stranding anything.
      // There is no caller here to report to — this is a timer callback — and the task it guards has
      // already been taken on this tab.
      void update<{ owner: string; expiresAt: number } | null>(
        userScopedKey(KEY.outboxReplayLease),
        (current) => current?.owner === owner
          ? { owner, expiresAt: Date.now() + leaseMs }
          : current ?? null,
        store,
      ).catch(() => {})
    }, 20_000)
    try {
      await task()
      return true
    } finally {
      globalThis.clearInterval(heartbeat)
      // Handing the lease back early. The row this write would clear is the one the tab just renewed, and
      // the same 90 s expiry makes an uncleared one self-correcting; the task's own result has already
      // been returned above, and a `finally` that threw would replace it.
      await update<{ owner: string; expiresAt: number } | null>(
        userScopedKey(KEY.outboxReplayLease),
        (current) => current?.owner === owner ? null : current ?? null,
        store,
      ).catch(() => {})
    }
  },

  /**
   * How far the task delta has been read, as the newest `updated_at` the server has sent.
   *
   * Stored apart from the note cursor because the two streams move on different clocks: notes page
   * on a change sequence, tasks on their own write timestamps.
   */
  async getTodosCursor(): Promise<number> {
    const value = await safeGet<unknown>(userScopedKey(KEY.todosCursor))
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0
  },
  setTodosCursor: (value: number) => safeSet(userScopedKey(KEY.todosCursor), value),

  async bindUser(userId: string): Promise<void> {
    await bindLocalUser(userId)
  },

  disableWrites(): void {
    localWritesDisabled = true
  },

  async clear(): Promise<void> {
    try {
      await clearLocalData()
    } catch {
      await Promise.allSettled([
        del(KEY.session, store),
        del(KEY.userId, store),
      ])
    }
    activeUserId = null
    forceUserNamespaces = false
    localWritesDisabled = true
  },
}

async function clearLocalData(): Promise<void> {
  localWritesDisabled = true
  window.clearTimeout(shellSaveTimer)
  shellSaveTimer = 0
  pendingShell = null
  pendingShellUserId = null
  lastSavedShell = null
  shellWriteChain = Promise.resolve(true)
  resetShellNoteCache()
  await clearStore(store)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isPublicUser(value: unknown): value is PublicUser {
  if (!isRecord(value)) return false
  return typeof value.id === 'string' &&
    typeof value.login === 'string' &&
    typeof value.name === 'string' &&
    typeof value.avatarUrl === 'string' &&
    (value.role === 'owner' || value.role === 'member') &&
    isFiniteNumber(value.createdAt) &&
    typeof value.username === 'string'
}

function isSiteInfo(value: unknown): value is SiteInfo {
  if (!isRecord(value)) return false
  return typeof value.name === 'string' &&
    typeof value.initialized === 'boolean' &&
    typeof value.registrationOpen === 'boolean' &&
    typeof value.r2Enabled === 'boolean' &&
    typeof value.kvEnabled === 'boolean' &&
    (value.attachmentStorage === 'r2' || value.attachmentStorage === 'kv' || value.attachmentStorage === null) &&
    typeof value.realtimeEnabled === 'boolean' &&
    typeof value.version === 'string'
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isNoteTemplateCategory(value: unknown): value is NoteTemplateCategory {
  if (!isRecord(value)) return false
  return typeof value.id === 'string' &&
    typeof value.name === 'string' &&
    typeof value.builtin === 'boolean' &&
    isFiniteNumber(value.position) &&
    isFiniteNumber(value.createdAt)
}

function isNoteTemplate(value: unknown): value is NoteTemplate {
  if (!isRecord(value)) return false
  return typeof value.id === 'string' &&
    isNullableString(value.categoryId) &&
    typeof value.name === 'string' &&
    typeof value.description === 'string' &&
    typeof value.content === 'string' &&
    typeof value.builtin === 'boolean' &&
    typeof value.isPinned === 'boolean' &&
    typeof value.isStarred === 'boolean' &&
    Array.isArray(value.tags) && value.tags.every((tag) => typeof tag === 'string') &&
    (value.position === undefined || isFiniteNumber(value.position)) &&
    isFiniteNumber(value.createdAt) &&
    isFiniteNumber(value.updatedAt)
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string'
}

function isNullableNumber(value: unknown): value is number | null {
  return value === null || isFiniteNumber(value)
}

function isNoteSummary(value: unknown): value is NoteSummary {
  if (!isRecord(value)) return false
  return typeof value.id === 'string' &&
    typeof value.title === 'string' &&
    typeof value.excerpt === 'string' &&
    isNullableString(value.folderId) &&
    Array.isArray(value.tags) && value.tags.every((tag) => typeof tag === 'string') &&
    typeof value.isPinned === 'boolean' &&
    typeof value.isStarred === 'boolean' &&
    typeof value.isArchived === 'boolean' &&
    isFiniteNumber(value.wordCount) &&
    isFiniteNumber(value.charCount) &&
    Number.isSafeInteger(value.rev) && (value.rev as number) >= 1 &&
    isFiniteNumber(value.position) &&
    isFiniteNumber(value.createdAt) &&
    isFiniteNumber(value.updatedAt) &&
    isNullableNumber(value.deletedAt)
}

function isFolder(value: unknown): value is Folder {
  if (!isRecord(value)) return false
  return typeof value.id === 'string' &&
    isNullableString(value.parentId) &&
    typeof value.name === 'string' &&
    isNullableString(value.icon) &&
    (value.color === undefined || isNullableString(value.color)) &&
    isFiniteNumber(value.position) &&
    isFiniteNumber(value.createdAt) &&
    isFiniteNumber(value.updatedAt) &&
    (value.noteCount === undefined || isFiniteNumber(value.noteCount))
}

function isTag(value: unknown): value is Tag {
  if (!isRecord(value)) return false
  return typeof value.id === 'string' &&
    typeof value.name === 'string' &&
    isNullableString(value.color) &&
    isFiniteNumber(value.count) &&
    isFiniteNumber(value.createdAt)
}

export type BroadcastPayload = (
  | { type: 'local-write'; clientId: string }
  | { type: 'pulled'; cursor: number; clientId: string }
  | { type: 'todos-pulled'; clientId: string; cursor: number }
  | {
      type: 'project-changed'
      clientId: string
      boardId: string
      cursor: number
      origin: string | null
      entity: 'board' | 'card' | 'comment' | 'content' | 'view'
      cardId?: string
      commentId?: string
    }
  | { type: 'music-room-changed'; clientId: string; playlistId: string; revision: number; origin: string | null }
  | { type: 'claim-leader'; clientId: string; at: number }
  | { type: 'settings-changed'; clientId: string }
  | { type: 'template-library-changed'; clientId: string }
  | { type: 'quickadd-changed'; clientId: string }
  | { type: 'profile-changed'; clientId: string }
  | { type: 'site-changed'; clientId: string }
  | { type: 'session-cleared'; clientId: string }
  | {
      type: 'outbox-base-advanced'
      clientId: string
      noteId: string
      writeId: string
      expectedRev: number
      nextRev: number
    }
  | {
      type: 'outbox-result'
      clientId: string
      targetClientId: string
      noteId: string
      writeId: string
      outcome: 'saved' | 'recovered'
      recoveryReason?: 'conflict' | 'deleted'
      rev?: number
      updatedAt?: number
      savedTitle?: string
      savedNote?: Note
      copyId?: string
    }
) & { userId?: string }

let broadcastPublisher: BroadcastChannel | null = null

export function publishBroadcast(payload: BroadcastPayload): void {
  if (typeof BroadcastChannel === 'undefined') return
  try {
    broadcastPublisher ??= new BroadcastChannel('inkstone')
    broadcastPublisher.postMessage({ ...payload, userId: activeUserId })
  } catch {
    // Notifying the other tabs is best-effort: this tab's own state is already updated, and a
    // browser that refuses the channel — or one without BroadcastChannel, guarded above — simply
    // hears no echo.
  }
}

export function createBroadcast(
  onMessage: (payload: BroadcastPayload) => void,
): { post: (payload: BroadcastPayload) => void; close: () => void } {
  if (typeof BroadcastChannel === 'undefined') {
    return { post: () => {}, close: () => {} }
  }
  const channel = new BroadcastChannel('inkstone')
  channel.onmessage = (event) => {
    const payload = event.data as BroadcastPayload
    if (!activeUserId || payload?.userId !== activeUserId) return
    onMessage(payload)
  }
  return {
    post: (payload) => {
      // `postMessage` throws when the channel has no port left to write to, which is the state of a tab the
      // browser has already closed — the one case this cross-tab notice cannot deliver and the reader has no
      // action for. Nothing awaits `post`, and the receiving tab re-reads through the sync engine anyway.
      try {
        channel.postMessage({ ...payload, userId: activeUserId })
      } catch {
      }
    },
    close: () => channel.close(),
  }
}
