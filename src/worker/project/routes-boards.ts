/** Registers base project board routes. */
import type { Hono } from 'hono'
import type { AppBindings } from '../env'
import { PROJECT_LIMITS } from '@shared/project/limits'
import { ProjectBoardCreateSchema, ProjectBoardFromTemplateSchema, ProjectBoardPatchSchema, ProjectBatchDeleteSchema, ProjectBatchSchema, ProjectCardCreateSchema, ProjectCardLinkSchema, ProjectCardMarksSchema, ProjectDefaultViewPutSchema, ProjectTimeEntryCreateSchema, ProjectTimeEntryPatchSchema, ProjectTodoLinkSchema, ProjectViewCreateSchema } from '@shared/project/validation'
import { ApiError } from '../lib/errors'
import { JSON_BODY_LIMITS, readFormDataWithinLimit } from '../lib/request'
import { consumeAttemptBudget } from '../lib/throttle'
import { listProjectBoardPresence, touchProjectBoardPresence } from './presence'
import { exportProjectAccountArchive } from './archive'
import { projectBody, projectUserId, requireBoard, requireBoardOwner, requireCard } from './auth'
import { batchDeleteProjectBoard, batchPatchProjectBoard, projectBatchStatementCount } from './batch'
import { assertProjectBatchStatementLimit } from './d1'
import { projectBoardCursor, readAllProjectBoardBundle, readProjectBoardBundle } from './bundle'
import { createProjectCard, getProjectCardRow } from './cards'
import { duplicateProjectBoard } from './duplicate'
import { createProjectBoard, getProjectBoardRow, patchProjectBoard, readBoardProperties, readProjectPropertyRevision, softDeleteProjectBoard, undeleteProjectBoard } from './boards'
import { searchProject } from './search'
import { topProjectBoards } from './insights'
import { addCardLink, getCardTodoLink, linkCardTodo, listBoardLinks, listCardLinks, listProjectActivity, removeCardLink, unlinkCardTodo } from './enhance'
import { readProjectCardMarks, readProjectDefaultView, writeProjectCardMarks, writeProjectDefaultView } from './preferences'
import { projectBoardToMarkdown } from '@shared/project/markdown'
import { deleteProjectAttachment, getProjectAttachment, listBoardAttachments, uploadProjectAttachment, PROJECT_UPLOAD_LIMIT, PROJECT_INLINE_MIMES } from './files'
import { projectStatistics } from './statistics'
import { listProjectMyTasks } from './my-tasks'
import { deleteTimeEntry, listCardTime, startCardTime, stopCardTime, createManualTime, updateTimeEntry } from './time'
import { assertProjectValuesWritable } from './property-access'
import { assertProjectRelationValues, projectRelationTargets } from './relations'
import { createBoardFromTemplate, listProjectTemplates, saveBoardAsTemplate } from './templates'
import { createProjectView } from './views'
import { projectCardForRole, projectPropertiesForRole } from './visibility'
import { defaultWorkloadRange, readProjectWorkload } from './workload'
import { commitProjectRequestVersions, prepareProjectRequestVersions, projectExportFilename, store } from './routes-support'

function parseProjectByteRange(header: string, total: number): { start: number; end: number } | null {
  if (total <= 0) return null
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!match) return null
  const [, rawStart, rawEnd] = match
  if (!rawStart && !rawEnd) return null
  if (!rawStart) {
    const suffix = Number(rawEnd)
    if (!Number.isInteger(suffix) || suffix <= 0) return null
    return { start: Math.max(0, total - suffix), end: total - 1 }
  }
  const start = Number(rawStart)
  if (!Number.isInteger(start) || start < 0 || start >= total) return null
  const end = rawEnd ? Math.min(Number(rawEnd), total - 1) : total - 1
  if (!Number.isInteger(end) || end < start) return null
  return { start, end }
}

