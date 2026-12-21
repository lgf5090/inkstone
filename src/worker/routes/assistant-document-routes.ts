/** Note similarity, conversation compaction, reader-index and one-shot assistant routes. */
import { Hono } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { JSON_BODY_LIMITS, readJson } from '../lib/request'
import { loadMcpNote } from '../mcp/retrieval'
import { chunkPageText, embedTextsPooled, encodeVector, searchSemanticNotes, vectorNorm } from '../mcp/ai-search'
import { OneShotError, runOneShot } from '../assistant/one-shot'
import { promptCatalog, summarizerPrompt } from '@shared/assistant-prompt'
import { isValidId } from '../lib/id'
import { requiredId, store } from './assistant-route-support'
export const documentRoutes = new Hono<AppBindings>()
/** The widest answer a one-shot call may ask for: a whole-article translation, not an essay. */
export const ONE_SHOT_MAX_OUTPUT_TOKENS = 4000

/**
 * Notes whose meaning is close to one the reader has open.
 *
 * The index is the account's own and always has been; this route only asks it for neighbours and drops
 * the note itself. A deployment without Workers AI, or one whose reader switched the index off, answers
 * `unavailable` rather than an empty list, because those are different facts.
 */
documentRoutes.get('/similar-notes', async (c) => {
  const s = store(c)
  const noteId = requiredId(c.req.query('noteId') ?? '')
  const note = await loadMcpNote(c.env.DB, s.userId, noteId)
  const settings = await s.getSettings()
  const hits = await searchSemanticNotes(c.env, c.env.DB, s.userId, `${note.title}\n${note.content}`.slice(0, 4_000), {}, settings.semanticScoreFloor, settings.semanticTopK)
  if (!hits) return c.json({ status: 'unavailable' as const, hits: [] })
  return c.json({
    status: 'ok' as const,
    hits: hits.filter((hit) => hit.id !== noteId).slice(0, 8).map((hit) => ({
      id: hit.id,
      title: hit.title,
      excerpt: hit.excerpt.slice(0, 240),
      score: hit.score,
    })),
  })
})

/**
 * One short, tool-less call: Tab completion today, and the same contract for any other low-latency
 * editor aid. The caller names the prompt; the server keeps the model, key, budget and deadline.
 */
/**
 * Compact a thread by hand: fold the turns it has into the running summary and keep going from there.
 *
 * The automatic path does the same thing when the window overflows; this one is the reader asking for it
 * before that happens. It needs a model and one request from the day's budget, and it refuses rather than
 * inventing a summary when either is absent.
 */
documentRoutes.post('/conversations/:id/compact', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const conversation = await s.getConversation(id)
  if (!conversation) throw ApiError.notFound('Conversation not found')
  const messages = await s.messages(id, 80)
  if (!messages.length) throw ApiError.badRequest('There is nothing to compact yet.')
  const settings = await s.getSettings()
  const transcript = messages
    .map((message) => `${message.role === 'user' ? 'You' : 'Assistant'}: ${message.content.slice(0, 4_000)}`)
    .join('\n\n')
  try {
    const answer = await runOneShot(s, settings, {
      system: promptCatalog(settings.language).summarizer_system,
      user: summarizerPrompt(settings.language, conversation.summary ?? null, transcript),
      maxOutputTokens: 600,
      temperature: 0,
      timeoutMs: 30_000,
      signal: c.req.raw.signal,
    })
    const summary = answer.text.trim().slice(0, 4_000)
    if (!summary) throw new ApiError(502, 'internal', 'The model returned no summary.')
    await s.setSummary(id, summary, messages[messages.length - 1]!.createdAt)
    return c.json({ summary, upto: messages[messages.length - 1]!.createdAt })
  } catch (error) {
    if (error instanceof OneShotError) {
      if (error.kind === 'no_model') throw ApiError.badRequest('No assistant model is configured.')
      if (error.kind === 'quota') throw ApiError.conflict('The daily assistant request ceiling is spent.')
      throw new ApiError(502, 'internal', 'The compaction call did not finish in time.')
    }
    throw error
  }
})

