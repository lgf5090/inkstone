/** Project card relations, comments and subscription route registrations. */
import { ProjectCommentCreateSchema, ProjectCommentPatchSchema, ProjectCalendarLinkSchema, ProjectSubscriptionCreateSchema } from '@shared/project/validation'
import { ApiError } from '../lib/errors'
import { JSON_BODY_LIMITS } from '../lib/request'
import { projectBody, projectUserId, requireBoard, requireCard, requireComment } from './auth'
import { createProjectComment, listCardComments, patchProjectComment, softDeleteProjectComment } from './comments'
import { notifyProjectComment } from './notify'
import { listProjectSubscriptions, subscribeProject, unsubscribeProject } from './subscriptions'
import { unlinkCardNote, listNoteProjectCards } from './card-notes'
import { linkProjectCalendar, listProjectCalendarLinks, unlinkProjectCalendar } from './project-calendar'
import type { Hono } from 'hono'
import type { AppBindings } from '../env'

export function registerProjectCardRoutes(projectRoutes: Hono<AppBindings>): void {
projectRoutes.delete('/cards/:id/notes/:noteId', async (c) => {
  const { card } = await requireCard(c, c.req.param('id'), 'editor')
  await unlinkCardNote(c.env.DB, card.id, c.req.param('noteId'), projectUserId(c))
  return c.json({ ok: true })
})

projectRoutes.get('/notes/:id/cards', async (c) => {
  return c.json({ cards: await listNoteProjectCards(c.env.DB, c.req.param('id'), projectUserId(c)) })
})

projectRoutes.get('/cards/:id/calendar-links', async (c) => {
  const { card } = await requireCard(c, c.req.param('id'), 'viewer')
  return c.json({ links: await listProjectCalendarLinks(c.env.DB, projectUserId(c), card.id) })
})

projectRoutes.post('/cards/:id/calendar-links', async (c) => {
  const { card } = await requireCard(c, c.req.param('id'), 'editor')
  const input = await projectBody(c, ProjectCalendarLinkSchema)
  const link = await linkProjectCalendar(c.env.DB, projectUserId(c), card, input, Date.now())
  return c.json({ link }, 201)
})

projectRoutes.delete('/cards/:id/calendar-links/:linkId', async (c) => {
  const { card } = await requireCard(c, c.req.param('id'), 'editor')
  await unlinkProjectCalendar(c.env.DB, projectUserId(c), card.id, c.req.param('linkId'))
  return c.json({ ok: true })
})

projectRoutes.get('/cards/:id/comments', async (c) => {
  const { card } = await requireCard(c, c.req.param('id'), 'viewer')
  return c.json({ comments: await listCardComments(c.env.DB, card.id, card.boardId) })
})

projectRoutes.post('/cards/:id/comments', async (c) => {
  const { card, userId } = await requireCard(c, c.req.param('id'), 'commenter')
  const input = await projectBody(c, ProjectCommentCreateSchema)
  const comment = await createProjectComment(c.env.DB, card, userId, input, Date.now())
  await notifyProjectComment(c.env.DB, c.env, { boardId: card.boardId, cardId: card.id, cardTitle: card.title, body: input.body, authorId: userId }).catch(() => { /* best-effort: a refused mention notice must not refuse the comment */ })
  return c.json({ comment }, 201)
})

projectRoutes.patch('/comments/:id', async (c) => {
  const { comment, userId } = await requireComment(c, c.req.param('id'), 'commenter')
  if (comment.authorId !== userId) throw ApiError.forbidden()
  const input = await projectBody(c, ProjectCommentPatchSchema)
  return c.json({ comment: await patchProjectComment(c.env.DB, comment, input.body, Date.now()) })
})

projectRoutes.delete('/comments/:id', async (c) => {
  const { comment, userId } = await requireComment(c, c.req.param('id'), 'commenter')
  if (comment.authorId !== userId) throw ApiError.forbidden()
  await softDeleteProjectComment(c.env.DB, comment, userId, Date.now())
  return c.json({ ok: true })
})

projectRoutes.post('/subscriptions', async (c) => {
  const userId = projectUserId(c)
  const input = await projectBody(c, ProjectSubscriptionCreateSchema, JSON_BODY_LIMITS.small)
  if (input.blockType === 'board') await requireBoard(c, input.blockId, 'viewer')
  else await requireCard(c, input.blockId, 'viewer')
  return c.json({ subscription: await subscribeProject(c.env.DB, userId, input.blockType, input.blockId, Date.now()) }, 201)
})

projectRoutes.get('/subscriptions', async (c) => {
  return c.json({ subscriptions: await listProjectSubscriptions(c.env.DB, projectUserId(c)) })
})

projectRoutes.delete('/subscriptions/:blockId', async (c) => {
  await unsubscribeProject(c.env.DB, projectUserId(c), c.req.param('blockId'), Date.now())
  return c.json({ ok: true })
})

}
