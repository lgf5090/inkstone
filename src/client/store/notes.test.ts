import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Note, SyncResponse } from '@shared/types'

const mocks = vi.hoisted(() => ({
  queue: [] as any[],
  get: vi.fn(),
  patch: vi.fn(),
  create: vi.fn(),
  merge: vi.fn(),
  extract: vi.fn(),
  linkMention: vi.fn(),
  emptyTrash: vi.fn(),
  setContent: vi.fn(),
  markOutboxFailure: vi.fn(),
  completeBatch: vi.fn(),
}))
vi.mock('../lib/db', () => ({
  localDb: {
    scheduleShellSave: vi.fn(), setContent: mocks.setContent, setContentBatch: vi.fn(async () => {}),
    dropContent: vi.fn(async () => {}), dropOmnisearchBodies: vi.fn(async () => {}), clearOmnisearchCache: vi.fn(async () => {}),
    getOutbox: async () => mocks.queue,
    enqueueOutbox: async (item: any) => { mocks.queue = [...mocks.queue.filter((q) => q.id !== item.id), item] },
    enqueueOutboxBatch: async (items: any[]) => {
      for (const item of items) mocks.queue = [...mocks.queue.filter((q) => q.id !== item.id), item]
    },
    completeOutboxItem: async (id: string, writeId: string) => {
      mocks.queue = mocks.queue.filter((q) => q.id !== id || q.writeId !== writeId)
    },
    completeOutboxBatch: mocks.completeBatch,
    setOutboxRecoveryId: async (id: string, writeId: string, recoveryId: string) => {
      mocks.queue = mocks.queue.map((q) => q.id === id && q.writeId === writeId
        ? { ...q, payload: { ...q.payload, recoveryId } } : q)
    },
    settleOfflineCreate: async (entityId: string, rev: number) => {
      mocks.queue = mocks.queue.map((item: any) => {
        if (item.entity !== 'note' || item.entityId !== entityId || item.payload.create !== true) return item
        const { create: _create, ...payload } = item.payload
        return { ...item, dependsOnWriteId: undefined, payload: { ...payload, rev } }
      })
    },
    advanceOutboxDependents: vi.fn(async () => {}), markOutboxFailure: mocks.markOutboxFailure,
    retryOutboxItem: async (id: string, writeId: string) => { mocks.queue = mocks.queue.map((item: any) => item.id === id && item.writeId === writeId ? { ...item, attempts: 0, failed: false, nextAttemptAt: undefined, lastError: undefined } : item) },
    discardOutboxItem: async (id: string, writeId: string) => { mocks.queue = mocks.queue.filter((item: any) => item.id !== id || item.writeId !== writeId) },
    withOutboxReplayLock: async (_owner: string, task: () => Promise<void>) => { await task(); return true },
  }, publishBroadcast: vi.fn(),
}))
vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<any>('../lib/api')
  return { ...actual, api: { ...actual.api, notes: { get: mocks.get, patch: mocks.patch, create: mocks.create, merge: mocks.merge, extract: mocks.extract, linkMention: mocks.linkMention, emptyTrash: mocks.emptyTrash } } }
})
import { flushLocalDbWrites, useNotes } from './notes'
import { findNoteByTitle } from './notes-selectors'
import { api } from '../lib/api'
import { getInboxFolderId, setInboxFolderId } from '../lib/folder-prefs'
import { ApiError } from '../lib/api'
import { LIMITS } from '@shared/constants'
import { t } from '../lib/i18n'
import { useUi } from './ui'
import { TODO_TREE } from '../lib/calendar-tree'

const note: Note = {
  id: '01m1r8923zajxnw9y0dhs6sy8j', title: 'Example', excerpt: 'old', content: 'old',
  folderId: null, tags: [], isPinned: false, isStarred: false, isArchived: false,
  wordCount: 1, charCount: 3, rev: 1, position: 0, createdAt: 1, updatedAt: 1, deletedAt: null,
}
function sync(remote: Note): SyncResponse {
  const { content: _content, ...summary } = remote
  return { cursor: remote.rev, full: false, hasMore: false, nextKey: null, facetsFull: false,
    settingsChanged: false, profileChanged: false, siteChanged: false, notes: [summary],
    folders: [], tags: [], deletions: [], serverTime: 1 }
}
/**
 * The link tests write to a note of their own. `dirty` is module state and outlives the
 * per-test `setState`, so a note an earlier test typed into is still unsaved here, and the
 * guard under test would trip for that reason instead of the one being measured.
 */
const PRISTINE = '01pristinenote'
function withPristineNote(content: string): void {
  useNotes.setState((state) => ({
    notes: { ...state.notes, [PRISTINE]: { ...note, id: PRISTINE, content, excerpt: content } },
    contents: { ...state.contents, [PRISTINE]: content },
  }))
}
beforeEach(() => {
  vi.useFakeTimers()
  mocks.queue = []
  mocks.get.mockReset(); mocks.patch.mockReset(); mocks.create.mockReset(); mocks.merge.mockReset(); mocks.extract.mockReset(); mocks.linkMention.mockReset(); mocks.emptyTrash.mockReset()
  mocks.setContent.mockReset().mockResolvedValue(undefined)
  mocks.completeBatch.mockReset().mockImplementation(async (items: Array<{ id: string; writeId: string }>) => {
    const completed = new Set(items.map((item) => JSON.stringify([item.id, item.writeId])))
    mocks.queue = mocks.queue.filter((item) => !completed.has(JSON.stringify([item.id, item.writeId])))
  })
  mocks.markOutboxFailure.mockReset().mockImplementation(async (id: string, writeId: string, message: string, options?: { permanent?: boolean }) => {
    mocks.queue = mocks.queue.map((item: any) => item.id === id && item.writeId === writeId
      ? { ...item, attempts: item.attempts + 1, lastError: message, failed: options?.permanent === true, nextAttemptAt: options?.permanent ? undefined : Date.now() + 1000 }
      : item)
  })
  useNotes.setState({ notes: { [note.id]: note }, contents: { [note.id]: note.content },
    folders: [], tags: [], cursor: 1, pendingCount: 0, online: true })
})
afterEach(() => vi.useRealTimers())

