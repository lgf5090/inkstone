import { Hono } from 'hono'

import { LIMITS } from '@shared/constants'
import { parseNoteLockNote } from '@shared/crypto'
import { countText, deriveExcerpt, frontMatterTitleOf, normalizeLinkKey } from '@shared/markdown-utils'
import { duplicateNoteTitle, utf8ByteLength } from '@shared/text-utils'
import type { CreateNoteBody, ListNotesResponse, MergeNotesBody,  PatchNoteBody, SortKey, SortOrder, ViewKind } from '@shared/types'
import type { AppBindings } from '../env'
import { toNote, toNoteSummary, type NoteRow } from '../db/rows'
import { assertNoteQuota } from '../db/quota'
import { rebuildDerivedFields, pruneOrphanTags } from '../db/writes'
import { findLinkedBacklinks, findUnlinkedMentions, linkMentionInNote, rewriteInboundWikiLinks, type NotePatchColumns, type NoteWriteResult } from '../notes/store'
import { acquireLease } from '../lib/lease'
import { assertAttemptBudget, consumeAttemptBudget } from '../lib/throttle'
import { sha256Hex } from '../lib/encoding'
import { ApiError } from '../lib/errors'
import { isValidId, newId } from '../lib/id'
import { broadcastCursor, scheduleFtsDrain } from '../lib/notify'
import { assertContentSize, clampInt, JSON_BODY_LIMITS, readJson, readOptionalJson } from '../lib/request'
import { requireAuth } from '../middleware/auth'
import { scheduleAiDrainForNote } from '../mcp/ai-search'

import { loadNoteTitleSyncSettings, syncedContentForTitle, syncedTitleAfterContentChange } from '../notes/note-title-sync'
import { consumeNoteWriteBudget, type NoteWriteBucket } from '../notes/note-rate-limit'
import { createNoteWebhook, deleteNoteWebhook, listNoteWebhooks, regenerateNoteWebhookSecret, updateNoteWebhook } from '../notes/webhooks'
import { extractNoteRoute, mergeIntoNewRoute } from './notes-composer'
import { notesBookmarksRoutes } from './notes-bookmarks'
import { notesViewsRoutes } from './notes-views'
import { encodeNotesListCursor, loadNote, loadNoteRow, parseNotesListCursor, resolveFolderId, resolveNoteTitle, restoredVersionTitle, store, syncBlogForNote } from './notes-route-support'
export { encodeNotesListCursor, parseNotesListCursor, resolveNoteTitle, restoredVersionTitle } from './notes-route-support'

/**
 * The link and trash panels' shared SQL helpers, kept addressable from this module because
 * `lib/rewrite-drain.ts` and the backlink tests reach them through the notes route.
 */
export const notesRoutes = new Hono<AppBindings>()

notesRoutes.use('*', requireAuth)

notesRoutes.use('*', async (c, next) => {
  const method = c.req.method
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return next()
  const path = c.req.path
  const bucket: NoteWriteBucket = path.endsWith('/trash/empty')
    ? 'trash-empty'
    : /\/webhooks(?:\/|$)/.test(path)
      ? 'webhook'
      : 'write'
  await consumeNoteWriteBudget(c.env.DB, c.get('userId'), bucket)
  return next()
})

notesRoutes.route('/', notesBookmarksRoutes)
notesRoutes.route('/', notesViewsRoutes)

const SNAPSHOT_DIFF_THRESHOLD = 400

const NOTE_VIEWS = new Set<ViewKind>(['all', 'recent', 'starred', 'pinned', 'unfiled', 'untagged', 'archived', 'trash', 'folder', 'tag'])
const NOTE_SORTS = new Set<SortKey>(['updated', 'created', 'title'])
/** Ids per dependent-table delete when emptying the trash. */
const TRASH_EMPTY_BATCH = 500
/** Bounded work per empty-trash request so a huge trash cannot exhaust a Worker's statement budget. */
const TRASH_EMPTY_DEFAULT_BATCHES = 4
const TRASH_EMPTY_MAX_BATCHES = 10

