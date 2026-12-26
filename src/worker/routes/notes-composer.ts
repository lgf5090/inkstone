/** HTTP adapters for Note Composer routes; the atomic write service lives in notes/notes-composer.ts. */
import type { Context } from 'hono'
import type { ExtractNoteBody, ExtractNoteResponse } from '@shared/types'
import { toNote, type NoteRow } from '../db/rows'
import { assertNoteQuota } from '../db/quota'
import { ApiError } from '../lib/errors'
import { isValidId } from '../lib/id'
import { broadcastCursor, scheduleFtsDrain } from '../lib/notify'
import { JSON_BODY_LIMITS, readJson } from '../lib/request'
import { scheduleAiDrainForNote } from '../mcp/ai-search'
import { extractNoteSection, mergeNotesIntoNew } from '../notes/notes-composer'
import type { AppBindings } from '../env'
import { syncBlogForNote } from './notes-route-support'

export async function extractNoteRoute(c: Context<AppBindings>): Promise<Response> {
  const userId = c.get('userId')
  const body = await readJson<ExtractNoteBody>(c, JSON_BODY_LIMITS.note)
  if (!body || typeof body !== 'object') throw ApiError.badRequest('body must be a JSON object')
  if (typeof body.sourceId !== 'string' || !isValidId(body.sourceId)) {
    throw ApiError.badRequest('sourceId must be a valid note id')
  }
  if (!Number.isInteger(body.from) || !Number.isInteger(body.to) || body.from < 0 || body.from >= body.to) {
    throw ApiError.badRequest('from and to must be integers with 0 <= from < to')
  }
  if (!body.target || typeof body.target !== 'object') throw ApiError.badRequest('target must specify an id or title')
  const target = body.target
  if (target.id !== undefined) {
    if (typeof target.id !== 'string' || !isValidId(target.id)) throw ApiError.badRequest('target.id must be a valid note id')
  } else {
    if (target.title !== undefined && typeof target.title !== 'string') throw ApiError.badRequest('target.title must be a string')
    if (target.folderId !== undefined && target.folderId !== null && typeof target.folderId !== 'string') {
      throw ApiError.badRequest('target.folderId must be a string or null')
    }
    if (target.folderId !== undefined && target.folderId !== null && !isValidId(target.folderId)) {
      throw ApiError.badRequest('target.folderId must be a valid folder id')
    }
  }
  const replace = body.replace ?? 'link'
  if (replace !== 'link' && replace !== 'embed' && replace !== 'none') {
    throw ApiError.badRequest('replace must be link, embed, or none')
  }
  if (body.includeTags !== undefined && typeof body.includeTags !== 'boolean') {
    throw ApiError.badRequest('includeTags must be a boolean')
  }
  if (!target.id) await assertNoteQuota(c.env.DB, userId)
  const outcome = await extractNoteSection(
    c.env.DB,
    userId,
    c.get('database').ftsEnabled,
    {
      sourceId: body.sourceId,
      from: body.from,
      to: body.to,
      target: target.id
        ? { id: target.id }
        : { title: target.title, folderId: target.folderId ?? null },
      replace,
      includeTags: body.includeTags === true,
    },
  )
  await broadcastCursor(c, outcome.changeSeq)
  scheduleFtsDrain(c)
  scheduleAiDrainForNote(c, userId)
  const source = toNote(outcome.source)
  const targetNote = toNote(outcome.target)
  await syncBlogForNote(c, { id: source.id, title: source.title, content: source.content, deleted_at: source.deletedAt })
  if (!outcome.createdTarget) await syncBlogForNote(c, { id: targetNote.id, title: targetNote.title, content: targetNote.content, deleted_at: targetNote.deletedAt })
  const response: ExtractNoteResponse = { source, target: targetNote, createdTarget: outcome.createdTarget }
  return c.json(response)
}

export async function mergeIntoNewRoute(
  c: Context<AppBindings>,
  input: { target: NoteRow; sources: NoteRow[]; keepSources: boolean; now: number },
): Promise<Response> {
  const userId = c.get('userId')
  await assertNoteQuota(c.env.DB, userId)
  const outcome = await mergeNotesIntoNew(c.env.DB, userId, c.get('database').ftsEnabled, input)
  if (outcome.tooLarge) throw ApiError.tooLarge('Merged note content exceeds the limit')
  await broadcastCursor(c, outcome.changeSeq)
  scheduleFtsDrain(c)
  scheduleAiDrainForNote(c, userId)
  const note = toNote(outcome.row)
  await syncBlogForNote(c, { id: note.id, title: note.title, content: note.content, deleted_at: null })
  return c.json({ note, merged: outcome.merged, keptSources: outcome.keptSources })
}