it('merges through the server and removes source notes from local state', async () => {
  const source = { ...note, id: '01mergesource', title: 'Source', content: 'source body' }
  const merged = { ...note, rev: 2, content: 'merged body', excerpt: 'merged body' }
  useNotes.setState({
    notes: { [note.id]: note, [source.id]: source },
    contents: { [note.id]: note.content, [source.id]: source.content },
  })
  mocks.merge.mockResolvedValue({ note: merged, merged: 1 })

  expect(await useNotes.getState().mergeNotes(note.id, [source.id])).toBe(1)
  expect(mocks.merge).toHaveBeenCalledWith(note.id, { rev: 1, sources: [{ id: source.id, rev: 1 }] })
  expect(useNotes.getState().notes[source.id]).toBeUndefined()
  expect(useNotes.getState().contents[source.id]).toBeUndefined()
  expect(useNotes.getState().notes[note.id]?.rev).toBe(2)
  expect(useUi.getState().selectedIds).toEqual([note.id])
})

it('merges with the revisions flush adopted when notes still had unsaved text', async () => {
  const source = { ...note, id: '01mergesource', title: 'Source', content: 'source body' }
  const merged = { ...note, rev: 3, content: 'merged body', excerpt: 'merged body' }
  useNotes.setState({
    notes: { [note.id]: note, [source.id]: source },
    contents: { [note.id]: note.content, [source.id]: source.content },
  })
  useNotes.getState().editContent(note.id, 'target typed')
  useNotes.getState().editContent(source.id, 'source typed')
  await flushLocalDbWrites()
  mocks.patch.mockImplementation(async (id: string) => id === note.id
    ? { ...note, rev: 2, content: 'target typed', excerpt: 'target typed' }
    : { ...source, rev: 2, content: 'source typed', excerpt: 'source typed' })
  mocks.merge.mockImplementationOnce(async (_id: string, body: { rev: number; sources: Array<{ id: string; rev: number }> }) => {
    if (body.rev !== 2 || body.sources[0]?.rev !== 2)
      throw new ApiError(409, 'conflict', 'This note was modified elsewhere')
    return { note: merged, merged: 1 }
  })

  expect(await useNotes.getState().mergeNotes(note.id, [source.id])).toBe(1)
  expect(mocks.merge).toHaveBeenCalledWith(note.id, { rev: 2, sources: [{ id: source.id, rev: 2 }] })
  expect(useNotes.getState().notes[note.id]?.rev).toBe(3)
  expect(useNotes.getState().notes[source.id]).toBeUndefined()
})

it('merges into a new note while keeping the source notes in local state', async () => {
  const source = { ...note, id: '01mergesource2', title: 'Source', content: 'source body' }
  const created = { ...note, id: '01mergednew', title: 'Example (merged)', rev: 1, content: 'merged body', excerpt: 'merged body' }
  useNotes.setState({
    notes: { [note.id]: note, [source.id]: source },
    contents: { [note.id]: note.content, [source.id]: source.content },
  })
  mocks.merge.mockResolvedValue({ note: created, merged: 2, keptSources: true })

  expect(await useNotes.getState().mergeNotes(note.id, [source.id], { mode: 'into-new', keepSources: true })).toBe(2)
  expect(mocks.merge).toHaveBeenCalledWith(note.id, {
    rev: 1,
    sources: [{ id: source.id, rev: 1 }],
    mode: 'into-new',
    keepSources: true,
  })
  expect(useNotes.getState().contents[created.id]).toBe('merged body')
  expect(useNotes.getState().notes[note.id]).toEqual(note)
  expect(useNotes.getState().notes[source.id]).toEqual(source)
  expect(useUi.getState().activeNoteId).toBe(created.id)
  expect(useUi.getState().selectedIds).toEqual([created.id])
})

it('extracts a selection through the atomic endpoint and adopts both notes', async () => {
  const target = { ...note, id: '01extracted', title: 'Extracted', content: 'selected', excerpt: 'selected' }
  useNotes.setState({
    notes: { [note.id]: note },
    contents: { [note.id]: note.content },
  })
  useNotes.getState().editContent(note.id, 'keep selected tail')
  mocks.patch.mockResolvedValue({ ...note, rev: 2, content: 'keep selected tail', excerpt: 'keep selected tail' })
  mocks.extract.mockResolvedValue({
    source: { ...note, rev: 3, content: 'keep [[Extracted]] tail', excerpt: 'keep [[Extracted]] tail' },
    target,
    createdTarget: true,
  })

  const result = await useNotes.getState().extractNoteSection(note.id, {
    from: 5,
    to: 13,
    target: { title: 'Extracted' },
    replace: 'link',
    includeTags: true,
  })
  expect(result).toEqual({ targetId: target.id, createdTarget: true })
  expect(mocks.extract).toHaveBeenCalledWith({
    sourceId: note.id,
    from: 5,
    to: 13,
    target: { title: 'Extracted' },
    replace: 'link',
    includeTags: true,
  })
  expect(useNotes.getState().contents[note.id]).toBe('keep [[Extracted]] tail')
  expect(useNotes.getState().contents[target.id]).toBe('selected')
  expect(useUi.getState().activeNoteId).toBe(target.id)
})

it('moves every note of a deleted folder in a single store write', async () => {
  const many = Object.fromEntries(Array.from({ length: 500 }, (_, index) => {
    const id = `bulk-${index}`
    return [id, { ...note, id, title: id, folderId: 'folder-a' }]
  }))
  useNotes.setState({
    notes: many,
    folders: [{ id: 'folder-a', parentId: 'folder-b', name: 'A', icon: null, color: null,
      position: 0, createdAt: 1, updatedAt: 1 } as any],
  })
  let notifications = 0
  const unsubscribe = useNotes.subscribe(() => { notifications++ })
  const written: Array<string> = []
  mocks.patch.mockImplementation(async (id: string) => { written.push(id); return many[id] })
  expect(useNotes.getState().deleteFolder('folder-a')).toBe(true)
  unsubscribe()
  // One write for the 500 optimistic patches, one for the folder removal itself.
  expect(notifications).toBeLessThanOrEqual(2)
  const after = useNotes.getState().notes
  expect(Object.values(after).every((item) => item.folderId === 'folder-b')).toBe(true)
})

it('keeps the loaded content revision until remote content arrives', async () => {
  let resolve!: (value: Note) => void
  mocks.get.mockImplementation(() => new Promise<Note>((done) => { resolve = done }))
  const remote = { ...note, rev: 2, content: 'remote edit' }
  useNotes.getState().applySync(sync(remote))
  expect(useNotes.getState().notes[note.id].rev).toBe(1)
  expect(useNotes.getState().contents[note.id]).toBe('old')
  expect(mocks.get).toHaveBeenCalledWith(note.id)
  resolve(remote)
  await vi.waitFor(() => expect(useNotes.getState().contents[note.id]).toBe('remote edit'))
  expect(useNotes.getState().notes[note.id].rev).toBe(2)
})