notesRoutes.get('/', async (c) => {
  const requestedView = c.req.query('view') as ViewKind | undefined
  const requestedSort = c.req.query('sort') as SortKey | undefined
  const view = requestedView && NOTE_VIEWS.has(requestedView) ? requestedView : 'all'
  const sort = requestedSort && NOTE_SORTS.has(requestedSort) ? requestedSort : 'updated'
  const order: SortOrder = c.req.query('order') === 'asc' ? 'asc' : 'desc'
  const limit = clampInt(c.req.query('limit'), 1, 1000, 500)
  const cursor = parseNotesListCursor(c.req.query('cursor'), view, sort, order)

  const folderId = view === 'folder' ? c.req.query('folderId') : undefined
  if (view === 'folder' && !folderId) throw ApiError.badRequest('Missing folderId')

  const excludeTags = [...new Set(new URL(c.req.url).searchParams.getAll('excludeTag'))]
    .map((value) => value.trim())
    .filter(Boolean)
    .slice(0, LIMITS.tagFilterMax)

  let tags: string[] | undefined
  if (view === 'tag') {
    tags = [...new Set(new URL(c.req.url).searchParams.getAll('tag'))]
      .map((value) => value.trim())
      .filter(Boolean)
      .slice(0, LIMITS.tagFilterMax)
    if (!tags.length) throw ApiError.badRequest('Missing tag')
  }

  // The store returns one row past the page so the route can decide `nextCursor` from the row it
  // would have dropped, and keeps the total only when a fresh count was worth the scan.
  const { rows, total } = await store(c).list({ view, sort, order, limit, cursor, folderId, tags, excludeTags })

  const pageRows = rows.slice(0, limit)
  const notes = pageRows.map(toNoteSummary)
  const body: ListNotesResponse = {
    notes,
    total,
    nextCursor: rows.length > limit && pageRows.length
      ? encodeNotesListCursor(pageRows[pageRows.length - 1]!, view, sort, order)
      : null,
  }
  return c.json(body)
})

notesRoutes.post('/trash/empty', async (c) => {
  const userId = c.get('userId')
  const s = store(c)
  const body = await readOptionalJson<{ maxBatches?: unknown; cutoff?: unknown; cursor?: unknown }>(c, JSON_BODY_LIMITS.small, {})
  if (body.maxBatches !== undefined && (typeof body.maxBatches !== 'number' || !Number.isFinite(body.maxBatches))) {
    throw ApiError.badRequest('maxBatches must be a number')
  }
  if (body.cutoff !== undefined && (typeof body.cutoff !== 'number' || !Number.isFinite(body.cutoff) || body.cutoff <= 0)) {
    throw ApiError.badRequest('cutoff must be a positive timestamp')
  }
  if (body.cursor !== undefined && (typeof body.cursor !== 'string' || body.cursor.length > 64 || (body.cursor !== '' && !/^[A-Za-z0-9._:-]+$/.test(body.cursor)))) {
    throw ApiError.badRequest('cursor is not valid')
  }
  const maxBatches = body.maxBatches === undefined
    ? TRASH_EMPTY_DEFAULT_BATCHES
    : Math.min(TRASH_EMPTY_MAX_BATCHES, Math.max(1, Math.trunc(body.maxBatches as number)))
  // Freeze the empty-trash scope on the first request: a note deleted after this cutoff stays in
  // the trash even if it lands while the client is still paging through earlier batches.
  const cutoff = body.cutoff === undefined ? Date.now() : Math.trunc(body.cutoff as number)
  let purged = 0
  let deletionCursor: number | undefined
  const purgedIds: string[] = []

  // One statement per dependent table, over 500 ids at a time. The old shape inlined the same
  // unbounded `SELECT id FROM notes WHERE deleted_at IS NOT NULL` into 8 statements, so a 20k
  // note trash walked 8×20k rows inside a single D1 request and hit its CPU ceiling. Each request
  // also caps the number of batches and reports whether more trash remains, so the client can
  // come back for the rest instead of one Worker call running out of budget halfway through.
  let cursor = typeof body.cursor === 'string' ? body.cursor : ''
  let batches = 0
  let exhausted = false
  for (; batches < maxBatches; batches++) {
    const ids = await s.trashedNoteIdsAfter(cursor, TRASH_EMPTY_BATCH, cutoff)
    if (!ids.length) { exhausted = true; break }
    cursor = ids[ids.length - 1]!
    const batchResults = await s.purgeTrashed(ids, Date.now())
    const confirmed = (batchResults.at(-2)?.results ?? []) as Array<{ id?: unknown }>
    for (const row of confirmed) {
      if (typeof row.id === 'string') purgedIds.push(row.id)
    }
    purged += batchResults.at(-1)?.meta.changes ?? 0
    if (ids.length < TRASH_EMPTY_BATCH) { exhausted = true; break }
  }
  const hasMore = !exhausted && cursor !== '' && (await s.trashedNoteIdsAfter(cursor, 1, cutoff)).length > 0
  const remaining = await s.trashedNoteCountUpTo(cutoff)
  if (purged) {
    deletionCursor = await s.latestChangeSeq()
    scheduleFtsDrain(c)
  }
  await pruneOrphanTags(c.env.DB, userId)
  await broadcastCursor(c, deletionCursor)
  return c.json({ purged, purgedIds, hasMore, cursor: hasMore ? cursor : null, cutoff, remaining })
})

notesRoutes.get('/webhooks', async (c) => c.json({ webhooks: await listNoteWebhooks(c.env.DB, c.get('userId')) }))

notesRoutes.post('/webhooks', async (c) => {
  const body = await readJson<Record<string, unknown>>(c, JSON_BODY_LIMITS.small)
  const result = await createNoteWebhook(c.env, c.get('userId'), body)
  return c.json(result, 201)
})

