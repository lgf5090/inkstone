/** HTTP adapter for backlinks, mention linking and derived-field rebuilds. */
import { Hono } from 'hono'

import { LIMITS } from '@shared/constants'
import type { AppBindings } from '../env'
import { toNote } from '../db/rows'
import { rebuildDerivedFields } from '../db/writes'
import { acquireLease } from '../lib/lease'
import { assertAttemptBudget, consumeAttemptBudget } from '../lib/throttle'
import { ApiError } from '../lib/errors'
import { isValidId } from '../lib/id'
import { broadcastCursor, scheduleFtsDrain } from '../lib/notify'
import { JSON_BODY_LIMITS, readJson } from '../lib/request'
import { scheduleAiDrainForNote } from '../mcp/ai-search'
import { findLinkedBacklinks, findUnlinkedMentions, linkMentionInNote } from '../notes/store'
import { loadNoteRow, store } from './notes-route-support'

export const notesLinkRoutes = new Hono<AppBindings>()

notesLinkRoutes.get('/:id/backlinks', async (c) => {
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
notesLinkRoutes.post('/:id/link-mention', async (c) => {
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
  if (sourceRow.deleted_at !== null) throw ApiError.notFound('Note not found')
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

notesLinkRoutes.post('/rebuild-derived', async (c) => {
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