it('saves conflicting local edits as a copy without retrying over the server note', async () => {
  useNotes.getState().editContent(note.id, 'offline local edit')
  const remote = { ...note, rev: 3, content: 'remote important edit' }
  mocks.patch.mockRejectedValueOnce(new ApiError(409, 'conflict', 'conflict', { server: remote }))
  mocks.create.mockImplementation(async (input) => ({ ...note, ...input, rev: 1 }))
  await useNotes.getState().flush({ immediate: true })
  expect(mocks.patch).toHaveBeenCalledTimes(1)
  expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ content: 'offline local edit' }))
  expect(useNotes.getState().contents[note.id]).toBe('remote important edit')
  expect(useNotes.getState().notes[note.id].rev).toBe(3)
  expect(mocks.queue).toHaveLength(0)
})

it('keeps the same create id when an in-flight create goes offline after typing', async () => {
  const id = 'r'.repeat(26)
  let rejectCreate!: (error: unknown) => void
  mocks.create.mockImplementation(() => new Promise((_resolve, reject) => { rejectCreate = reject }))
  const creating = useNotes.getState().createNote({ id, title: 'Race', content: 'first', open: false })
  useNotes.getState().editContent(id, 'typed while create was in flight')
  rejectCreate(new ApiError(0, 'offline', 'offline'))

  expect(await creating).toBe(id)
  await flushLocalDbWrites()
  const queued = mocks.queue.find((item) => item.entityId === id)
  expect(queued?.payload).toMatchObject({ create: true, content: 'typed while create was in flight' })
})

it('does not put a new note into a virtual folder', async () => {
  useUi.setState({ view: 'folder', folderId: TODO_TREE.rootId })
  mocks.create.mockImplementation(async (input: any) => ({ ...note, ...input, id: input.id }))

  await useNotes.getState().createNote({ title: 'Virtual folder draft', content: 'body', open: false })

  expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ folderId: null }))
})

it('creates a pinned note pinned in both the optimistic copy and the request', async () => {
  let seenOptimistic: boolean | undefined
  mocks.create.mockImplementationOnce(async (input: any) => {
    const optimistic = useNotes.getState().notes[input.id]
    seenOptimistic = optimistic?.isPinned
    return { ...note, ...input, id: input.id, isPinned: input.isPinned === true, rev: 1 }
  })

  const id = await useNotes.getState().createNote({ title: 'Pinned draft', content: 'top', isPinned: true, open: false })

  expect(id).not.toBeNull()
  expect(seenOptimistic).toBe(true)
  expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ isPinned: true }))
  expect(useNotes.getState().notes[id!].isPinned).toBe(true)
})

it('replays an offline pinned draft with isPinned', async () => {
  mocks.create.mockRejectedValueOnce(new ApiError(0, 'offline', 'offline'))
  const id = await useNotes.getState().createNote({ title: 'Offline pinned', content: 'top', isPinned: true, open: false })
  await flushLocalDbWrites()
  expect(mocks.queue.find((item) => item.entityId === id)?.payload).toMatchObject({ create: true, isPinned: true })

  mocks.create.mockResolvedValueOnce({ ...note, id: id!, title: 'Offline pinned', content: 'top', isPinned: true, rev: 1 })
  await useNotes.getState().flush({ immediate: true })

  expect(mocks.create).toHaveBeenLastCalledWith(expect.objectContaining({ isPinned: true }))
  expect(useNotes.getState().notes[id!].isPinned).toBe(true)
})

it('keeps a metadata mutation offline in the outbox and replays it against the note revision', async () => {
  useNotes.setState({ online: false })
  await useNotes.getState().patchNote(note.id, { isStarred: true })

  expect(mocks.patch).not.toHaveBeenCalled()
  expect(useNotes.getState().notes[note.id].isStarred).toBe(true)
  expect(useNotes.getState().pendingCount).toBeGreaterThan(0)
  const queued = mocks.queue.find((item) => item.id.startsWith('meta:'))
  expect(queued?.payload).toMatchObject({ meta: { isStarred: true }, rev: 1 })

  mocks.patch.mockResolvedValueOnce({ ...note, rev: 2, isStarred: true })
  useNotes.setState({ online: true })
  await useNotes.getState().flush({ immediate: true })

  expect(mocks.patch).toHaveBeenCalledWith(note.id, { rev: 1, isStarred: true }, { conflictBody: 'summary' })
  expect(mocks.queue).toHaveLength(0)
  expect(useNotes.getState().notes[note.id].isStarred).toBe(true)
  expect(useNotes.getState().failedOutbox).toHaveLength(0)
})

it('merges metadata patches queued offline and retries a 409 on the server revision', async () => {
  useNotes.setState({ online: false })
  await useNotes.getState().patchNote(note.id, { isStarred: true })
  await useNotes.getState().patchNote(note.id, { folderId: 'folder-a' })

  const queued = mocks.queue.filter((item) => item.id.startsWith('meta:'))
  expect(queued).toHaveLength(1)
  expect(queued[0]?.payload).toMatchObject({ meta: { isStarred: true, folderId: 'folder-a' }, rev: 1 })

  const { content: _content, ...remoteSummary } = { ...note, rev: 4 }
  mocks.patch
    .mockRejectedValueOnce(new ApiError(409, 'conflict', 'conflict', { server: remoteSummary }))
    .mockResolvedValueOnce({ ...note, rev: 5, isStarred: true, folderId: 'folder-a' })
  useNotes.setState({ online: true })
  await useNotes.getState().flush({ immediate: true })

  expect(mocks.patch).toHaveBeenNthCalledWith(1, note.id, { rev: 1, isStarred: true, folderId: 'folder-a' }, { conflictBody: 'summary' })
  expect(mocks.patch).toHaveBeenNthCalledWith(2, note.id, { rev: 4, isStarred: true, folderId: 'folder-a' }, { conflictBody: 'summary' })
  expect(mocks.queue).toHaveLength(0)
  expect(useNotes.getState().notes[note.id]).toMatchObject({ rev: 5, isStarred: true, folderId: 'folder-a' })
})