notesRoutes.patch('/webhooks/:id', async (c) => {
  const id = c.req.param('id')
  if (!isValidId(id)) throw ApiError.badRequest('Webhook id is not valid')
  const body = await readJson<Record<string, unknown>>(c, JSON_BODY_LIMITS.small)
  const webhook = await updateNoteWebhook(c.env.DB, c.get('userId'), id, body)
  if (!webhook) throw ApiError.notFound('Webhook not found')
  return c.json({ webhook })
})

notesRoutes.delete('/webhooks/:id', async (c) => {
  const id = c.req.param('id')
  if (!isValidId(id)) throw ApiError.badRequest('Webhook id is not valid')
  if (!await deleteNoteWebhook(c.env.DB, c.get('userId'), id)) throw ApiError.notFound('Webhook not found')
  return c.json({ ok: true })
})

notesRoutes.post('/webhooks/:id/secret', async (c) => {
  const id = c.req.param('id')
  if (!isValidId(id)) throw ApiError.badRequest('Webhook id is not valid')
  const result = await regenerateNoteWebhookSecret(c.env, c.get('userId'), id)
  if (!result) throw ApiError.notFound('Webhook not found')
  return c.json(result)
})

notesRoutes.get('/property-table', async (c) => {
  const cursor = (c.req.query('cursor') ?? '').trim()
  if (cursor && !isValidId(cursor)) throw ApiError.badRequest('cursor must be a valid note id')
  const query = (c.req.query('q') ?? '').trim().slice(0, 200)
  const limit = clampInt(c.req.query('limit'), 20, 100, 50)
  return c.json(await store(c).propertyTablePage(cursor, limit, query))
})

notesRoutes.get('/:id', async (c) => {
  return c.json(await loadNote(store(c), c.req.param('id')))
})

notesRoutes.post('/extract', extractNoteRoute)

notesRoutes.post('/', async (c) => {
  const userId = c.get('userId')
  const body = await readJson<CreateNoteBody>(c, JSON_BODY_LIMITS.note)

  if (body.content !== undefined && typeof body.content !== 'string') {
    throw ApiError.badRequest('content must be a string')
  }
  if (body.title !== undefined && typeof body.title !== 'string') {
    throw ApiError.badRequest('title must be a string')
  }
  if (body.folderId !== undefined && body.folderId !== null && typeof body.folderId !== 'string') {
    throw ApiError.badRequest('folderId must be a string or null')
  }
  if (body.isStarred !== undefined && typeof body.isStarred !== 'boolean') {
    throw ApiError.badRequest('isStarred must be a boolean')
  }
  if (body.isPinned !== undefined && typeof body.isPinned !== 'boolean') {
    throw ApiError.badRequest('isPinned must be a boolean')
  }
  if (body.id !== undefined && !isValidId(body.id)) {
    throw ApiError.badRequest('id must be a valid note id')
  }
  let content = typeof body.content === 'string' ? body.content : ''
  const now = Date.now()
  const title = resolveNoteTitle(body.title ?? frontMatterTitleOf(content))
  if (title && content.startsWith('---')) {
    const settings = await loadNoteTitleSyncSettings(c.env.DB, userId)
    content = syncedContentForTitle(content, title, settings) ?? content
  }
  assertContentSize(content)

  const id = body.id ?? newId()
  if (body.id) {
    // A client-supplied id makes the create idempotent: the account's own note answers with 200,
    // another account's with 409, and only an unclaimed id is inserted.
    const s = store(c)
    const existing = await s.noteRow(id)
    if (existing) return c.json(toNote(existing))
    if (await s.idTakenByAnyone(id)) throw ApiError.conflict('This note id is already in use')
  }
  const excerpt = deriveExcerpt(content)
  const { words, chars } = countText(content)
  // The quota read rides along with hashing instead of adding a serial round trip.
  const [hash] = await Promise.all([sha256Hex(content), assertNoteQuota(c.env.DB, userId)])
  const folderId = await resolveFolderId(c, body.folderId ?? null)

  const { row, changeSeq, created } = await store(c).create({
    id,
    folderId,
    title,
    content,
    excerpt,
    words,
    chars,
    isStarred: Boolean(body.isStarred),
    isPinned: Boolean(body.isPinned),
    contentHash: hash,
    now,
  })
  if (!row) throw ApiError.conflict('This note id is already in use')
  await broadcastCursor(c, changeSeq)
  if (created) {
    scheduleFtsDrain(c)
    scheduleAiDrainForNote(c, userId)
  }
  const note = toNote(row)
  await syncBlogForNote(c, row)
  return c.json(note, created ? 201 : 200)
})

