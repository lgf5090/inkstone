/** Assistant memory routes. */
import { Hono } from 'hono'
import { ASSISTANT_MEMORY_CATEGORIES, MAX_MEMORY_CHARS, MEMORY_REVIEW_ACTIONS, type AssistantMemoryCategory, type MemoryReviewAction } from '@shared/assistant'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { JSON_BODY_LIMITS, readJson } from '../lib/request'
import { isValidId } from '../lib/id'
import { MemoryHistoryService } from '../assistant/memory-service'
import { requiredId, store, text } from './assistant-route-support'
export const memoryRoutes = new Hono<AppBindings>()
// ------------------------------------------------------------------ memories

/**
 * How many facts one page is asked for.
 *
 * The memory page reads the account's whole library, because that is the list the reader walks. A note
 * asks a narrower question — what was written out of this page — and the panel that asks it is a pointer
 * list beside the editor, not a second memory page. Bounded server-side rather than trimmed in the
 * browser, so a page with a hundred facts filed under it does not make the notebook fetch a hundred.
 */
export const MEMORIES_PER_NOTE = 50

memoryRoutes.get('/memories', async (c) => {
  const s = store(c)
  const query = c.req.query('q')?.trim().slice(0, 200)
  const category = c.req.query('category')
  // A note asks what the assistant remembers about it, and the answer is the facts written out of it. The
  // conversations list applies the same rule to the same shape of mistake: an id that is not an id narrows
  // to nothing rather than to everything, because a backlink panel that printed the reader's whole library
  // would be answering a question nobody asked. Absent means the whole list, which is what the memory page
  // reads, and the page's own filters are the other three parameters.
  const note = c.req.query('noteId')
  const noteId = note === undefined ? undefined : (isValidId(note) ? note : '')
  const [memories, active, historical, review, total] = await Promise.all([
    s.listMemories({
      query: query || undefined,
      status: c.req.query('status') ?? 'all',
      category: category || undefined,
      ...(noteId === undefined ? {} : { noteId, limit: MEMORIES_PER_NOTE }),
    }),
    s.countMemories('active', noteId),
    s.countMemories('historical', noteId),
    s.countMemories('review', noteId),
    s.countMemories('all', noteId),
  ])
  return c.json({ memories, total, counts: { active, historical, review } })
})

memoryRoutes.post('/memories', async (c) => {
  const s = store(c)
  const settings = await s.getSettings()
  const body = await readJson<{ content?: unknown, category?: unknown }>(c, JSON_BODY_LIMITS.small)
  const result = await new MemoryHistoryService(s, {}, settings.conflictReview).create({
    content: text(body.content, MAX_MEMORY_CHARS),
    category: asCategory(body.category),
    source: 'manual',
  })
  return c.json({ memory: result.memory, superseded: result.superseded, reviews: result.reviews.length }, 201)
})

memoryRoutes.get('/memories/reviews', async (c) => c.json({ reviews: await store(c).listReviews() }))

memoryRoutes.post('/memories/reviews/:id', async (c) => {
  const s = store(c)
  const settings = await s.getSettings()
  const id = requiredId(c.req.param('id'))
  const body = await readJson<{ action?: unknown }>(c, JSON_BODY_LIMITS.small)
  const action = body.action as MemoryReviewAction
  if (!MEMORY_REVIEW_ACTIONS.includes(action)) throw ApiError.badRequest('Unknown review action.')
  return c.json(await new MemoryHistoryService(s, {}, settings.conflictReview).resolveReview(id, action))
})

memoryRoutes.get('/memories/:id/history', async (c) => {
  const s = store(c)
  const settings = await s.getSettings()
  return c.json(await new MemoryHistoryService(s, {}, settings.conflictReview).history(requiredId(c.req.param('id'))))
})

memoryRoutes.patch('/memories/:id', async (c) => {
  const s = store(c)
  const settings = await s.getSettings()
  const id = requiredId(c.req.param('id'))
  const body = await readJson<{ content?: unknown, category?: unknown }>(c, JSON_BODY_LIMITS.small)
  const result = await new MemoryHistoryService(s, {}, settings.conflictReview).update(id, {
    ...(body.content !== undefined ? { content: text(body.content, MAX_MEMORY_CHARS, 'A memory has to say something.') } : {}),
    ...(body.category !== undefined ? { category: asCategory(body.category) } : {}),
  })
  return c.json({ memory: result.memory, superseded: result.superseded, reviews: result.reviews.length })
})

memoryRoutes.post('/memories/:id/note', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const body = await readJson<{ noteId?: unknown }>(c, JSON_BODY_LIMITS.small)
  // The note is created by the client, which owns choosing the folder and the title; this records the
  // link. The field is required and `null` is a value of its own — it is what a reader gets after
  // deleting the note — so a missing field is a bad request rather than a quiet unlink.
  if (body.noteId !== null && !isValidId(body.noteId)) throw ApiError.badRequest('Unknown note id.')
  const memory = await s.setMemoryNote(id, body.noteId === null ? null : body.noteId)
  if (!memory) throw ApiError.notFound('Memory not found')
  return c.json({ memory })
})

memoryRoutes.post('/memories/:id/correct', async (c) => {
  const s = store(c)
  const settings = await s.getSettings()
  const id = requiredId(c.req.param('id'))
  const body = await readJson<{ content?: unknown, category?: unknown }>(c, JSON_BODY_LIMITS.small)
  const result = await new MemoryHistoryService(s, {}, settings.conflictReview).correct(
    id,
    text(body.content, MAX_MEMORY_CHARS, 'A memory has to say something.'),
    body.category === undefined ? undefined : asCategory(body.category),
  )
  return c.json({ memory: result.memory, superseded: result.superseded, reviews: result.reviews.length }, 201)
})

memoryRoutes.post('/memories/:id/status', async (c) => {
  const s = store(c)
  const settings = await s.getSettings()
  const id = requiredId(c.req.param('id'))
  const body = await readJson<{ status?: unknown }>(c, JSON_BODY_LIMITS.small)
  if (body.status !== 'active' && body.status !== 'historical' && body.status !== 'uncertain') {
    throw ApiError.badRequest('Unknown memory status.')
  }
  return c.json({ memory: await new MemoryHistoryService(s, {}, settings.conflictReview).setStatus(id, body.status) })
})

memoryRoutes.delete('/memories/:id', async (c) => {
  const s = store(c)
  const settings = await s.getSettings()
  await new MemoryHistoryService(s, {}, settings.conflictReview).delete(requiredId(c.req.param('id')))
  return c.json({ deleted: true })
})

memoryRoutes.delete('/memories', async (c) => {
  const body = await readJson<{ confirm?: string }>(c, JSON_BODY_LIMITS.small)
  if (body.confirm !== 'DELETE') throw ApiError.badRequest('Type DELETE to confirm.')
  return c.json({ deleted: await store(c).deleteAllMemories() })
})

export function asCategory(value: unknown): AssistantMemoryCategory {
  if (value === undefined || value === null) return 'other'
  if (typeof value === 'string' && (ASSISTANT_MEMORY_CATEGORIES as readonly string[]).includes(value)) {
    return value as AssistantMemoryCategory
  }
  throw ApiError.badRequest('Unknown memory category.')
}