documentRoutes.post('/reader-index', async (c) => {
  const body = await readJson<{ bookId?: unknown, pages?: unknown }>(c, JSON_BODY_LIMITS.settings)
  const bookId = typeof body.bookId === 'string' ? body.bookId.trim().slice(0, 200) : ''
  if (!bookId) throw ApiError.badRequest('A book id is required.')
  const entries = Array.isArray(body.pages) ? body.pages.slice(0, 200) : []
  const s = store(c)
  const title = await s.readerBookTitle(bookId)
  if (title === null) throw ApiError.notFound('Book not found')
  if (!c.env.AI) throw new ApiError(503, 'internal', 'The embedding model is not configured.')
  const settings = await s.getSettings()
  const pages: Array<{ page: number, texts: string[] }> = []
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const row = entry as Record<string, unknown>
    const page = typeof row.page === 'number' ? Math.trunc(row.page) : 0
    const text = typeof row.text === 'string' ? row.text.trim().slice(0, 8_000) : ''
    if (page < 1 || page > 10_000 || !text) continue
    const texts = chunkPageText(text, settings.kbChunkChars)
    if (texts.length) pages.push({ page, texts })
  }
  if (!pages.length) throw ApiError.badRequest('There is no page text to index.')
  if (!await s.reserveRequests(1, settings.limits.maxRequestsPerDay, 'Workers AI embedding')) {
    throw ApiError.conflict('The daily assistant request ceiling is spent.')
  }
  const vectors = await embedTextsPooled(c.env.AI, pages.flatMap((entry) => entry.texts), settings.kbChunkConcurrency)
  let offset = 0
  let written = 0
  const prepared = pages.map((entry) => {
    const chunks = entry.texts.map((text) => {
      const vector = vectors[offset++]!
      return { text, vector: encodeVector(vector), norm: vectorNorm(vector) }
    })
    return { page: entry.page, chunks }
  })
  written = await s.replaceReaderPages(bookId, title, prepared)
  return c.json({ indexed: written, pages: prepared.length })
})

documentRoutes.post('/one-shot', async (c) => {
  const s = store(c)
  const body = await readJson<Record<string, unknown>>(c, JSON_BODY_LIMITS.settings)
  const user = typeof body.user === 'string' ? body.user.slice(0, 20_000) : ''
  if (!user.trim()) throw ApiError.badRequest('A one-shot call needs text.')
  const system = typeof body.system === 'string' ? body.system.slice(0, 4_000) : ''
  const modelId = typeof body.modelId === 'string' && isValidId(body.modelId) ? body.modelId : undefined
  // The default stays small because most callers are a naming pass; a caller that asks for more is
  // capped here rather than trusted, and the RSS translation is the widest legitimate ask.
  const maxOutputTokens = typeof body.maxOutputTokens === 'number'
    ? Math.max(1, Math.min(ONE_SHOT_MAX_OUTPUT_TOKENS, Math.trunc(body.maxOutputTokens)))
    : 160
  const timeoutMs = typeof body.timeoutMs === 'number'
    ? Math.max(1_000, Math.min(60_000, Math.trunc(body.timeoutMs)))
    : 15_000
  try {
    const answer = await runOneShot(s, await s.getSettings(), {
      system,
      user,
      ...(modelId ? { modelId } : {}),
      maxOutputTokens,
      temperature: 0.2,
      timeoutMs,
      signal: c.req.raw.signal,
    })
    return c.json({ text: answer.text })
  } catch (error) {
    if (error instanceof OneShotError) {
      if (error.kind === 'no_model') throw ApiError.badRequest('No assistant model is configured.')
      if (error.kind === 'quota') throw ApiError.conflict('The daily assistant request ceiling is spent.')
      throw new ApiError(502, 'internal', 'The one-shot call did not finish in time.')
    }
    throw error
  }
})