notesRoutes.patch('/:id', async (c) => {
  const userId = c.get('userId')
  const id = c.req.param('id')
  const { ftsEnabled } = c.get('database')
  const body = await readJson<PatchNoteBody>(c, JSON_BODY_LIMITS.note)

  const s = store(c)
  // A patch that touches neither body nor title nor lock state only moves metadata columns; it
  // never needs the note body, so it reads a body-less row and answers with the summary shape.
  const metadataOnly = body.content === undefined && body.title === undefined && body.isEncrypted === undefined
  const wantsFull = c.req.query('full') === '1' || c.req.header('X-Note-Response') === 'full'
  const respond = async (next: NoteRow) =>
    c.json(metadataOnly && !wantsFull ? toNoteSummary(next) : metadataOnly ? await loadNote(s, id) : toNote(next))
  const row = metadataOnly ? await s.noteMetaRow(id) : await s.noteRow(id)
  if (!row) {
    throw ApiError.notFound('Note not found', { deletionCursor: await s.latestDeletionSeq(id) })
  }
  if (row.deleted_at !== null) {
    throw ApiError.notFound('The note does not exist or is in the trash', { deletionCursor: await s.latestDeletionSeq(id) })
  }

  if (!Number.isInteger(body.rev) || body.rev < 1) {
    throw ApiError.badRequest('rev must be a positive integer')
  }
  if (body.rev !== row.rev) {
    // A metadata patch carries no body, so the client only needs the newer revision and summary to
    // retry. Clients ask for that with `conflictBody=summary`; anything carrying a body still gets
    // the full server copy because the conflict flow saves it as a side-by-side copy.
    const summaryOnly = c.req.query('conflictBody') === 'summary' && body.content === undefined
    // A body-less read cannot supply the full copy a legacy conflict flow asks for, so that branch
    // pays one full read; the summary branch (what current clients request) stays body-less.
    const server = summaryOnly ? toNoteSummary(row) : metadataOnly ? await loadNote(s, id) : toNote(row)
    throw ApiError.conflict('This note was modified elsewhere', { server })
  }
  if (body.content !== undefined && typeof body.content !== 'string') {
    throw ApiError.badRequest('content must be a string')
  }
  if (body.title !== undefined && typeof body.title !== 'string') {
    throw ApiError.badRequest('title must be a string')
  }
  if (body.folderId !== undefined && body.folderId !== null && typeof body.folderId !== 'string') {
    throw ApiError.badRequest('folderId must be a string or null')
  }
  for (const [key, value] of [
    ['isPinned', body.isPinned],
    ['isStarred', body.isStarred],
    ['isArchived', body.isArchived],
    ['isEncrypted', body.isEncrypted],
    ['quiet', body.quiet],
    ['preserveVersion', body.preserveVersion],
  ] as const) {
    if (value !== undefined && typeof value !== 'boolean') {
      throw ApiError.badRequest(`${key} must be a boolean`)
    }
  }

  // A lock (or the client opening one) always ships both fields: half a note cannot be encrypted,
  // and a body left behind in plaintext is exactly the leak this feature exists to prevent.
  const sealing = body.isEncrypted === true
  const opening = body.isEncrypted === false
  if ((sealing || opening) && (typeof body.title !== 'string' || typeof body.content !== 'string')) {
    throw ApiError.badRequest('A lock change must carry both title and content')
  }
  if (sealing) {
    // The envelope adds base64 and authentication-tag overhead, so the plaintext ceiling no longer describes it.
    if (utf8ByteLength(body.content!) > LIMITS.contentMaxBytes || utf8ByteLength(body.title!) > LIMITS.noteLockTitleMaxBytes) {
      throw ApiError.tooLarge('Encrypted note content or title exceeds the limit')
    }
    try {
      parseNoteLockNote({ title: body.title!, content: body.content! })
    } catch {
      throw ApiError.badRequest('A lock must carry matching, valid sealed envelopes')
    }
  }
  if (opening) assertContentSize(body.content!)
  if (row.is_encrypted === 1 && !sealing && !opening && (body.title !== undefined || body.content !== undefined)) {
    // Metadata edits (pin, star, archive, folder) stay allowed; text edits do not, because the
    // server cannot re-seal what it cannot read. The client has to unlock first.
    throw ApiError.conflict('This note is locked; unlock it before editing its text', { server: toNote(row) })
  }

  const now = Math.max(Date.now(), row.updated_at + 1)
  const columns: NotePatchColumns = {}
  let contentChanged = false
  let titleChanged = false
  let newTitle = row.title
  let newContent = row.content
  let newHash = row.content_hash
  if (sealing || opening) {
    const nextTitle = sealing ? body.title! : resolveNoteTitle(body.title, '')
    const nextContent = body.content!
    const hash = await sha256Hex(nextContent)
    if (nextTitle !== row.title || nextContent !== row.content || (row.is_encrypted === 1) !== sealing) {
      contentChanged = nextContent !== row.content
      titleChanged = nextTitle !== row.title
      newTitle = nextTitle
      newContent = nextContent
      newHash = hash
      columns.title = nextTitle
      columns.content = nextContent
      columns.content_hash = hash
      // A sealed title is ciphertext, not a name to link to or match by title key.
      columns.title_key = sealing ? '' : normalizeLinkKey(nextTitle)
      columns.is_encrypted = sealing ? 1 : 0
      if (sealing) {
        columns.excerpt = ''
        columns.word_count = 0
        columns.char_count = 0
      } else {
        const { words, chars } = countText(nextContent)
        columns.excerpt = deriveExcerpt(nextContent)
        columns.word_count = words
        columns.char_count = chars
      }
    }
  } else if (!metadataOnly) {
    let resolvedTitle = resolveNoteTitle(body.title, row.title)
    const settings = await loadNoteTitleSyncSettings(c.env.DB, userId)
    let candidateContent = row.content
    let candidateHash = row.content_hash
    let textChanged = false
    if (typeof body.content === 'string' && body.content !== row.content) {
      assertContentSize(body.content)
      candidateContent = body.content
      candidateHash = await sha256Hex(body.content)
      textChanged = candidateHash !== row.content_hash
    }
    if (textChanged && body.title === undefined) {
      const declared = syncedTitleAfterContentChange(row.content, candidateContent, settings)
      if (declared !== null) resolvedTitle = resolveNoteTitle(declared)
    }
    if (resolvedTitle !== row.title) {
      const synced = syncedContentForTitle(candidateContent, resolvedTitle, settings)
      if (synced !== null && synced !== candidateContent) {
        candidateContent = synced
        candidateHash = await sha256Hex(synced)
        textChanged = candidateHash !== row.content_hash
      }
    }
    if (textChanged) {
      contentChanged = true
      newHash = candidateHash
      newContent = candidateContent
      const { words, chars } = countText(candidateContent)
      columns.content = candidateContent
      columns.content_hash = candidateHash
      columns.excerpt = deriveExcerpt(candidateContent)
      columns.word_count = words
      columns.char_count = chars
    }
    if (resolvedTitle !== row.title) {
      newTitle = resolvedTitle
      titleChanged = true
      columns.title = newTitle
      columns.title_key = normalizeLinkKey(newTitle)
    }
  }

  if (body.folderId !== undefined && body.folderId !== row.folder_id) {
    columns.folder_id = await resolveFolderId(c, body.folderId)
  }
  if (typeof body.isPinned === 'boolean' && Number(body.isPinned) !== row.is_pinned) columns.is_pinned = body.isPinned ? 1 : 0
  if (typeof body.isStarred === 'boolean' && Number(body.isStarred) !== row.is_starred) columns.is_starred = body.isStarred ? 1 : 0
  if (typeof body.isArchived === 'boolean' && Number(body.isArchived) !== row.is_archived) columns.is_archived = body.isArchived ? 1 : 0

  if (!Object.keys(columns).length) return respond(row)

  const nextRev = row.rev + 1
  const patch = await s.patch({
    current: row,
    expectedRev: body.rev,
    columns,
    title: newTitle,
    content: newContent,
    contentHash: newHash,
    now,
    contentChanged,
    titleChanged,
    // Sealed text is not a source for tags, links or indexes; opening it resumes the ordinary
    // derivation so search and the assistant can see it again.
    derive: row.deleted_at === null && !sealing && (contentChanged || titleChanged),
    indexable: !sealing,
    sealing,
    // Sealing must not keep the old plaintext body as a version, and opening has nothing to snapshot.
    snapshot: !sealing && !opening && contentChanged && !body.quiet && row.content
      ? {
          preserve: Boolean(body.preserveVersion),
          bigChange: Math.abs(newContent.length - row.content.length) >= SNAPSHOT_DIFF_THRESHOLD,
        }
      : null,
  })
  if (!patch.applied) {
    const current = await loadNote(s, id)
    throw ApiError.conflict('This note was modified elsewhere', { server: current })
  }
  if (sealing) {
    await broadcastCursor(c, patch.changeSeq)
    return c.json(toNote(patch.next))
  }
  let rewroteInbound = false
  if (titleChanged && row.is_encrypted === 0) {
    const oldTitleTaken = patch.ambiguous && await s.hasOtherNoteWithTitle(row.title, id)
    if (!oldTitleTaken) {
      const rewrite = await rewriteInboundWikiLinks(
        c.env.DB,
        userId,
        id,
        row.title,
        newTitle,
        ftsEnabled,
      )
      if (rewrite.skipped) {
        console.warn(`Could not update ${rewrite.skipped} wiki-link source notes after renaming note ${id}`)
      }
      if (rewrite.deferred) {
        console.info(`Deferred ${rewrite.deferred} wiki-link source note rewrites for note ${id} to the background queue`)
      }
      rewroteInbound = rewrite.rewritten > 0
    } else {
      await s.retargetAmbiguousLinks({
        noteId: id,
        previousTitle: row.title,
        title: newTitle,
        nextRev,
        now,
      })
    }
  }
  await broadcastCursor(c, rewroteInbound ? undefined : patch.changeSeq)
  if (contentChanged || titleChanged) {
    scheduleFtsDrain(c)
    scheduleAiDrainForNote(c, userId)
    await syncBlogForNote(c, patch.next)
  }
  return respond(patch.next)
})