it('adopts a summary-only response to a metadata patch without touching the open body', async () => {
  const { content: _content, ...summary } = note
  useNotes.setState({ contents: { [note.id]: 'open body' } })
  mocks.patch.mockResolvedValueOnce({ ...summary, rev: 2, isStarred: true })

  await useNotes.getState().patchNote(note.id, { isStarred: true })

  expect(mocks.patch).toHaveBeenCalledWith(note.id, { rev: 1, isStarred: true }, { conflictBody: 'summary' })
  expect(useNotes.getState().notes[note.id]).toMatchObject({ rev: 2, isStarred: true })
  expect(useNotes.getState().contents[note.id]).toBe('open body')
})

it('replays a queued body before a queued metadata patch on the same note', async () => {
  useNotes.setState({ online: false })
  useNotes.getState().editContent(note.id, 'edited offline')
  await useNotes.getState().patchNote(note.id, { isPinned: true })
  await flushLocalDbWrites()
  expect(useNotes.getState().notes[note.id].isPinned).toBe(true)

  mocks.patch
    .mockImplementationOnce(async (_id: string, body: any) => {
      expect(body).toMatchObject({ rev: 1, content: 'edited offline' })
      return { ...note, rev: 2, content: 'edited offline', excerpt: 'edited offline' }
    })
    .mockImplementationOnce(async (_id: string, body: any) => {
      expect(body).toMatchObject({ rev: 2, isPinned: true })
      return { ...note, rev: 3, content: 'edited offline', excerpt: 'edited offline', isPinned: true }
    })
  useNotes.setState({ online: true })
  await useNotes.getState().flush({ immediate: true })

  expect(mocks.patch).toHaveBeenCalledTimes(2)
  expect(mocks.queue).toHaveLength(0)
  expect(useNotes.getState().notes[note.id]).toMatchObject({ rev: 3, isPinned: true })
  expect(useNotes.getState().contents[note.id]).toBe('edited offline')
})

it('keeps a note created while offline and uploads it once the network returns', async () => {
  useNotes.setState({ online: false })
  mocks.create.mockRejectedValueOnce(new ApiError(0, 'offline', 'offline'))
  const id = await useNotes.getState().createNote({ title: 'Offline draft', content: 'body', open: false })
  expect(id).not.toBeNull()
  expect(useNotes.getState().notes[id!].title).toBe('Offline draft')
  expect(useNotes.getState().contents[id!]).toBe('body')
  await flushLocalDbWrites()
  const createItem = mocks.queue.find((item) => item.entityId === id)
  expect(createItem?.payload.create).toBe(true)

  // Typing before the connection returns merges into the same create item instead of replacing
  // it with a patch against a note the server has never seen.
  useNotes.getState().editContent(id!, 'body plus')
  await flushLocalDbWrites()
  expect(mocks.queue.find((item) => item.entityId === id)?.payload.create).toBe(true)
  expect(mocks.queue.find((item) => item.entityId === id)?.payload.content).toBe('body plus')

  const created: Note = { ...note, id: id!, title: 'Offline draft', content: 'body plus', rev: 1 }
  mocks.create.mockResolvedValueOnce(created)
  useNotes.setState({ online: true })
  await useNotes.getState().flush({ immediate: true })
  expect(useNotes.getState().notes[id!].rev).toBe(1)
  expect(useNotes.getState().contents[id!]).toBe('body plus')
  await vi.waitFor(() => expect(mocks.queue).toHaveLength(0))
})

it('keeps local edits when another device locks the note', async () => {
  useNotes.getState().editContent(note.id, 'local plaintext')
  useNotes.getState().applySync(sync({ ...note, rev: 2, isEncrypted: true, title: 'memoenc:v1:salt:iv:data', content: 'cipher' }))
  await flushLocalDbWrites()

  expect(useNotes.getState().contents[note.id]).toBeUndefined()
  expect(mocks.queue.some((item) => item.entityId === note.id && item.payload.content === 'local plaintext')).toBe(true)
  expect(mocks.create).not.toHaveBeenCalled()
})

it('never creates a plaintext recovery copy when the server note is locked', async () => {
  mocks.queue.push({
    id: `patch:${note.id}`, clientId: 'client', writeId: 'write-locked', entity: 'note', entityId: note.id,
    payload: { content: 'local plaintext', contentDirty: true, rev: 1 }, attempts: 0, createdAt: 1,
  })
  mocks.patch.mockRejectedValueOnce(new ApiError(409, 'conflict', 'locked', {
    server: { ...note, rev: 2, isEncrypted: true, title: 'memoenc:v1:salt:iv:data', content: 'cipher' },
  }))

  await useNotes.getState().replayPending()

  expect(mocks.create).not.toHaveBeenCalled()
  expect(mocks.queue).toHaveLength(1)
  expect(mocks.markOutboxFailure).toHaveBeenCalled()
})

it('caches a sealed body with its real revision', async () => {
  mocks.patch.mockResolvedValueOnce({ ...note, rev: 2, isEncrypted: true, title: 'memoenc:v1:salt:iv:data', content: 'cipher' })
  await useNotes.getState().sealNoteRecord(note.id, { title: 'memoenc:v1:salt:iv:data', content: 'cipher' }, 1)
  await Promise.resolve()

  expect(mocks.setContent).toHaveBeenCalledWith(note.id, expect.objectContaining({ content: 'cipher', rev: 2 }))
})

it('stops replaying a permanent 4xx failure and exposes it in the issue list', async () => {
  mocks.queue.push({
    id: `patch:${note.id}`, clientId: 'client', writeId: 'write-400', entity: 'note', entityId: note.id,
    payload: { content: 'body', contentDirty: true, rev: 1 }, attempts: 0, createdAt: 1,
  })
  mocks.patch.mockRejectedValue(new ApiError(400, 'bad_request', 'invalid payload'))

  await useNotes.getState().replayPending()
  await useNotes.getState().replayPending()

  expect(mocks.patch).toHaveBeenCalledTimes(1)
  expect(mocks.queue[0]).toMatchObject({ failed: true, attempts: 1 })
  expect(useNotes.getState().failedOutbox).toHaveLength(1)
})

it('backs off a retryable 5xx failure instead of retrying on every flush', async () => {
  mocks.queue.push({
    id: `patch:${note.id}`, clientId: 'client', writeId: 'write-500', entity: 'note', entityId: note.id,
    payload: { content: 'body', contentDirty: true, rev: 1 }, attempts: 0, createdAt: 1,
  })
  mocks.patch.mockRejectedValue(new ApiError(500, 'internal', 'temporary'))

  await useNotes.getState().replayPending()
  await useNotes.getState().replayPending()
  expect(mocks.patch).toHaveBeenCalledTimes(1)
  expect(mocks.queue[0]?.nextAttemptAt).toBeGreaterThan(Date.now())

  vi.advanceTimersByTime(1000)
  await useNotes.getState().replayPending()
  expect(mocks.patch).toHaveBeenCalledTimes(2)
})