export function registerProjectBoardRoutes(projectRoutes: Hono<AppBindings>): void {
projectRoutes.get('/boards', async (c) => {
  return c.json({ boards: await store(c).boards() })
})

projectRoutes.get('/my-tasks', async (c) => {
  return c.json({ tasks: await listProjectMyTasks(c.env.DB, projectUserId(c)) })
})

projectRoutes.get('/statistics', async (c) => {
  return c.json(await projectStatistics(c.env.DB, projectUserId(c)))
})

projectRoutes.get('/workload', async (c) => {
  const now = Date.now()
  const fallback = defaultWorkloadRange(now)
  const from = Number(c.req.query('from') ?? fallback.from)
  const to = Number(c.req.query('to') ?? fallback.to)
  try {
    return c.json(await readProjectWorkload(c.env.DB, projectUserId(c), from, to, now))
  } catch (error) {
    if (error instanceof Error && error.message === 'Invalid workload range') throw ApiError.badRequest(error.message)
    throw error
  }
})

projectRoutes.get('/search', async (c) => {
  const query = (c.req.query('q') ?? '').trim().slice(0, 200)
  if (!query) return c.json({ boards: [], cards: [] })
  return c.json(await searchProject(c.env.DB, projectUserId(c), query))
})

projectRoutes.get('/export', async (c) => {
  const userId = projectUserId(c)
  await consumeAttemptBudget(c.env.DB, [{ key: `project-export:${userId}`, maxAttempts: 10, windowMs: 60 * 60 * 1000 }])
  const archive = await exportProjectAccountArchive(c.env.DB, { r2: c.env.FILES, kv: c.env.FILES_KV }, userId)
  return new Response(archive.body, {
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': 'attachment; filename="inkstone-project.zip"',
      'Content-Length': String(archive.size),
      'Cache-Control': 'private, no-store',
    },
  })
})

projectRoutes.get('/insights/top-boards', async (c) => {
  const limit = Math.min(Math.max(Number(c.req.query('limit') ?? 10) || 10, 1), 50)
  const offset = Math.max(Number(c.req.query('offset') ?? 0) || 0, 0)
  return c.json(await topProjectBoards(c.env.DB, projectUserId(c), limit, offset))
})

/** The restore list: soft-deleted boards this account owns, which the live list deliberately hides. */
projectRoutes.get('/trash', async (c) => {
  return c.json({ boards: await store(c).deletedBoards() })
})

/** Archived boards this account owns: hidden from the live list, kept whole for restore. */
projectRoutes.get('/archived', async (c) => {
  return c.json({ boards: await store(c).archivedBoards() })
})

/** Soft-deleted cards on one board, for the same restore panel. */
projectRoutes.get('/boards/:id/trash', async (c) => {
  const { board } = await requireBoard(c, c.req.param('id'), 'admin', { allowDeleted: true })
  const { results } = await c.env.DB
    .prepare('SELECT id, title, delete_at FROM project_cards WHERE board_id = ?1 AND delete_at != 0 ORDER BY delete_at DESC LIMIT 200')
    .bind(board.id).all<{ id: string, title: string, delete_at: number }>()
  return c.json({ cards: results.map((row) => ({ id: row.id, title: row.title, deleteAt: row.delete_at })) })
})

projectRoutes.get('/boards/:id/activity', async (c) => {
  const { board } = await requireBoard(c, c.req.param('id'), 'viewer')
  const limit = Math.min(Math.max(Number(c.req.query('limit') ?? 50) || 50, 1), 200)
  return c.json({ activity: await listProjectActivity(c.env.DB, board.id, limit) })
})

projectRoutes.post('/boards/:id/presence', async (c) => {
  const { board, userId } = await requireBoard(c, c.req.param('id'), 'viewer')
  const now = Date.now()
  await touchProjectBoardPresence(c.env.DB, board.id, userId, now)
  return c.json({ users: await listProjectBoardPresence(c.env.DB, board.id, now) }, 202)
})

projectRoutes.get('/boards/:id/links', async (c) => {
  const { board } = await requireBoard(c, c.req.param('id'), 'viewer')
  return c.json({ links: await listBoardLinks(c.env.DB, board.id) })
})

projectRoutes.get('/boards/:id/markdown', async (c) => {
  const { board, role } = await requireBoard(c, c.req.param('id'), 'viewer')
  const bundle = await readAllProjectBoardBundle(c.env.DB, board, role, projectUserId(c))
  const markdown = projectBoardToMarkdown(bundle, c.req.query('groupById'))
  return new Response(markdown, {
    headers: { 'Content-Type': 'text/markdown; charset=utf-8', 'Content-Disposition': `attachment; filename="${projectExportFilename(board.id, 'md')}"` },
  })
})

