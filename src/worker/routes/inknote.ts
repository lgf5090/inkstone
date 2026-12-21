/**
 * The Inknote HTTP surface: a thin parser over `InknoteStore` and `searchInknote`.
 *
 * Nothing here builds SQL. A handler validates the shapes a client can send, calls one store method
 * and answers with the record it returns; every domain failure (404/409/413) is thrown as `ApiError`
 * by the store so the app's error middleware renders the same envelope as every other route.
 */

import { Hono } from 'hono'
import type { Context } from 'hono'
import { INKNOTE_LIMITS } from '@shared/inknote/constants'
import type {
  InknoteNoteResponse,
  InknotePageSaveResponse,
  InknoteSearchResponse,
} from '@shared/inknote/api'
import type { InknoteNotebook, InknoteSubject } from '@shared/inknote/types'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { isValidId } from '../lib/id'
import { clampInt, readJson } from '../lib/request'
import { requireAuth } from '../middleware/auth'
import { searchInknote } from '../inknote/search'
import {
  bookmarkInknotePage,
  createInknoteNoteLink,
  deleteInknoteNoteLink,
  deleteInknotePageBookmark,
  listInknoteNoteLinks,
} from '../inknote/links'
import { drainInknoteCleanup, withInknoteAssetLease } from '../inknote/assets'
import { createInknoteShare, listInknoteShares, revokeInknoteShare } from '../inknote/shares'
import { createInknoteStudyCard, deleteInknoteStudyCard, listInknoteStudyCards, rateInknoteStudyCard } from '../inknote/study'
import {
  INKNOTE_PAGE_SIZE_LIMITS,
  InknoteStore,
  type InknotePageDto,
} from '../inknote/store'

const SMALL_BODY_LIMIT = 64 * 1024
// The parsed page must stay under 1.8 MB; escaping inside a JSON string body is bounded by this.
const PAGE_BODY_LIMIT = INKNOTE_LIMITS.pageContentMaxBytes * 6 + 64 * 1024
const NOTE_BODY_LIMIT = INKNOTE_LIMITS.noteContentMaxBytes * 6 + 64 * 1024

export const inknoteRoutes = new Hono<AppBindings>()

inknoteRoutes.use('*', requireAuth)

function storeFor(c: Context<AppBindings>): InknoteStore {
  return new InknoteStore(c.env.DB, c.get('userId'))
}

type JsonBody = Record<string, unknown>

function requiredName(value: unknown): string {
  if (typeof value !== 'string') throw ApiError.badRequest('name must be a string')
  const name = value.trim()
  if (!name) throw ApiError.badRequest('name is required')
  if (Array.from(name).length > INKNOTE_LIMITS.nameMaxLength) {
    throw ApiError.badRequest(`name exceeds ${INKNOTE_LIMITS.nameMaxLength} characters`)
  }
  return name
}

function optionalText(value: unknown, field: string, max: number): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw ApiError.badRequest(`${field} must be a string`)
  if (Array.from(value).length > max) {
    throw ApiError.badRequest(`${field} exceeds ${max} characters`)
  }
  return value
}

function optionalId(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined
  if (!isValidId(value)) throw ApiError.badRequest(`${field} must be a 26-character id`)
  return value
}

function requiredId(value: unknown, field: string): string {
  if (!isValidId(value)) throw ApiError.badRequest(`${field} must be a 26-character id`)
  return value
}

function optionalPosition(value: unknown, field: string): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 1_000_000) {
    throw ApiError.badRequest(`${field} must be a non-negative integer`)
  }
  return value
}

function optionalBoolean(value: unknown, field: string): boolean | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') throw ApiError.badRequest(`${field} must be a boolean`)
  return value
}

function optionalPaper(value: unknown): unknown {
  if (value === undefined) return undefined
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw ApiError.badRequest('paper must be an object')
  }
  return value
}

function optionalPageSize(value: unknown, field: string, min: number, max: number): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw ApiError.badRequest(`${field} must be an integer between ${min} and ${max}`)
  }
  return value
}

function optionalColorTag(value: unknown): string | null | undefined {
  if (value === undefined) return undefined
  if (value === null) return null
  if (typeof value !== 'string' || value.length > 32) {
    throw ApiError.badRequest('colorTag must be a colour string or null')
  }
  return value
}

