import { del, getMany, set, setMany } from 'idb-keyval'
import type { Folder, NoteSummary, SessionInfo, Tag } from '@shared/types'
import type { ProjectBoardBundle } from '@shared/project/model'
import { parseQuickAddRecord } from '@shared/quickadd'
import { parseFeedCache, type RssFeedCache } from '@shared/rss/model'
import { KEY, OUTBOX_MAX_ATTEMPTS, bindLocalUser, delMany, normalizeOutbox, outboxRetryDelay, safeGet, safeSet, sameStringArray, store, update, userScopedKey, dbState, clearLocalData } from './db-storage'
import { isFiniteNumber, isFolder, isNoteSummary, isNoteTemplate, isNoteTemplateCategory, isPublicUser, isRecord, isSiteInfo, isTag } from './db-validators'
import type { CachedNoteContent, CachedProjectBoard, OutboxEntity, OutboxItem, QuickAddData, ShellData, ShellSources, TemplateLibraryData } from './db-storage'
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
    if (!info.user || dbState.localWritesDisabled) return
    // Mirroring a session the caller already holds in memory and the server already has in its cookie.
    // This copy only lets the next start skip a round trip, so a refused write (quota, a database that
    // closed under us) costs that fast start and nothing else.
    try {
      await bindLocalUser(info.user.id)
      await set(KEY.session, info, store)
    } catch { /* Caching the session only skips the next round trip; a refused write is harmless. */ }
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
          dbState.shellNoteCache = new Map(notes.map((note) => [note.id, note]))
          dbState.shellNoteIds = [...index]
          dbState.shellNotesKeyed = true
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
      dbState.shellNoteCache = new Map(notes.map((note) => [note.id, note]))
      dbState.shellNoteIds = notes.map((note) => note.id)
      dbState.shellNotesKeyed = false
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

  async saveShell(data: ShellData, userId = dbState.activeUserId): Promise<boolean> {
    if (dbState.localWritesDisabled || !userId) return false
    try {
      const ids = data.notes.map((note) => note.id)
      const idsChanged = !dbState.shellNotesKeyed || !sameStringArray(dbState.shellNoteIds, ids)
      const entries: Array<[string, unknown]> = []
      for (const note of data.notes) {
        if (!dbState.shellNotesKeyed || dbState.shellNoteCache.get(note.id) !== note) {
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
      dbState.shellNoteCache = new Map(data.notes.map((note) => [note.id, note]))
      dbState.shellNoteIds = ids
      dbState.shellNotesKeyed = true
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
    dbState.pendingShell = sources
    dbState.pendingShellUserId = dbState.activeUserId
    window.clearTimeout(dbState.shellSaveTimer)
    dbState.shellSaveTimer = window.setTimeout(() => {
      const build = dbState.pendingShell
      const userId = dbState.pendingShellUserId
      dbState.pendingShell = null
      dbState.pendingShellUserId = null
      if (!build || !userId) return
      const current = build()
      const write = dbState.shellWriteChain.then(async () => {
        if (dbState.lastSavedShell
          && dbState.lastSavedShell.notes === current.notes
          && dbState.lastSavedShell.folders === current.folders
          && dbState.lastSavedShell.tags === current.tags
          && dbState.lastSavedShell.cursor === current.cursor) return true
        return localDb.saveShell({
          notes: Object.values(current.notes),
          folders: current.folders,
          tags: current.tags,
          cursor: current.cursor,
        }, userId)
      })
      dbState.shellWriteChain = write
      void write.then((saved) => {
        if (saved) dbState.lastSavedShell = current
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
  persistRssCacheIndex: (value: unknown) => dbState.localWritesDisabled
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
    const lockName = dbState.activeUserId ? `inkstone-outbox-replay:${dbState.activeUserId}` : 'inkstone-outbox-replay'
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
    dbState.localWritesDisabled = true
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
    dbState.activeUserId = null
    dbState.forceUserNamespaces = false
    dbState.localWritesDisabled = true
  },
}

export {
  OUTBOX_MAX_ATTEMPTS,
  normalizeOutboxItem,
  outboxRetryDelay,
  type CachedNoteContent,
  type CachedProjectBoard,
  type OutboxEntity,
  type OutboxItem,
  type QuickAddData,
  type TemplateLibraryData,
} from './db-storage'

export {
  createBroadcast,
  publishBroadcast,
  type BroadcastPayload,
} from './db-broadcast'
