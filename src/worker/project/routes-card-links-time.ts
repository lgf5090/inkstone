import type { Hono } from 'hono'
import type { AppBindings } from '../env'
import { ProjectCardLinkSchema, ProjectTimeEntryCreateSchema, ProjectTimeEntryPatchSchema, ProjectTodoLinkSchema } from '@shared/project/validation'
import { ApiError } from '../lib/errors'
import { JSON_BODY_LIMITS } from '../lib/request'
import { projectBody, projectUserId, requireCard } from './auth'
import { addCardLink, getCardTodoLink, linkCardTodo, listCardLinks, removeCardLink, unlinkCardTodo } from './enhance'
import { createManualTime, deleteTimeEntry, listCardTime, startCardTime, stopCardTime, updateTimeEntry } from './time'

export function registerProjectCardLinksTimeRoutes(projectRoutes: Hono<AppBindings>): void {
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
}