function pageIdsField(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > INKNOTE_LIMITS.pagesPerNote) {
    throw ApiError.badRequest(`pageIds must hold between 1 and ${INKNOTE_LIMITS.pagesPerNote} ids`)
  }
  const ids = value.map((entry) => {
    if (!isValidId(entry)) throw ApiError.badRequest('pageIds must contain 26-character ids')
    return entry
  })
  if (new Set(ids).size !== ids.length) throw ApiError.badRequest('pageIds must not repeat an id')
  return ids
}

// ---------------------------------------------------------------- library, trash

inknoteRoutes.get('/library', async (c) => {
  const limitRaw = c.req.query('limit')
  const cursor = c.req.query('cursor')
  let notesLimit: number | undefined
  if (limitRaw !== undefined) {
    if (!/^\d+$/.test(limitRaw)) throw ApiError.badRequest('limit must be a positive integer')
    notesLimit = Number(limitRaw)
    if (notesLimit < 1 || notesLimit > 500) throw ApiError.badRequest('limit must be between 1 and 500')
  }
  if (cursor !== undefined && cursor !== '' && notesLimit === undefined) throw ApiError.badRequest('cursor requires limit')
  return c.json(await storeFor(c).library({ notesLimit, notesCursor: cursor || undefined }))
})

inknoteRoutes.get('/trash', async (c) => {
  return c.json({ notes: await storeFor(c).trash() })
})

// ------------------------------------------------------------------------ subjects

inknoteRoutes.post('/subjects', async (c) => {
  const body = await readJson<JsonBody>(c, SMALL_BODY_LIMIT)
  const result = await storeFor(c).createSubject({
    id: optionalId(body.id, 'id'),
    name: requiredName(body.name),
    position: optionalPosition(body.position, 'position'),
  })
  const subject: InknoteSubject = result.subject
  return c.json(subject, result.created ? 201 : 200)
})

inknoteRoutes.patch('/subjects/:id', async (c) => {
  const body = await readJson<JsonBody>(c, SMALL_BODY_LIMIT)
  const name = body.name === undefined ? undefined : requiredName(body.name)
  return c.json(await storeFor(c).updateSubject(requiredId(c.req.param('id'), 'id'), {
    name,
    position: optionalPosition(body.position, 'position'),
  }))
})

inknoteRoutes.delete('/subjects/:id', async (c) => {
  return c.json(await storeFor(c).deleteSubject(requiredId(c.req.param('id'), 'id')))
})

// ----------------------------------------------------------------------- notebooks

inknoteRoutes.post('/notebooks', async (c) => {
  const body = await readJson<JsonBody>(c, SMALL_BODY_LIMIT)
  const result = await storeFor(c).createNotebook({
    id: optionalId(body.id, 'id'),
    subjectId: requiredId(body.subjectId, 'subjectId'),
    name: requiredName(body.name),
    coverColor: optionalText(body.coverColor, 'coverColor', 32),
    emoji: optionalText(body.emoji, 'emoji', 16),
    position: optionalPosition(body.position, 'position'),
  })
  const notebook: InknoteNotebook = result.notebook
  return c.json(notebook, result.created ? 201 : 200)
})

inknoteRoutes.patch('/notebooks/:id', async (c) => {
  const body = await readJson<JsonBody>(c, SMALL_BODY_LIMIT)
  return c.json(await storeFor(c).updateNotebook(requiredId(c.req.param('id'), 'id'), {
    name: body.name === undefined ? undefined : requiredName(body.name),
    coverColor: optionalText(body.coverColor, 'coverColor', 32),
    emoji: optionalText(body.emoji, 'emoji', 16),
    position: optionalPosition(body.position, 'position'),
  }))
})

inknoteRoutes.delete('/notebooks/:id', async (c) => {
  return c.json(await storeFor(c).deleteNotebook(requiredId(c.req.param('id'), 'id')))
})

// ---------------------------------------------------------------------------- notes

inknoteRoutes.get('/notes/:id', async (c) => {
  const requested = c.req.query('content')
  if (requested !== undefined && requested !== 'all' && requested !== 'none') {
    throw ApiError.badRequest("content must be 'all' or 'none'")
  }
  const note = await storeFor(c).getNoteWithPages(requiredId(c.req.param('id'), 'id'), requested === 'none' ? 'none' : 'all')
  if (!note) throw ApiError.notFound('Note not found')
  const response: InknoteNoteResponse = note
  return c.json(response)
})

inknoteRoutes.get('/notes/:id/versions', async (c) => {
  return c.json({ versions: await storeFor(c).listNoteVersions(requiredId(c.req.param('id'), 'id')) })
})

