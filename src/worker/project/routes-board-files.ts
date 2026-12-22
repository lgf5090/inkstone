import type { Hono } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { readFormDataWithinLimit } from '../lib/request'
import { consumeAttemptBudget } from '../lib/throttle'
import { requireBoard } from './auth'
import { getProjectCardRow } from './cards'
import { deleteProjectAttachment, getProjectAttachment, listBoardAttachments, PROJECT_INLINE_MIMES, PROJECT_UPLOAD_LIMIT, uploadProjectAttachment } from './files'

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

export function registerProjectBoardFilesRoutes(projectRoutes: Hono<AppBindings>): void {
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
}