notesRoutes.delete('/:id', async (c) => {
  const id = c.req.param('id')
  const s = store(c)
  const row = await loadNoteRow(s, id)
  if (row.deleted_at !== null) throw ApiError.notFound('The note does not exist or is in the trash')
  const now = Math.max(Date.now(), row.updated_at + 1)
  const nextRev = row.rev + 1
  const { applied, changeSeq } = await s.trash({ current: row, now, nextRev })
  if (!applied) {
    throw ApiError.conflict('This note was modified elsewhere', { server: await loadNote(s, id) })
  }
  await broadcastCursor(c, changeSeq)
  scheduleFtsDrain(c)
  const note = toNote({ ...row, deleted_at: now, updated_at: now, rev: nextRev })
  await syncBlogForNote(c, { id: row.id, title: row.title, content: row.content, deleted_at: now })
  return c.json(note)
})

notesRoutes.post('/:id/restore', async (c) => {
  const userId = c.get('userId')
  const id = c.req.param('id')
  const s = store(c)
  const row = await loadNoteRow(s, id)
  if (row.deleted_at === null) throw ApiError.badRequest('The note is not in the trash')
  await assertNoteQuota(c.env.DB, userId)

  const now = Math.max(Date.now(), row.updated_at + 1)
  const nextRev = row.rev + 1
  const { applied, row: restored, changeSeq } = await s.restore({ current: row, now, nextRev })
  if (!applied) {
    throw ApiError.conflict('This note was modified elsewhere', { server: await loadNote(s, id) })
  }
  await broadcastCursor(c, changeSeq)
  scheduleFtsDrain(c)
  scheduleAiDrainForNote(c, userId)
  await syncBlogForNote(c, restored!)
  return c.json(toNote(restored!))
})

