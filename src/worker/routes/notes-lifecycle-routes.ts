/** HTTP adapter for trashing, restoring, duplicating and merging notes. */
import { Hono } from 'hono'

import { LIMITS } from '@shared/constants'
import { duplicateNoteTitle } from '@shared/text-utils'
import type { MergeNotesBody } from '@shared/types'
import type { AppBindings } from '../env'
import { toNote } from '../db/rows'
import { assertNoteQuota } from '../db/quota'
import type { NoteWriteResult } from '../notes/store'
import { sha256Hex } from '../lib/encoding'
import { ApiError } from '../lib/errors'
import { isValidId, newId } from '../lib/id'
import { broadcastCursor, scheduleFtsDrain } from '../lib/notify'
import { JSON_BODY_LIMITS, readJson } from '../lib/request'
import { scheduleAiDrainForNote } from '../mcp/ai-search'
import { mergeIntoNewRoute } from './notes-composer'
import { loadNote, loadNoteRow, store, syncBlogForNote } from './notes-route-support'

export const notesLifecycleRoutes = new Hono<AppBindings>()

notesLifecycleRoutes.delete('/:id', async (c) => {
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

notesLifecycleRoutes.post('/:id/restore', async (c) => {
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

notesLifecycleRoutes.delete('/:id/purge', async (c) => {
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

notesLifecycleRoutes.post('/:id/duplicate', async (c) => {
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

notesLifecycleRoutes.post('/:id/merge', async (c) => {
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