projectRoutes.get('/cards/:id/links', async (c) => {
  const { card } = await requireCard(c, c.req.param('id'), 'viewer')
  return c.json({ links: await listCardLinks(c.env.DB, card.id) })
})

projectRoutes.post('/cards/:id/links', async (c) => {
  const { card, board } = await requireCard(c, c.req.param('id'), 'editor')
  const input = await projectBody(c, ProjectCardLinkSchema, JSON_BODY_LIMITS.small)
  await addCardLink(c.env.DB, board.id, card.id, input.toCardId, input.kind, Date.now())
  return c.json({ ok: true }, 201)
})

projectRoutes.get('/cards/:id/time', async (c) => {
  const { card } = await requireCard(c, c.req.param('id'), 'viewer')
  return c.json({ entries: await listCardTime(c.env.DB, card.id) })
})

projectRoutes.post('/cards/:id/time', async (c) => {
  const { card, board } = await requireCard(c, c.req.param('id'), 'editor')
  const input = await projectBody(c, ProjectTimeEntryCreateSchema)
  const entry = await createManualTime(c.env.DB, {
    boardId: board.id,
    cardId: card.id,
    userId: projectUserId(c),
    note: input.note,
    startedAt: input.startedAt,
    endedAt: input.endedAt,
  })
  return c.json({ entry }, 201)
})

projectRoutes.patch('/cards/:id/time/:entryId', async (c) => {
  const { card } = await requireCard(c, c.req.param('id'), 'editor')
  const input = await projectBody(c, ProjectTimeEntryPatchSchema)
  const entry = await updateTimeEntry(c.env.DB, card.id, c.req.param('entryId'), input)
  if (!entry) throw ApiError.notFound('Time entry not found')
  return c.json({ entry })
})

projectRoutes.post('/cards/:id/time/start', async (c) => {
  const { card, board } = await requireCard(c, c.req.param('id'), 'editor')
  const entry = await startCardTime(c.env.DB, { boardId: board.id, cardId: card.id, userId: projectUserId(c) }, Date.now())
  return c.json({ entry }, 201)
})

projectRoutes.post('/cards/:id/time/stop', async (c) => {
  const { card } = await requireCard(c, c.req.param('id'), 'editor')
  return c.json({ entry: await stopCardTime(c.env.DB, card.id, projectUserId(c), Date.now()) })
})

projectRoutes.delete('/cards/:id/time/:entryId', async (c) => {
  const { card } = await requireCard(c, c.req.param('id'), 'editor')
  await deleteTimeEntry(c.env.DB, card.id, c.req.param('entryId'))
  return c.json({ ok: true })
})

projectRoutes.delete('/cards/:id/links/:toId', async (c) => {
  const { card } = await requireCard(c, c.req.param('id'), 'editor')
  const rawKind = c.req.query('kind') ?? 'blocks'
  if (rawKind !== 'blocks' && rawKind !== 'parent') throw ApiError.badRequest('Invalid link kind')
  const kind: 'blocks' | 'parent' = rawKind
  await removeCardLink(c.env.DB, card.id, c.req.param('toId'), kind)
  return c.json({ ok: true })
})

projectRoutes.get('/cards/:id/todo-link', async (c) => {
  const { card } = await requireCard(c, c.req.param('id'), 'viewer')
  return c.json({ todoId: await getCardTodoLink(c.env.DB, card.id) })
})

projectRoutes.post('/cards/:id/todo-link', async (c) => {
  const { card, userId } = await requireCard(c, c.req.param('id'), 'editor')
  const input = await projectBody(c, ProjectTodoLinkSchema, JSON_BODY_LIMITS.small)
  await linkCardTodo(c.env.DB, card.id, input.todoId, userId, Date.now())
  return c.json({ ok: true }, 201)
})

projectRoutes.delete('/cards/:id/todo-link', async (c) => {
  const { card, userId } = await requireCard(c, c.req.param('id'), 'editor')
  await unlinkCardTodo(c.env.DB, card.id, userId)
  return c.json({ ok: true })
})

projectRoutes.get('/boards/:id/files', async (c) => {
  const { board } = await requireBoard(c, c.req.param('id'), 'viewer')
  return c.json({ files: await listBoardAttachments(c.env.DB, board.id, c.req.query('cardId')) })
})