it('retries a backed-off write on its own timer', async () => {
  mocks.queue.push({
    id: `patch:${note.id}`, clientId: 'client', writeId: 'write-500-timer', entity: 'note', entityId: note.id,
    payload: { content: 'body', contentDirty: true, rev: 1 }, attempts: 0, createdAt: 1,
  })
  mocks.patch.mockRejectedValueOnce(new ApiError(500, 'internal', 'temporary'))
  await useNotes.getState().replayPending()
  expect(mocks.patch).toHaveBeenCalledTimes(1)

  mocks.patch.mockResolvedValue({ ...note, rev: 2, content: 'body' })
  await vi.advanceTimersByTimeAsync(1_200)

  expect(mocks.patch).toHaveBeenCalledTimes(2)
})

it('discards a failed write and reloads the server body', async () => {
  useNotes.getState().editContent(note.id, 'failed local draft')
  await flushLocalDbWrites()
  const item = mocks.queue[0]
  mocks.queue = [{ ...item, failed: true, lastError: 'refused' }]
  mocks.get.mockResolvedValue(note)

  await useNotes.getState().discardOutboxItem(item.id, item.writeId, note.id)

  expect(mocks.queue).toHaveLength(0)
  expect(useNotes.getState().contents[note.id]).toBe(note.content)
  expect(useNotes.getState().failedOutbox).toHaveLength(0)
})

it('keeps a refused 413 body in the outbox instead of calling it saved', async () => {
  useNotes.setState({ online: true })
  mocks.queue.push({
    id: `patch:${note.id}`, clientId: 'client', writeId: 'write-413', entity: 'note', entityId: note.id,
    payload: { content: 'body', contentDirty: true, rev: 1 }, attempts: 0, createdAt: 1,
  })
  mocks.patch.mockRejectedValueOnce(new ApiError(413, 'payload_too_large', 'Note content exceeds the 1.9 MB limit'))
  await useNotes.getState().replayPending()
  expect(mocks.patch).toHaveBeenCalledTimes(1)
  // The old branch completed the row; the write must still be queued so the body is not lost.
  expect(mocks.queue).toHaveLength(1)
})

it('refuses to send a body over the byte ceiling before the request', async () => {
  useNotes.setState({ online: true })
  const oversized = 'x'.repeat(LIMITS.contentMaxBytes + 1)
  mocks.queue.push({
    id: `patch:${note.id}`, clientId: 'client', writeId: 'write-big', entity: 'note', entityId: note.id,
    payload: { content: oversized, contentDirty: true, rev: 1 }, attempts: 0, createdAt: 1,
  })
  await useNotes.getState().replayPending()
  expect(mocks.patch).not.toHaveBeenCalled()
  expect(mocks.queue).toHaveLength(1)
})

it('does not resend a body over another device after a 409, and keeps it as a copy', async () => {
  const remote = { ...note, rev: 4, content: 'remote important edit' }
  mocks.patch.mockRejectedValueOnce(new ApiError(409, 'conflict', 'conflict', { server: remote }))
  mocks.create.mockImplementation(async (input: any) => ({ ...note, ...input, rev: 1 }))
  await useNotes.getState().patchNote(note.id, { isStarred: true, content: 'local body' } as any)
  expect(mocks.patch).toHaveBeenCalledTimes(1)
  expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ content: 'local body' }))
  expect(useNotes.getState().contents[note.id]).toBe('remote important edit')
  expect(useNotes.getState().notes[note.id].rev).toBe(4)
})

it('retries a metadata patch on the server revision a 409 handed back', async () => {
  const { content: _content, ...remoteSummary } = { ...note, rev: 4, isStarred: true }
  mocks.patch
    .mockRejectedValueOnce(new ApiError(409, 'conflict', 'conflict', { server: remoteSummary }))
    .mockResolvedValueOnce({ ...note, rev: 5, isStarred: true, folderId: 'folder-a' })
  await useNotes.getState().patchNote(note.id, { folderId: 'folder-a' })
  expect(mocks.patch).toHaveBeenNthCalledWith(1, note.id, { rev: 1, folderId: 'folder-a' }, { conflictBody: 'summary' })
  expect(mocks.patch).toHaveBeenNthCalledWith(2, note.id, { rev: 4, folderId: 'folder-a' }, { conflictBody: 'summary' })
  expect(useNotes.getState().notes[note.id].folderId).toBe('folder-a')
  expect(useNotes.getState().contents[note.id]).toBe('old')
})

it('forgets the inbox folder only once its deletion is confirmed', async () => {
  const folderA = { id: 'folder-a', parentId: null, name: 'A', icon: null, color: null,
    position: 0, createdAt: 1, updatedAt: 1 }
  setInboxFolderId('folder-a')
  useNotes.setState({ folders: [folderA] })
  const remove = vi.spyOn(api.folders, 'remove').mockResolvedValue({ ok: true })
  expect(useNotes.getState().deleteFolder('folder-a')).toBe(true)
  expect(getInboxFolderId()).toBe('folder-a')
  await vi.waitFor(() => expect(getInboxFolderId()).toBeNull())
  expect(remove).toHaveBeenCalledWith('folder-a', 'move-up')
  remove.mockRestore()
})

it('keeps the inbox folder when the deletion is refused', async () => {
  const folderA = { id: 'folder-a', parentId: null, name: 'A', icon: null, color: null,
    position: 0, createdAt: 1, updatedAt: 1 }
  setInboxFolderId('folder-a')
  useNotes.setState({ folders: [folderA] })
  const remove = vi.spyOn(api.folders, 'remove').mockRejectedValue(new ApiError(500, 'boom', 'boom'))
  expect(useNotes.getState().deleteFolder('folder-a')).toBe(true)
  await vi.waitFor(() => expect(remove).toHaveBeenCalled())
  expect(getInboxFolderId()).toBe('folder-a')
  remove.mockRestore()
})