inknoteRoutes.post('/notes/:id/versions', async (c) => {
  const body = await readJson<JsonBody>(c, SMALL_BODY_LIMIT)
  const version = await storeFor(c).createNoteVersion(
    requiredId(c.req.param('id'), 'id'),
    optionalText(body.label, 'label', 120),
  )
  return c.json(version, 201)
})

inknoteRoutes.delete('/notes/:id/versions/:versionId', async (c) => {
  await storeFor(c).deleteNoteVersion(
    requiredId(c.req.param('id'), 'id'),
    requiredId(c.req.param('versionId'), 'versionId'),
  )
  return c.json({ deleted: true })
})

inknoteRoutes.post('/notes/:id/versions/:versionId/restore', async (c) => {
  return c.json(await storeFor(c).restoreNoteVersion(
    requiredId(c.req.param('id'), 'id'),
    requiredId(c.req.param('versionId'), 'versionId'),
  ))
})

inknoteRoutes.post('/notes/:id/source-pdf', async (c) => {
  const body = await readJson<JsonBody>(c, SMALL_BODY_LIMIT)
  if (typeof body.pageCount !== 'number' || !Number.isInteger(body.pageCount) || body.pageCount < 1 || body.pageCount > 10_000) {
    throw ApiError.badRequest('pageCount must be a positive integer')
  }
  await storeFor(c).setNoteSourcePdf(requiredId(c.req.param('id'), 'id'), requiredId(body.assetId, 'assetId'), body.pageCount)
  return c.json({ saved: true }, 201)
})

inknoteRoutes.post('/notes/:id/lock', async (c) => {
  const body = await readJson<JsonBody>(c, NOTE_BODY_LIMIT)
  if (typeof body.payload !== 'string' || !Array.isArray(body.assetIds)) throw ApiError.badRequest('payload and assetIds are required')
  if (typeof body.baseRev !== 'number' || !Number.isInteger(body.baseRev) || body.baseRev < 1) throw ApiError.badRequest('baseRev must be a positive integer')
  const result = await storeFor(c).lockNote(requiredId(c.req.param('id'), 'id'), {
    payload: body.payload,
    assetIds: body.assetIds.map((assetId) => requiredId(assetId, 'assetId')),
    baseRev: body.baseRev,
  }, c.env)
  return c.json(result)
})

inknoteRoutes.post('/notes/:id/unlock', async (c) => {
  const body = await readJson<JsonBody>(c, NOTE_BODY_LIMIT)
  if (typeof body.title !== 'string' || !Array.isArray(body.pages)) throw ApiError.badRequest('title and pages are required')
  if (typeof body.baseRev !== 'number' || !Number.isInteger(body.baseRev) || body.baseRev < 1) throw ApiError.badRequest('baseRev must be a positive integer')
  const pages = body.pages.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw ApiError.badRequest('pages must be an array')
    const page = entry as Record<string, unknown>
    if (typeof page.content !== 'string') throw ApiError.badRequest('page content must be a string')
    return { id: requiredId(page.id, 'page id'), content: page.content }
  })
  const result = await storeFor(c).unlockNote(requiredId(c.req.param('id'), 'id'), { title: body.title, pages, baseRev: body.baseRev })
  return c.json(result)
})

inknoteRoutes.get('/notes/:id/links', async (c) => {
  return c.json(await listInknoteNoteLinks(c.env.DB, c.get('userId'), requiredId(c.req.param('id'), 'id')))
})

inknoteRoutes.post('/notes/:id/links', async (c) => {
  const body = await readJson<JsonBody>(c, SMALL_BODY_LIMIT)
  const link = await createInknoteNoteLink(
    c.env.DB,
    c.get('userId'),
    requiredId(c.req.param('id'), 'id'),
    requiredId(body.targetNoteId, 'targetNoteId'),
    optionalId(body.targetPageId, 'targetPageId') ?? null,
    optionalText(body.label, 'label', 120) ?? '',
  )
  return c.json(link, 201)
})

inknoteRoutes.delete('/notes/:id/links/:linkId', async (c) => {
  await deleteInknoteNoteLink(c.env.DB, c.get('userId'), requiredId(c.req.param('id'), 'id'), requiredId(c.req.param('linkId'), 'linkId'))
  return c.json({ deleted: true })
})