projectRoutes.post('/boards/:id/files', async (c) => {
  const { board, userId } = await requireBoard(c, c.req.param('id'), 'editor')
  await consumeAttemptBudget(c.env.DB, [{ key: `project-upload:${userId}`, maxAttempts: 100, windowMs: 60 * 60 * 1000 }])
  const form = await readFormDataWithinLimit(c.req, PROJECT_UPLOAD_LIMIT + 1024 * 1024)
  const file = form.get('file')
  if (!(file instanceof File)) throw ApiError.badRequest('A file field is required')
  if (file.size > PROJECT_UPLOAD_LIMIT) throw ApiError.tooLarge('File too large')
  const bytes = new Uint8Array(await file.arrayBuffer())
  const cardId = typeof form.get('cardId') === 'string' ? (form.get('cardId') as string) : null
  if (cardId) {
    const cardRow = await getProjectCardRow(c.env.DB, cardId)
    if (!cardRow || cardRow.board_id !== board.id || cardRow.delete_at !== 0) {
      throw ApiError.badRequest('Card does not belong to this board')
    }
  }
  const attachment = await uploadProjectAttachment(c.env.DB, c.env.FILES, { boardId: board.id, cardId, userId, filename: file.name, mime: file.type || 'application/octet-stream', bytes }, Date.now())
  return c.json({ file: attachment }, 201)
})

