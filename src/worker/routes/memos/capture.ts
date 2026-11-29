import { Hono } from 'hono'
import type { AppBindings } from '../../env'
import { ApiError } from '../../lib/errors'
import { JSON_BODY_LIMITS, readJson } from '../../lib/request'
import { requireMemoUser } from '../../memos/auth'
import { MemosStore } from '../../memos/store'

export interface MemoCaptureInput {
  content?: unknown
  title?: unknown
  url?: unknown
  visibility?: unknown
}

export const memoCaptureRoutes = new Hono<AppBindings>()

memoCaptureRoutes.use('*', requireMemoUser)

memoCaptureRoutes.post('/', async (c) => {
  const body = await readJson<MemoCaptureInput>(c, JSON_BODY_LIMITS.small)
  const content = typeof body.content === 'string' ? body.content.trim() : ''
  const title = typeof body.title === 'string' ? body.title.trim() : ''
  const url = typeof body.url === 'string' ? body.url.trim() : ''
  if (body.content !== undefined && typeof body.content !== 'string') {
    throw ApiError.badRequest('content must be a string')
  }
  if (body.title !== undefined && typeof body.title !== 'string') {
    throw ApiError.badRequest('title must be a string')
  }
  if (body.url !== undefined && typeof body.url !== 'string') {
    throw ApiError.badRequest('url must be a string')
  }
  if (url && !/^https?:\/\//i.test(url)) throw ApiError.badRequest('url must be an HTTP or HTTPS URL')
  const combined = [title ? `# ${title}` : '', content, url].filter(Boolean).join('\n\n')
  if (!combined) throw ApiError.badRequest('The shared content is empty')
  const memo = await new MemosStore(c.env.DB, c.get('userId')).create({
    content: combined,
    source: 'api',
    visibility: body.visibility,
  })
  return c.json(memo, 201)
})