inknoteRoutes.post('/notes/:id/bookmarks', async (c) => {
  const body = await readJson<JsonBody>(c, SMALL_BODY_LIMIT)
  const bookmark = await bookmarkInknotePage(
    c.env.DB,
    c.get('userId'),
    requiredId(c.req.param('id'), 'id'),
    requiredId(body.pageId, 'pageId'),
    optionalText(body.label, 'label', 120) ?? '',
  )
  return c.json(bookmark, 201)
})

inknoteRoutes.delete('/notes/:id/bookmarks/:pageId', async (c) => {
  await deleteInknotePageBookmark(c.env.DB, c.get('userId'), requiredId(c.req.param('id'), 'id'), requiredId(c.req.param('pageId'), 'pageId'))
  return c.json({ deleted: true })
})

inknoteRoutes.get('/notes/:id/shares', async (c) => {
  return c.json({ shares: await listInknoteShares(c.env.DB, c.get('userId'), requiredId(c.req.param('id'), 'id')) })
})

inknoteRoutes.post('/notes/:id/shares', async (c) => {
  const body = await readJson<JsonBody>(c, SMALL_BODY_LIMIT)
  const share = await createInknoteShare(c.env.DB, c.get('userId'), requiredId(c.req.param('id'), 'id'), body.role, body.expiresAt)
  return c.json(share, 201)
})

inknoteRoutes.delete('/notes/:id/shares/:shareId', async (c) => {
  const revoked = await revokeInknoteShare(c.env.DB, c.get('userId'), requiredId(c.req.param('id'), 'id'), requiredId(c.req.param('shareId'), 'shareId'))
  if (!revoked) throw ApiError.notFound('Share not found')
  return c.json({ revoked: true })
})

inknoteRoutes.get('/study-cards', async (c) => {
  const noteId = optionalId(c.req.query('noteId'), 'noteId')
  return c.json({ cards: await listInknoteStudyCards(c.env.DB, c.get('userId'), noteId) })
})

inknoteRoutes.post('/notes/:id/study-cards', async (c) => {
  const body = await readJson<JsonBody>(c, SMALL_BODY_LIMIT)
  if (typeof body.front !== 'string' || typeof body.back !== 'string') throw ApiError.badRequest('front and back must be strings')
  const card = await createInknoteStudyCard(c.env.DB, c.get('userId'), requiredId(c.req.param('id'), 'id'), requiredId(body.pageId, 'pageId'), body.front, body.back)
  return c.json(card, 201)
})

inknoteRoutes.patch('/study-cards/:id', async (c) => {
  const body = await readJson<JsonBody>(c, SMALL_BODY_LIMIT)
  if (body.rating !== 'again' && body.rating !== 'hard' && body.rating !== 'good' && body.rating !== 'easy') throw ApiError.badRequest('Invalid rating')
  const card = await rateInknoteStudyCard(c.env.DB, c.get('userId'), requiredId(c.req.param('id'), 'id'), body.rating)
  if (!card) throw ApiError.notFound('Flashcard not found')
  return c.json(card)
})

inknoteRoutes.delete('/study-cards/:id', async (c) => {
  if (!await deleteInknoteStudyCard(c.env.DB, c.get('userId'), requiredId(c.req.param('id'), 'id'))) throw ApiError.notFound('Flashcard not found')
  return c.json({ deleted: true })
})

inknoteRoutes.post('/notes', async (c) => {
  const body = await readJson<JsonBody>(c, SMALL_BODY_LIMIT)
  if (body.pages !== undefined) {
    if (!Array.isArray(body.pages)) throw ApiError.badRequest('pages must be an array')
    if (body.pages.length) {
      throw ApiError.badRequest('Initial pages are not supported; create the note, then save its pages')
    }
  }
  const result = await storeFor(c).createNote({
    id: optionalId(body.id, 'id'),
    notebookId: requiredId(body.notebookId, 'notebookId'),
    title: optionalText(body.title, 'title', INKNOTE_LIMITS.titleMaxLength),
    paper: optionalPaper(body.paper),
    pageWidth: optionalPageSize(
      body.pageWidth,
      'pageWidth',
      INKNOTE_PAGE_SIZE_LIMITS.minWidth,
      INKNOTE_PAGE_SIZE_LIMITS.maxWidth,
    ),
    pageHeight: optionalPageSize(
      body.pageHeight,
      'pageHeight',
      INKNOTE_PAGE_SIZE_LIMITS.minHeight,
      INKNOTE_PAGE_SIZE_LIMITS.maxHeight,
    ),
  })
  const response: InknoteNoteResponse = { note: result.note, pages: result.pages }
  return c.json(response, result.created ? 201 : 200)
})