it('recomputes the sidebar tag count the moment the tag leaves the note body', () => {
  useNotes.setState({
    notes: { [note.id]: { ...note, tags: ['demo'] } },
    contents: { [note.id]: 'alpha #demo omega' },
    tags: [{ id: 't-demo', name: 'demo', color: null, count: 3, createdAt: 1 }],
  })
  useNotes.getState().editContent(note.id, 'alpha omega')
  vi.advanceTimersByTime(200)
  expect(useNotes.getState().notes[note.id].tags).toEqual([])
  expect(useNotes.getState().tags[0].count).toBe(2)
})

it('moves counts across a case difference instead of splitting one tag in two', () => {
  useNotes.setState({
    notes: { [note.id]: { ...note, tags: ['Inkstone'] } },
    contents: { [note.id]: 'body #Inkstone' },
    tags: [
      { id: 't-inkstone', name: 'Inkstone', color: null, count: 1, createdAt: 1 },
      { id: 't-demo', name: 'Demo', color: null, count: 1, createdAt: 1 },
    ],
  })
  useNotes.getState().editContent(note.id, 'body #DEMO')
  vi.advanceTimersByTime(200)
  const tags = useNotes.getState().tags
  expect(tags.find((item) => item.id === 't-inkstone')!.count).toBe(0)
  expect(tags.find((item) => item.id === 't-demo')!.count).toBe(2)
})

it('leaves the counts untouched while editing a note that the archive excludes', () => {
  useNotes.setState({
    notes: { [note.id]: { ...note, isArchived: true, tags: ['demo'] } },
    contents: { [note.id]: 'body #demo' },
    tags: [{ id: 't-demo', name: 'demo', color: null, count: 5, createdAt: 1 }],
  })
  useNotes.getState().editContent(note.id, 'body')
  vi.advanceTimersByTime(200)
  expect(useNotes.getState().notes[note.id].tags).toEqual([])
  expect(useNotes.getState().tags[0].count).toBe(5)
})

it('derives one summary without replacing another note object', () => {
  const other = { ...note, id: 'note-other', title: 'Other' }
  useNotes.setState({
    notes: { [note.id]: note, [other.id]: other },
    contents: { [note.id]: 'old' },
    tags: [{ id: 't-demo', name: 'demo', color: null, count: 1, createdAt: 1 }],
  })
  let notifications = 0
  const unsubscribe = useNotes.subscribe((state) => {
    if (state.notes[other.id] !== other) notifications += 1
  })
  useNotes.getState().editContent(note.id, '# Heading\nalpha #demo body')
  vi.advanceTimersByTime(80)
  unsubscribe()

  expect(useNotes.getState().notes[note.id].excerpt).toBe('alpha #demo body')
  expect(useNotes.getState().notes[other.id]).toBe(other)
  expect(Object.values(useNotes.getState().notes)).toHaveLength(2)
  expect(notifications).toBe(0)
})

it('defers summary derivation longer for a large body', () => {
  useNotes.setState({
    notes: { [note.id]: { ...note, tags: [] } },
    contents: { [note.id]: 'seed' },
    tags: [],
  })
  const big = `${'word '.repeat(13_000)}#bigtag`

  useNotes.getState().editContent(note.id, big)
  vi.advanceTimersByTime(100)
  expect(useNotes.getState().notes[note.id].tags).toEqual([])

  vi.advanceTimersByTime(120)
  expect(useNotes.getState().notes[note.id].tags).toContain('bigtag')
})

it('keeps dirty tag removals reflected when a sync refreshes tag counts', () => {
  useNotes.setState({
    notes: { [note.id]: { ...note, tags: ['demo'] } },
    contents: { [note.id]: 'body #demo' },
    tags: [{ id: 't-demo', name: 'demo', color: null, count: 1, createdAt: 1 }],
  })
  useNotes.getState().editContent(note.id, 'body')
  vi.advanceTimersByTime(80)
  expect(useNotes.getState().tags[0].count).toBe(0)

  const remote = { ...note, rev: 2, tags: ['demo'] }
  const payload = { ...sync(remote), facetsFull: true, tags: [{ id: 't-demo', name: 'demo', color: null, count: 1, createdAt: 1 }] }
  useNotes.getState().applySync(payload)
  useNotes.getState().applySync(payload)

  expect(useNotes.getState().notes[note.id].tags).toEqual([])
  expect(useNotes.getState().tags[0].count).toBe(0)
})

it('overlays every dirty note when a full tag count arrives', () => {
  const other = { ...note, id: 'note-other', title: 'Other', tags: ['demo'] }
  useNotes.setState({
    notes: { [note.id]: { ...note, tags: ['demo'] }, [other.id]: other },
    contents: { [note.id]: 'body #demo', [other.id]: 'body #demo' },
    tags: [{ id: 't-demo', name: 'demo', color: null, count: 2, createdAt: 1 }],
  })
  useNotes.getState().editContent(note.id, 'body')
  useNotes.getState().editContent(other.id, 'body')
  vi.advanceTimersByTime(80)
  expect(useNotes.getState().tags[0].count).toBe(0)

  const remote = { ...note, rev: 2, tags: ['demo'] }
  useNotes.getState().applySync({
    ...sync(remote),
    facetsFull: true,
    tags: [{ id: 't-demo', name: 'demo', color: null, count: 2, createdAt: 1 }],
  })

  expect(useNotes.getState().tags[0].count).toBe(0)
})

it('takes the linked text the server wrote back into the note it belongs to', async () => {
  withPristineNote('see Example now')
  mocks.linkMention.mockResolvedValue({
    status: 'linked',
    note: { ...note, id: PRISTINE, rev: 2, content: 'see [[Example]] now', excerpt: 'see Example now', updatedAt: 5 },
  })
  expect(await useNotes.getState().linkMention('01targetnote', PRISTINE)).toBe('linked')
  expect(mocks.linkMention).toHaveBeenCalledWith('01targetnote', PRISTINE)
  expect(useNotes.getState().contents[PRISTINE]).toBe('see [[Example]] now')
  expect(useNotes.getState().notes[PRISTINE].rev).toBe(2)
})

it('reports a gone mention without rewriting the note', async () => {
  withPristineNote('see Example now')
  mocks.linkMention.mockResolvedValue({ status: 'no-mention' })
  expect(await useNotes.getState().linkMention('01targetnote', PRISTINE)).toBe('none')
  expect(useNotes.getState().contents[PRISTINE]).toBe('see Example now')
  expect(useNotes.getState().notes[PRISTINE].rev).toBe(1)
})