notesRoutes.delete('/:id/purge', async (c) => {
  const id = c.req.param('id')
  const s = store(c)
  const row = await loadNoteRow(s, id)
  if (row.deleted_at === null) throw ApiError.notFound('The note does not exist or is not in the trash')
  const { changeSeq, deleted } = await s.purge(row)
  if (!deleted) throw ApiError.conflict('Note state changed. Refresh and try again')
  const broadcastedCursor = await broadcastCursor(c, changeSeq)
  const deletionCursor = changeSeq
  scheduleFtsDrain(c)
  await syncBlogForNote(c, { id: row.id, title: row.title, content: row.content, deleted_at: row.deleted_at })
  return c.json({
    ok: true,
    cursor: Number.isSafeInteger(deletionCursor) ? deletionCursor! : broadcastedCursor,
  })
})

notesRoutes.post('/:id/duplicate', async (c) => {
  const userId = c.get('userId')
  const source = await loadNoteRow(store(c), c.req.param('id'))
  if (source.deleted_at !== null) throw ApiError.notFound('The note does not exist or is in the trash')
  // The copy would inherit ciphertext under a fresh id, which the server would then treat as
  // plaintext (and index). A locked note has to be opened before it can be copied.
  if (source.is_encrypted === 1) throw ApiError.conflict('This note is locked; unlock it before duplicating')
  const body = c.req.header('Content-Type')?.includes('application/json')
    ? await readJson<{ id?: string }>(c, JSON_BODY_LIMITS.small)
    : {}
  if (body.id !== undefined && !isValidId(body.id)) {
    throw ApiError.badRequest('id must be a valid note id')
  }

  const id = body.id ?? newId()
  if (body.id) {
    const existing = await store(c).noteRow(id)
    if (existing) return c.json(toNote(existing))
    if (await store(c).idTakenByAnyone(id)) throw ApiError.conflict('This note id is already in use')
  }
  const now = Date.now()
  const title = duplicateNoteTitle(source.title, LIMITS.titleMaxLength)
  const content = source.content
  // The quota read rides along with hashing instead of adding a serial round trip.
  const [hash] = await Promise.all([sha256Hex(content), assertNoteQuota(c.env.DB, userId)])

  let outcome: NoteWriteResult
  try {
    outcome = await store(c).duplicate({
      id,
      folderId: source.folder_id,
      title,
      content,
      excerpt: source.excerpt,
      words: source.word_count,
      chars: source.char_count,
      isArchived: source.is_archived,
      contentHash: hash,
      now,
    })
  } catch (error) {
    if (body.id) {
      // The batch failed on the id: answer with the note that got there first when it is this
      // account's, and with a conflict when it is somebody else's.
      const existing = await store(c).noteRow(id)
      if (existing) return c.json(toNote(existing))
      if (await store(c).idTakenByAnyone(id)) throw ApiError.conflict('This note id is already in use')
    }
    throw error
  }
  await broadcastCursor(c, outcome.changeSeq)
  scheduleFtsDrain(c)
  scheduleAiDrainForNote(c, userId)
  // The readback rides in the same batch as the insert, so a missing row is a broken invariant
  // rather than a state a client can reach.
  const note = toNote(outcome.row!)
  return c.json(note, 201)
})