inknoteRoutes.patch('/notes/:id', async (c) => {
  const body = await readJson<JsonBody>(c, SMALL_BODY_LIMIT)
  if (typeof body.baseRev !== 'number' || !Number.isInteger(body.baseRev) || body.baseRev < 1) {
    throw ApiError.badRequest('baseRev must be a positive integer')
  }
  const notebookId = body.notebookId === undefined ? undefined : requiredId(body.notebookId, 'notebookId')
  return c.json(await storeFor(c).updateNote(requiredId(c.req.param('id'), 'id'), {
    title: optionalText(body.title, 'title', INKNOTE_LIMITS.titleMaxLength),
    notebookId,
    paper: optionalPaper(body.paper),
    pageWidth: optionalPageSize(
      body.pageWidth,
      'pageWidth',
      INKNOTE_PAGE_SIZE_LIMITS.minWidth,
      INKNOTE_PAGE_SIZE_LIMITS.maxWidth,
    ),
    pageHeight: optionalPageSize(
      body.pageHeight,
      'pageHeight',
      INKNOTE_PAGE_SIZE_LIMITS.minHeight,
      INKNOTE_PAGE_SIZE_LIMITS.maxHeight,
    ),
    colorTag: optionalColorTag(body.colorTag),
    pinned: optionalBoolean(body.pinned, 'pinned'),
    baseRev: body.baseRev,
  }))
})

inknoteRoutes.put('/notes/:id/replace', async (c) => {
  const body = await readJson<JsonBody>(c, NOTE_BODY_LIMIT)
  if (typeof body.baseRev !== 'number' || !Number.isInteger(body.baseRev) || body.baseRev < 1) {
    throw ApiError.badRequest('baseRev must be a positive integer')
  }
  if (!Array.isArray(body.pages)) throw ApiError.badRequest('pages must be an array')
  const pages = body.pages.map((raw) => {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw ApiError.badRequest('Each page must be an object')
    const page = raw as Record<string, unknown>
    if (typeof page.content !== 'string') throw ApiError.badRequest('Each page needs serialized content')
    return { id: requiredId(page.id, 'page id'), content: page.content }
  })
  const result = await withInknoteAssetLease(c.env, c.get('userId'), () => storeFor(c).replaceNote(requiredId(c.req.param('id'), 'id'), {
    baseRev: body.baseRev as number,
    title: optionalText(body.title, 'title', INKNOTE_LIMITS.titleMaxLength),
    notebookId: body.notebookId === undefined ? undefined : requiredId(body.notebookId, 'notebookId'),
    paper: optionalPaper(body.paper),
    pageWidth: body.pageWidth === undefined ? undefined : optionalPageSize(body.pageWidth, 'pageWidth', INKNOTE_PAGE_SIZE_LIMITS.minWidth, INKNOTE_PAGE_SIZE_LIMITS.maxWidth),
    pageHeight: body.pageHeight === undefined ? undefined : optionalPageSize(body.pageHeight, 'pageHeight', INKNOTE_PAGE_SIZE_LIMITS.minHeight, INKNOTE_PAGE_SIZE_LIMITS.maxHeight),
    colorTag: optionalColorTag(body.colorTag),
    pinned: optionalBoolean(body.pinned, 'pinned'),
    pages,
  }))
  return c.json(result)
})

inknoteRoutes.delete('/notes/:id', async (c) => {
  return c.json(await storeFor(c).deleteNote(requiredId(c.req.param('id'), 'id')))
})

inknoteRoutes.post('/notes/:id/restore', async (c) => {
  return c.json(await storeFor(c).restoreNote(requiredId(c.req.param('id'), 'id')))
})

inknoteRoutes.delete('/notes/:id/purge', async (c) => {
  await withInknoteAssetLease(c.env, c.get('userId'), async () => {
    const rollback = c.req.query('rollback') === '1'
    await storeFor(c).purgeNote(requiredId(c.req.param('id'), 'id'), c.env, { rollback })
    await drainInknoteCleanup(c.env, c.get('userId'))
      .catch((error) => console.warn('[inkstone] Purged Inknote objects will be cleaned up later:', error))
  })
  return c.json({ purged: true })
})