it('waits for a write still travelling on that note instead of linking over it', async () => {
  withPristineNote('see Example now')
  const realFlush = useNotes.getState().flush
  useNotes.setState({ flush: async () => {} })
  mocks.queue.push({ id: 'w1', clientId: 'c', writeId: 'w1', entity: 'note', entityId: PRISTINE, payload: {}, attempts: 0, createdAt: 1 })
  expect(await useNotes.getState().linkMention('01targetnote', PRISTINE)).toBe('error')
  expect(mocks.linkMention).not.toHaveBeenCalled()
  expect(useNotes.getState().contents[PRISTINE]).toBe('see Example now')
  useNotes.setState({ flush: realFlush })
})

it('leaves the note untouched when the link request cannot be made', async () => {
  withPristineNote('see Example now')
  mocks.linkMention.mockRejectedValue(new ApiError(500, 'internal', 'boom'))
  expect(await useNotes.getState().linkMention('01targetnote', PRISTINE)).toBe('error')
  expect(useNotes.getState().contents[PRISTINE]).toBe('see Example now')
  expect(useNotes.getState().notes[PRISTINE].rev).toBe(1)
})

describe('optimistic note writes when flushing dirty text throws', () => {
  async function withFailingFlush<T>(run: () => Promise<T>): Promise<T> {
    const realFlush = useNotes.getState().flush
    useNotes.setState({ flush: vi.fn().mockRejectedValueOnce(new Error('flush failed')) })
    try {
      return await run()
    } finally {
      useNotes.setState({ flush: realFlush })
    }
  }

  it('restores a deleted note and reports the failure', async () => {
    const originalToast = useUi.getState().toast
    const toast = vi.fn()
    useUi.setState({ toast })

    await withFailingFlush(() => useNotes.getState().deleteNote(note.id))

    expect(useNotes.getState().notes[note.id]).toMatchObject({ id: note.id, deletedAt: null })
    expect(toast).toHaveBeenCalledTimes(1)
    useUi.setState({ toast: originalToast })
  })

  it('keeps a purged note when the flush throws', async () => {
    await withFailingFlush(() => useNotes.getState().purgeNote(note.id))

    expect(useNotes.getState().notes[note.id]).toBeDefined()
    expect(useNotes.getState().contents[note.id]).toBe('old')
  })

  it('keeps the previous body when restoring a version cannot flush', async () => {
    const restored = await withFailingFlush(() =>
      useNotes.getState().restoreVersion(note.id, 'v1', 'version body', 'Version'))

    expect(restored).toBe(false)
    expect(useNotes.getState().contents[note.id]).toBe('old')
    expect(useNotes.getState().notes[note.id].excerpt).toBe('old')
  })

  it('answers linkMention and editRemoteContent with a failure instead of rejecting', async () => {
    await expect(withFailingFlush(() => useNotes.getState().linkMention('01targetnote', note.id))).resolves.toBe('error')
    await expect(withFailingFlush(() => useNotes.getState().editRemoteContent(note.id, (text) => `${text}!`))).resolves.toMatchObject({ status: 'error' })
  })
})

describe('emptyTrash', () => {
  it('keeps calling the server with the frozen cutoff and cursor until no more trash remains', async () => {
    const trashed = { ...note, id: '01trashednote', deletedAt: 5 }
    useNotes.setState({ notes: { [trashed.id]: trashed }, contents: { [trashed.id]: 'old' } })
    mocks.emptyTrash
      .mockResolvedValueOnce({ purged: 500, purgedIds: [], hasMore: true, cursor: 'c1', cutoff: 777, remaining: 12 })
      .mockResolvedValueOnce({ purged: 1, purgedIds: [trashed.id], hasMore: false, cursor: null, cutoff: 777, remaining: 0 })

    const total = await useNotes.getState().emptyTrash()

    expect(total).toBe(501)
    expect(mocks.emptyTrash).toHaveBeenCalledTimes(2)
    expect(mocks.emptyTrash).toHaveBeenNthCalledWith(1, { maxBatches: 10 })
    expect(mocks.emptyTrash).toHaveBeenNthCalledWith(2, { maxBatches: 10, cutoff: 777, cursor: 'c1' })
    expect(useNotes.getState().notes[trashed.id]).toBeUndefined()
  })

  it('restores only the unconfirmed snapshots when a follow-up request fails', async () => {
    const gone = { ...note, id: '01trashedgone', deletedAt: 5 }
    const left = { ...note, id: '01trashedleft', deletedAt: 6 }
    useNotes.setState({ notes: { [gone.id]: gone, [left.id]: left }, contents: { [gone.id]: 'a', [left.id]: 'old' } })
    mocks.emptyTrash
      .mockResolvedValueOnce({ purged: 1, purgedIds: [gone.id], hasMore: true, cursor: 'c1', cutoff: 777, remaining: 1 })
      .mockRejectedValueOnce(new ApiError(500, 'internal', 'boom'))

    const total = await useNotes.getState().emptyTrash()

    expect(total).toBeNull()
    expect(useNotes.getState().notes[gone.id]).toBeUndefined()
    expect(useNotes.getState().contents[gone.id]).toBeUndefined()
    expect(useNotes.getState().notes[left.id]).toBeDefined()
    expect(useNotes.getState().contents[left.id]).toBe('old')
  })
})