notesRoutes.post('/:id/merge', async (c) => {
  const userId = c.get('userId')
  const id = c.req.param('id')
  const body = await readJson<MergeNotesBody>(c, JSON_BODY_LIMITS.note)
  if (!Number.isInteger(body.rev) || body.rev < 1)
    throw ApiError.badRequest('rev must be a positive integer')
  if (body.mode !== undefined && body.mode !== 'into-target' && body.mode !== 'into-new')
    throw ApiError.badRequest('mode must be into-target or into-new')
  if (body.keepSources !== undefined && typeof body.keepSources !== 'boolean')
    throw ApiError.badRequest('keepSources must be a boolean')
  if (!Array.isArray(body.sources) || body.sources.length < 1 || body.sources.length > LIMITS.noteMergeSourcesMax)
    throw ApiError.badRequest(`sources must contain between 1 and ${LIMITS.noteMergeSourcesMax} notes`)
  const seen = new Set<string>()
  for (const source of body.sources) {
    if (!source || !isValidId(source.id) || source.id === id || seen.has(source.id) || !Number.isInteger(source.rev) || source.rev < 1)
      throw ApiError.badRequest('sources must contain unique live note ids and positive revisions')
    seen.add(source.id)
  }
  const s = store(c)
  const target = await loadNoteRow(s, id)
  if (target.deleted_at !== null) throw ApiError.conflict('This note is in the trash')
  if (target.is_encrypted === 1) throw ApiError.conflict('This note is locked; unlock it before merging')
  if (body.rev !== target.rev) throw ApiError.conflict('This note was modified elsewhere', { server: toNote(target) })
  const sources = await Promise.all(body.sources.map((source) => loadNoteRow(s, source.id)))
  for (const [index, source] of sources.entries()) {
    if (source.deleted_at !== null) throw ApiError.conflict('A source note is in the trash')
    if (source.is_encrypted === 1) throw ApiError.conflict('A source note is locked; unlock it before merging')
    if (source.rev !== body.sources[index]!.rev)
      throw ApiError.conflict('A source note was modified elsewhere', { server: toNote(source) })
  }
  if (body.mode === 'into-new') {
    return mergeIntoNewRoute(c, { target, sources, keepSources: body.keepSources === true, now: Math.max(Date.now(), target.updated_at + 1) })
  }
  const outcome = await s.merge({ target, sources, now: Math.max(Date.now(), target.updated_at + 1) })
  if (outcome.tooLarge) throw ApiError.tooLarge('Merged note content exceeds the limit')
  if (!outcome.applied) {
    const current = await loadNoteRow(s, id)
    throw ApiError.conflict('This note was modified elsewhere', { server: current })
  }
  await broadcastCursor(c, outcome.changeSeq)
  scheduleFtsDrain(c)
  scheduleAiDrainForNote(c, userId)
  const note = toNote(outcome.row!)
  await syncBlogForNote(c, { id: note.id, title: note.title, content: note.content, deleted_at: null })
  return c.json({ note, merged: outcome.merged })
})

notesRoutes.get('/:id/versions', async (c) => {
  const versions = await store(c).versions(c.req.param('id'))

  return c.json({
    versions: versions.map((r) => ({
      id: r.id,
      noteId: r.note_id,
      title: r.title,
      size: r.size,
      createdAt: r.created_at,
    })),
  })
})

notesRoutes.get('/:id/versions/:versionId', async (c) => {
  const row = await store(c).version(c.req.param('id'), c.req.param('versionId'))
  if (!row) throw ApiError.notFound('Version not found')
  return c.json({
    id: row.id,
    noteId: row.note_id,
    title: row.title,
    content: row.content,
    size: row.size,
    createdAt: row.created_at,
  })
})

notesRoutes.delete('/:id/versions/:versionId', async (c) => {
  const deleted = await store(c).deleteVersion(c.req.param('id'), c.req.param('versionId'))
  if (!deleted) throw ApiError.notFound('Version not found')
  return c.json({ ok: true })
})