inknoteRoutes.post('/notes/:id/duplicate', async (c) => {
  const body = await readJson<JsonBody>(c, SMALL_BODY_LIMIT)
  const result = await storeFor(c).duplicateNote(
    requiredId(c.req.param('id'), 'id'),
    optionalText(body.title, 'title', INKNOTE_LIMITS.titleMaxLength),
  )
  const response: InknoteNoteResponse = { note: result.note, pages: result.pages }
  return c.json(response, 201)
})

// ---------------------------------------------------------------------------- pages

/** Static page paths are registered before the `:pageId` shapes they would otherwise be read as. */
inknoteRoutes.patch('/notes/:id/pages/order', async (c) => {
  const body = await readJson<JsonBody>(c, SMALL_BODY_LIMIT)
  return c.json(await storeFor(c).reorderPages(requiredId(c.req.param('id'), 'id'), pageIdsField(body.pageIds)))
})

inknoteRoutes.post('/notes/:id/pages/copy', async (c) => {
  const body = await readJson<JsonBody>(c, SMALL_BODY_LIMIT)
  if (typeof body.pageId !== 'string' || !body.pageId) {
    throw ApiError.badRequest('pageId is required')
  }
  const page = await storeFor(c).copyPage(
    requiredId(c.req.param('id'), 'id'),
    requiredId(body.sourceNoteId, 'sourceNoteId'),
    requiredId(body.pageId, 'pageId'),
  )
  return c.json(page, 201)
})

inknoteRoutes.post('/notes/:id/pages', async (c) => {
  const body = await readJson<JsonBody>(c, PAGE_BODY_LIMIT)
  if (body.content !== undefined && typeof body.content !== 'string') {
    throw ApiError.badRequest('content must be a serialized page string')
  }
  if (body.afterPageId !== undefined && typeof body.afterPageId !== 'string') {
    throw ApiError.badRequest('afterPageId must be a string')
  }
  const result = await storeFor(c).createPage(requiredId(c.req.param('id'), 'id'), {
    id: optionalId(body.id, 'id'),
    afterPageId: optionalId(body.afterPageId, 'afterPageId'),
    content: body.content as string | undefined,
  })
  const page: InknotePageDto = result.page
  return c.json(page, result.created ? 201 : 200)
})

inknoteRoutes.post('/notes/:id/pages/:pageId/duplicate', async (c) => {
  return c.json(await storeFor(c).duplicatePage(requiredId(c.req.param('id'), 'id'), requiredId(c.req.param('pageId'), 'pageId')), 201)
})

inknoteRoutes.put('/notes/:id/pages/:pageId', async (c) => {
  const body = await readJson<JsonBody>(c, PAGE_BODY_LIMIT)
  if (typeof body.content !== 'string') {
    throw ApiError.badRequest('content must be a serialized page string')
  }
  if (typeof body.baseRev !== 'number' || !Number.isInteger(body.baseRev) || body.baseRev < 1) {
    throw ApiError.badRequest('baseRev must be a positive integer')
  }
  const content = body.content
  const baseRev = body.baseRev
  const result = await withInknoteAssetLease(c.env, c.get('userId'), () => storeFor(c).savePageContent(
    requiredId(c.req.param('id'), 'id'),
    requiredId(c.req.param('pageId'), 'pageId'),
    content,
    baseRev,
  ))
  const response: InknotePageSaveResponse & { searchText: string } = result
  return c.json(response)
})

inknoteRoutes.delete('/notes/:id/pages/:pageId', async (c) => {
  return c.json(await storeFor(c).deletePage(requiredId(c.req.param('id'), 'id'), requiredId(c.req.param('pageId'), 'pageId')))
})

// --------------------------------------------------------------------------- search

inknoteRoutes.get('/search', async (c) => {
  const q = (c.req.query('q') ?? '').trim()
  if (!q) throw ApiError.badRequest('q is required')
  if (Array.from(q).length > INKNOTE_LIMITS.searchQueryMaxLength) {
    throw ApiError.badRequest(`q exceeds ${INKNOTE_LIMITS.searchQueryMaxLength} characters`)
  }
  const notebookId = c.req.query('notebookId')?.trim() || undefined
  if (notebookId !== undefined && notebookId.length > 64) {
    throw ApiError.badRequest('notebookId is invalid')
  }
  const limit = clampInt(c.req.query('limit'), 1, INKNOTE_LIMITS.searchResultsMax, 50)
  const result: InknoteSearchResponse = await searchInknote(c.env.DB, c.get('userId'), {
    q,
    notebookId,
    limit,
  })
  return c.json(result)
})