describe('editRemoteContent', () => {
  const quietWarn = () => vi.spyOn(console, 'warn').mockImplementation(() => undefined)

  it('writes a note the store has never held a body for', async () => {
    useNotes.setState({ contents: {} })
    mocks.get.mockResolvedValue({ ...note, rev: 4, content: 'a\nb' })
    mocks.patch.mockResolvedValue({ ...note, rev: 5, content: 'a\nB', excerpt: 'a B' })
    expect(await useNotes.getState().editRemoteContent(note.id, (text) => text.toUpperCase())).toEqual({ status: 'written' })
    expect(mocks.get).toHaveBeenCalledWith(note.id)
    expect(mocks.patch).toHaveBeenCalledWith(note.id, { rev: 4, content: 'A\nB' })
    expect(useNotes.getState().contents[note.id]).toBe('a\nB')
    expect(useNotes.getState().notes[note.id].rev).toBe(5)
  })

  it('refuses without sending anything when the transform says the line moved', async () => {
    mocks.get.mockResolvedValue({ ...note, rev: 2, content: 'somebody else' })
    expect(await useNotes.getState().editRemoteContent(note.id, () => null)).toEqual({ status: 'conflict' })
    expect(mocks.patch).not.toHaveBeenCalled()
    expect(useNotes.getState().contents[note.id]).toBe('old')
  })

  it('sends nothing when the transform produces the same text', async () => {
    mocks.get.mockResolvedValue({ ...note, rev: 2, content: 'old' })
    expect(await useNotes.getState().editRemoteContent(note.id, (text) => text)).toEqual({ status: 'written' })
    expect(mocks.patch).not.toHaveBeenCalled()
  })

  it('reports an offline device without touching the network', async () => {
    useNotes.setState({ online: false })
    expect(await useNotes.getState().editRemoteContent(note.id, (text) => `${text}!`)).toEqual({ status: 'offline' })
    expect(mocks.get).not.toHaveBeenCalled()
    expect(mocks.patch).not.toHaveBeenCalled()
  })

  it('names a note the server no longer has as missing and carries the server copy on conflict', async () => {
    mocks.get.mockRejectedValueOnce(new ApiError(404, 'not_found', 'gone'))
    expect(await useNotes.getState().editRemoteContent(note.id, (text) => `${text}!`)).toEqual({ status: 'missing' })
    const server = { ...note, rev: 3, content: 'edited elsewhere' }
    mocks.get.mockRejectedValueOnce(new ApiError(409, 'conflict', 'conflict', { server }))
    expect(await useNotes.getState().editRemoteContent(note.id, (text) => `${text}!`))
      .toEqual({ status: 'conflict', server })
    mocks.get.mockResolvedValue({ ...note, rev: 2, content: 'old' })
    mocks.patch.mockRejectedValueOnce(new ApiError(409, 'conflict', 'conflict', { server }))
    expect(await useNotes.getState().editRemoteContent(note.id, (text) => `${text}!`))
      .toEqual({ status: 'conflict', server })
  })

  it('keeps a server failure distinct from a deleted note', async () => {
    const warn = quietWarn()
    try {
      mocks.get.mockRejectedValueOnce(new ApiError(500, 'internal', 'boom'))
      expect(await useNotes.getState().editRemoteContent(note.id, (text) => `${text}!`))
        .toEqual({ status: 'error', message: 'boom' })
      mocks.get.mockResolvedValue({ ...note, rev: 2, content: 'old' })
      mocks.patch.mockRejectedValueOnce(new ApiError(500, 'internal', 'save failed'))
      expect(await useNotes.getState().editRemoteContent(note.id, (text) => `${text}!`))
        .toEqual({ status: 'error', message: 'save failed' })
    } finally {
      warn.mockRestore()
    }
  })

  it('reports an offline read as offline rather than as a missing note', async () => {
    mocks.get.mockRejectedValueOnce(new ApiError(0, 'offline', 'The request did not reach the server'))
    expect(await useNotes.getState().editRemoteContent(note.id, (text) => `${text}!`)).toEqual({ status: 'offline' })
  })

  it('flushes what the editor still holds before reading the server copy', async () => {
    useNotes.getState().editContent(note.id, 'typed locally')
    mocks.get.mockResolvedValue({ ...note, rev: 2, content: 'typed locally' })
    mocks.patch.mockResolvedValue({ ...note, rev: 3, content: 'typed locally!', excerpt: 'typed locally!' })
    expect(await useNotes.getState().editRemoteContent(note.id, (text) => `${text}!`)).toEqual({ status: 'written' })
    expect(mocks.patch).toHaveBeenCalledWith(note.id, { rev: 2, content: 'typed locally!' })
    expect(mocks.get).toHaveBeenCalled()
  })
})

describe('the note a [[name]] resolves to', () => {
  const twin = (id: string, updatedAt: number, deletedAt: number | null = null): Note => ({
    ...note, id, title: 'Standup', updatedAt, deletedAt,
  })

  function library(members: Note[]): void {
    useNotes.setState({ notes: Object.fromEntries(members.map((item) => [item.id, item])) })
  }

  it('takes the copy that was touched last, whichever order the library arrived in', () => {
    const older = twin('01older', 100)
    const newer = twin('02newer', 200)
    for (const order of [[older, newer], [newer, older]]) {
      library(order)
      expect(findNoteByTitle('Standup')?.id, 'the address cannot depend on how the rows were fetched').toBe('02newer')
    }
  })

  it('settles a same-instant pair by id', () => {
    const first = twin('01first', 150)
    const second = twin('02second', 150)
    for (const order of [[first, second], [second, first]]) {
      library(order)
      expect(findNoteByTitle('Standup')?.id).toBe('01first')
    }
  })

  it('will not resolve into a deleted copy, even the newest one', () => {
    library([twin('01kept', 100), twin('02gone', 200, 250)])
    expect(findNoteByTitle('Standup')?.id).toBe('01kept')
  })

  it('reads a link the way it is written: any case, any padding, one space', () => {
    useNotes.setState({ notes: { '01spaced': { ...note, id: '01spaced', title: 'Stand  Up' } } })
    expect(findNoteByTitle('  stand  up ')?.id).toBe('01spaced')
    expect(findNoteByTitle('Standup'), 'a different name is still a different name').toBeUndefined()
  })
})

// Last in this file on purpose: it leaves a 1.9 MB dirty body in the module's write-ahead state,
// which is the thing it is asserting about and would distort any case that runs after it.
it('warns as soon as a typed body passes the save ceiling', () => {
  const id = '01oversizedbodynote'
  useNotes.setState((state) => ({
    notes: { ...state.notes, [id]: { ...note, id, content: 'start', excerpt: 'start' } },
    contents: { ...state.contents, [id]: 'start' },
  }))
  useUi.setState({ toasts: [] })
  useNotes.getState().editContent(id, 'x'.repeat(LIMITS.contentMaxBytes + 1))
  const warning = useUi.getState().toasts.find((entry) => entry.tone === 'danger')
  expect(warning?.title).toBe(t('notes.content_too_large'))
})
it('warns once when a rename lands on a title another note already has', () => {
  useNotes.setState((state) => ({
    notes: { ...state.notes, [PRISTINE]: { ...note, id: PRISTINE, title: 'Draft', content: 'body', excerpt: 'body' } },
    contents: { ...state.contents, [PRISTINE]: 'body' },
  }))
  useUi.setState({ toasts: [] })
  useNotes.getState().editTitle(PRISTINE, 'Example')
  useNotes.getState().editTitle(PRISTINE, 'Example')
  const warnings = useUi.getState().toasts.filter((entry) => entry.title === t('notes.duplicate_title'))
  expect(warnings).toHaveLength(1)
})