notesRoutes.post('/:id/versions/:versionId/restore', async (c) => {
  const userId = c.get('userId')
  const id = c.req.param('id')
  const s = store(c)

  const version = await s.versionContent(id, c.req.param('versionId'))
  if (!version) throw ApiError.notFound('Version not found')

  const current = await loadNoteRow(s, id)
  if (current.deleted_at !== null) throw ApiError.notFound('The note does not exist or is in the trash')
  if (current.is_encrypted === 1) throw ApiError.conflict('This note is locked; unlock it before restoring a version')
  const now = Math.max(Date.now(), current.updated_at + 1)
  let title = restoredVersionTitle(version.title)
  let restoredContent = version.content
  if (restoredContent.startsWith('---')) {
    const settings = await loadNoteTitleSyncSettings(c.env.DB, userId)
    const declared = syncedTitleAfterContentChange('', restoredContent, settings)
    if (declared !== null) title = resolveNoteTitle(declared)
    restoredContent = syncedContentForTitle(restoredContent, title, settings) ?? restoredContent
  }
  const { words, chars } = countText(restoredContent)
  const hash = await sha256Hex(restoredContent)
  const { applied, row, changeSeq } = await s.restoreVersion({
    noteId: id,
    current,
    title,
    content: restoredContent,
    excerpt: deriveExcerpt(restoredContent),
    words,
    chars,
    contentHash: hash,
    now,
  })
  if (!applied) {
    throw ApiError.conflict('This note was modified elsewhere', { server: await loadNote(s, id) })
  }
  if (title !== current.title) {
    const oldTitleTaken = await s.hasOtherNoteWithTitle(current.title, id)
    if (!oldTitleTaken) {
      const rewrite = await rewriteInboundWikiLinks(
        c.env.DB, userId, id, current.title, title, c.get('database').ftsEnabled,
      )
      if (rewrite.skipped) {
        console.warn(`Could not update ${rewrite.skipped} wiki-link source notes after restoring note ${id}`)
      }
      if (rewrite.deferred) {
        console.info(`Deferred ${rewrite.deferred} wiki-link source note rewrites for restored note ${id}`)
      }
    } else {
      await s.retargetAmbiguousLinks({ noteId: id, previousTitle: current.title, title, nextRev: row!.rev, now })
    }
  }
  await broadcastCursor(c, changeSeq)
  scheduleFtsDrain(c)
  scheduleAiDrainForNote(c, userId)
  await syncBlogForNote(c, row!)
  return c.json(toNote(row!))
})

notesRoutes.get('/:id/backlinks', async (c) => {
  const userId = c.get('userId')
  const id = c.req.param('id')
  const { ftsEnabled } = c.get('database')
  const title = await store(c).noteTitle(id)
  if (title === null) throw ApiError.notFound('Note not found')
  const note = { id, title }
  return c.json({
    backlinks: await findLinkedBacklinks(c.env.DB, userId, note),
    unlinked: await findUnlinkedMentions(c.env.DB, userId, note, ftsEnabled, LIMITS.mentionLimit),
  })
})

/**
 * Link one bare mention: the button beside a row of the panel's "mentions" half.
 *
 * The rewrite happens here rather than in the panel because the note being edited is
 * usually not the one being read — the client may not even hold its text, and whatever
 * copy it does hold can be older than the row the reader clicked. The write is a
 * compare-and-swap on `rev` and `content_hash`, retried against a fresh read, so a note
 * that changed underneath is reported instead of quietly overwritten. The text that was
 * there is kept as a version first, so the reader can take it back.
 */
notesRoutes.post('/:id/link-mention', async (c) => {
  const userId = c.get('userId')
  const targetId = c.req.param('id')
  const body = await readJson<{ sourceNoteId?: unknown }>(c, JSON_BODY_LIMITS.small)
  const sourceId = typeof body.sourceNoteId === 'string' ? body.sourceNoteId : ''
  if (!isValidId(sourceId)) throw ApiError.badRequest('sourceNoteId must be a valid note id')
  const { ftsEnabled } = c.get('database')
  // Both ends matter: the target's title is ciphertext on a locked note (so a wiki link would
  // carry an envelope), and the source's body is ciphertext the rewrite would corrupt.
  const target = await loadNoteRow(store(c), targetId)
  if (target.is_encrypted === 1) throw ApiError.conflict('This note is locked; unlock it before linking to it')
  const sourceRow = await loadNoteRow(store(c), sourceId)
  if (sourceRow.is_encrypted === 1) throw ApiError.conflict('This note is locked; unlock it before linking from it')
  const title = target.title
  if (target.deleted_at !== null) throw ApiError.notFound('Note not found')
  const outcome = await linkMentionInNote(c.env.DB, userId, sourceId, title, ftsEnabled)
  if (outcome.status === 'missing') throw ApiError.notFound('Note not found')
  if (outcome.status === 'conflict') throw ApiError.conflict('That note changed while it was being linked; try again')
  if (outcome.status === 'no-mention') return c.json({ status: outcome.status })
  await broadcastCursor(c, outcome.cursor)
  scheduleFtsDrain(c)
  scheduleAiDrainForNote(c, userId)
  return c.json({ status: outcome.status, note: toNote(outcome.row) })
})

notesRoutes.post('/rebuild-derived', async (c) => {
  const userId = c.get('userId')
  const body = await readJson<{ cursor?: string | null }>(c, JSON_BODY_LIMITS.small)
  const cursor = typeof body.cursor === 'string' && body.cursor ? body.cursor : null
  const release = await acquireLease(
    c.env.DB,
    `derived-rebuild:${userId}`,
    5 * 60 * 1000,
    'Summary rebuild is already running',
  )
  try {
    await assertAttemptBudget(() => consumeAttemptBudget(c.env.DB, [{
      key: `derived-rebuild:${userId}`,
      maxAttempts: 600,
      windowMs: 10 * 60 * 1000,
      lockMs: 60 * 1000,
    }]), 'Too many rebuild requests')
    return c.json({ ok: true, ...(await rebuildDerivedFields(c.env.DB, userId, cursor)) })
  } finally {
    await release()
  }
})