projectRoutes.get('/files/:id', async (c) => {
  const attachment = await getProjectAttachment(c.env.DB, c.req.param('id'))
  if (!attachment) throw ApiError.notFound('File not found')
  const access = await requireBoard(c, attachment.boardId, 'viewer')
  if (attachment.cardId) {
    const card = await getProjectCardRow(c.env.DB, attachment.cardId)
    if ((!card || card.delete_at !== 0) && access.role !== 'admin') throw ApiError.notFound('File not found')
  }
  if (!c.env.FILES) throw ApiError.notFound('File not found')
  // The stored mime is client-controlled; only render a safe allowlist inline. Anything else
  // (html/svg/…) downloads as an opaque blob so it can never execute in this origin (stored XSS).
  const safeInline = PROJECT_INLINE_MIMES.has(attachment.mime)
  const cleanFilename = attachment.filename.replace(/[\r\n"\\;]/g, '_')
  const rangeHeader = c.req.header('Range')
  let range: { start: number; end: number } | null = null
  if (rangeHeader) {
    const head = await c.env.FILES.head(attachment.objectKey)
    if (!head) throw ApiError.notFound('File not found')
    range = parseProjectByteRange(rangeHeader, head.size)
    if (!range) {
      return new Response(null, {
        status: 416,
        headers: {
          'Content-Range': `bytes */${head.size}`,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      })
    }
  }
  const object = range
    ? await c.env.FILES.get(attachment.objectKey, { range: { offset: range.start, length: range.end - range.start + 1 } })
    : await c.env.FILES.get(attachment.objectKey)
  if (!object) throw ApiError.notFound('File not found')
  const headers = new Headers({
    'Content-Type': safeInline ? attachment.mime : 'application/octet-stream',
    'Content-Disposition': `${safeInline ? 'inline' : 'attachment'}; filename="${encodeURIComponent(cleanFilename)}"`,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, max-age=300',
    'Accept-Ranges': 'bytes',
    'ETag': object.httpEtag,
    'Content-Length': String(range ? range.end - range.start + 1 : object.size),
  })
  if (safeInline && attachment.mime === 'application/pdf') headers.set('Content-Security-Policy', 'sandbox')
  if (range) headers.set('Content-Range', `bytes ${range.start}-${range.end}/${object.size}`)
  return new Response(object.body, { status: range ? 206 : 200, headers })
})

projectRoutes.delete('/files/:id', async (c) => {
  const attachment = await getProjectAttachment(c.env.DB, c.req.param('id'))
  if (!attachment) throw ApiError.notFound('File not found')
  const access = await requireBoard(c, attachment.boardId, 'editor')
  if (attachment.cardId) {
    const card = await getProjectCardRow(c.env.DB, attachment.cardId)
    if ((!card || card.delete_at !== 0) && access.role !== 'admin') throw ApiError.notFound('File not found')
  }
  await deleteProjectAttachment(c.env.DB, c.env.FILES, attachment)
  return c.json({ ok: true })
})

projectRoutes.get('/templates', async (c) => {
  return c.json({ templates: await listProjectTemplates(c.env.DB, projectUserId(c), c.req.query('locale') ?? '') })
})

projectRoutes.post('/boards/from-template', async (c) => {
  const userId = projectUserId(c)
  const input = await projectBody(c, ProjectBoardFromTemplateSchema, JSON_BODY_LIMITS.small)
  return c.json({ board: await createBoardFromTemplate(c.env.DB, userId, input.templateId, Date.now(), input.locale ?? '') }, 201)
})

projectRoutes.post('/boards', async (c) => {
  const input = await projectBody(c, ProjectBoardCreateSchema)
  const board = await createProjectBoard(c.env.DB, projectUserId(c), input, Date.now())
  return c.json({ board }, 201)
})

projectRoutes.get('/boards/:id', async (c) => {
  const { board, role } = await requireBoard(c, c.req.param('id'), 'viewer')
  return c.json({ board, properties: projectPropertiesForRole(await readBoardProperties(c.env.DB, board.id), role), role, propertyRevision: await readProjectPropertyRevision(c.env.DB, board.id) })
})

/** The cheap staleness question: a poller asks this before paying for the whole bundle. */
projectRoutes.get('/boards/:id/card-marks', async (c) => {
  const { board, userId } = await requireBoard(c, c.req.param('id'), 'viewer')
  return c.json({ marks: await readProjectCardMarks(c.env.DB, userId, board.id) })
})

projectRoutes.put('/boards/:id/card-marks', async (c) => {
  const { board, userId } = await requireBoard(c, c.req.param('id'), 'viewer')
  const marks = await projectBody(c, ProjectCardMarksSchema, JSON_BODY_LIMITS.small)
  await writeProjectCardMarks(c.env.DB, userId, board.id, marks, Date.now())
  return c.json({ marks })
})

/** A reader's landing tab follows the account, so another device opens the same view. */
projectRoutes.get('/boards/:id/default-view', async (c) => {
  const { board, userId } = await requireBoard(c, c.req.param('id'), 'viewer')
  return c.json({ viewId: await readProjectDefaultView(c.env.DB, userId, board.id) })
})

projectRoutes.put('/boards/:id/default-view', async (c) => {
  const { board, userId } = await requireBoard(c, c.req.param('id'), 'viewer')
  const input = await projectBody(c, ProjectDefaultViewPutSchema, JSON_BODY_LIMITS.small)
  if (input.viewId !== null) {
    const row = await c.env.DB.prepare('SELECT board_id FROM project_views WHERE id = ?1 AND delete_at = 0')
      .bind(input.viewId).first<{ board_id: string }>()
    if (!row || row.board_id !== board.id) throw ApiError.badRequest('View does not belong to this board')
  }
  await writeProjectDefaultView(c.env.DB, userId, board.id, input.viewId, Date.now())
  return c.json({ viewId: input.viewId })
})

projectRoutes.get('/boards/:id/cursor', async (c) => {
  const { board } = await requireBoard(c, c.req.param('id'), 'viewer')
  return c.json({ cursor: await projectBoardCursor(c.env.DB, board) })
})

projectRoutes.get('/boards/:id/bundle', async (c) => {
  const { board, role } = await requireBoard(c, c.req.param('id'), 'viewer')
  const bundle = await readProjectBoardBundle(c.env.DB, board, role, projectUserId(c), { limit: PROJECT_LIMITS.bundleCards })
  return c.json(bundle)
})

projectRoutes.get('/boards/:id/cards/:cardId', async (c) => {
  const { board, role } = await requireBoard(c, c.req.param('id'), 'viewer')
  const bundle = await readProjectBoardBundle(c.env.DB, board, role, projectUserId(c), { cardId: c.req.param('cardId') })
  const card = bundle.cards[0]
  if (!card) throw ApiError.notFound('Card not found')
  return c.json({ card })
})

projectRoutes.get('/boards/:id/cards', async (c) => {
  const { board, role } = await requireBoard(c, c.req.param('id'), 'viewer')
  const rawLimit = c.req.query('limit')
  let limit: number = PROJECT_LIMITS.bundleCards
  if (rawLimit !== undefined) {
    const parsedLimit = Number(rawLimit)
    if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > PROJECT_LIMITS.bundleCards) {
      throw ApiError.badRequest(`limit must be an integer between 1 and ${PROJECT_LIMITS.bundleCards}`)
    }
    limit = parsedLimit
  }
  const bundle = await readProjectBoardBundle(c.env.DB, board, role, projectUserId(c), {
    cursor: c.req.query('cursor'),
    limit,
  })
  return c.json(bundle)
})

projectRoutes.post('/boards/:id/cards', async (c) => {
  const { board, userId, role } = await requireBoard(c, c.req.param('id'), 'editor')
  const input = await projectBody(c, ProjectCardCreateSchema)
  const properties = await readBoardProperties(c.env.DB, board.id)
  await assertProjectValuesWritable(c.env.DB, board.id, role, input.values)
  await assertProjectRelationValues(c.env.DB, properties, input.values, userId)
  return c.json({ card: projectCardForRole(await createProjectCard(c.env.DB, board, userId, input, Date.now(), projectRelationTargets(properties)), properties, role) }, 201)
})

projectRoutes.post('/boards/:id/views', async (c) => {
  const { board, userId } = await requireBoard(c, c.req.param('id'), 'editor')
  const input = await projectBody(c, ProjectViewCreateSchema)
  return c.json({ view: await createProjectView(c.env.DB, board.id, userId, input, Date.now()) }, 201)
})

projectRoutes.patch('/boards/:id/batch', async (c) => {
  const { board, userId, role } = await requireBoard(c, c.req.param('id'), 'editor')
  const input = await projectBody(c, ProjectBatchSchema)
  assertProjectBatchStatementLimit(projectBatchStatementCount(input))
  const versions = await prepareProjectRequestVersions(c, input)
  await batchPatchProjectBoard(c.env.DB, board, input, userId, Date.now(), role, c.env)
  await commitProjectRequestVersions(c, versions)
  return c.json({ ok: true })
})

projectRoutes.post('/boards/:id/batch-delete', async (c) => {
  const { board, userId, role } = await requireBoard(c, c.req.param('id'), 'editor')
  const input = await projectBody(c, ProjectBatchDeleteSchema)
  const versions = await prepareProjectRequestVersions(c, input)
  await batchDeleteProjectBoard(c.env.DB, board, input, userId, Date.now(), role)
  await commitProjectRequestVersions(c, versions)
  return c.json({ ok: true })
})

projectRoutes.patch('/boards/:id', async (c) => {
  const patch = await projectBody(c, ProjectBoardPatchSchema)
  const ownerOnly = patch.type !== undefined || patch.minimumRole !== undefined || patch.archived !== undefined
    || patch.updatedCardProperties !== undefined || patch.deletedCardProperties !== undefined
  const { board } = ownerOnly
    ? await requireBoardOwner(c, c.req.param('id'))
    : await requireBoard(c, c.req.param('id'), 'editor')
  return c.json(await patchProjectBoard(c.env.DB, board, patch, projectUserId(c), Date.now()))
})

projectRoutes.delete('/boards/:id', async (c) => {
  const { board, userId } = await requireBoardOwner(c, c.req.param('id'))
  await softDeleteProjectBoard(c.env.DB, board.id, userId, Date.now())
  return c.json({ ok: true })
})

projectRoutes.post('/boards/:id/undelete', async (c) => {
  const { board, userId } = await requireBoardOwner(c, c.req.param('id'), { allowDeleted: true })
  await undeleteProjectBoard(c.env.DB, board.id, userId, Date.now())
  return c.json({ board: await getProjectBoardRow(c.env.DB, board.id) })
})

projectRoutes.post('/boards/:id/duplicate', async (c) => {
  const { board, role, userId } = await requireBoard(c, c.req.param('id'), 'viewer')
  await consumeAttemptBudget(c.env.DB, [{ key: `project-duplicate:${userId}`, maxAttempts: 30, windowMs: 60 * 60 * 1000 }])
  const bundle = await readAllProjectBoardBundle(c.env.DB, board, role, projectUserId(c))
  return c.json({ board: await duplicateProjectBoard(c.env.DB, bundle, userId, Date.now()) }, 201)
})

projectRoutes.post('/boards/:id/save-as-template', async (c) => {
  const { board, userId } = await requireBoardOwner(c, c.req.param('id'))
  const template = await saveBoardAsTemplate(c.env.DB, board.id, userId, Date.now())
  return c.json({ template }, 201)
})
}
