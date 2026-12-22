import type { Hono } from 'hono'
import type { AppBindings } from '../env'
import { ProjectCardVersionRestoreSchema, ProjectContentCreateSchema, ProjectContentMoveSchema, ProjectContentPatchSchema, ProjectViewPatchSchema } from '@shared/project/validation'
import { ApiError } from '../lib/errors'
import { JSON_BODY_LIMITS } from '../lib/request'
import { projectBody, requireCard, requireContent, requireView } from './auth'
import { getProjectCardVersion, listProjectCardVersions, prepareProjectCardVersions, redactProjectCardVersion, restoreProjectCardVersion } from './versions'
import { createProjectContent, getProjectContent, moveProjectContent, patchProjectContent, softDeleteProjectContent, undeleteProjectContent } from './contents'
import { readBoardProperties } from './boards'
import { duplicateProjectView, getProjectView, patchProjectView, softDeleteProjectView, undeleteProjectView } from './views'
import { projectCardForRole } from './visibility'
import { syncProjectCalendarLinksForCard } from './project-calendar'
import { commitProjectRequestVersions, prepareProjectRequestVersions } from './routes-support'

export function registerProjectContentViewRoutes(projectRoutes: Hono<AppBindings>): void {
projectRoutes.get('/views/:id', async (c) => {
  const { view } = await requireView(c, c.req.param('id'), 'viewer')
  return c.json({ view })
})

projectRoutes.patch('/views/:id', async (c) => {
  const { view, userId } = await requireView(c, c.req.param('id'), 'editor')
  const patch = await projectBody(c, ProjectViewPatchSchema)
  return c.json({ view: await patchProjectView(c.env.DB, view, patch, userId, Date.now()) })
})

projectRoutes.delete('/views/:id', async (c) => {
  const { view, userId } = await requireView(c, c.req.param('id'), 'editor')
  await softDeleteProjectView(c.env.DB, view.id, userId, Date.now())
  return c.json({ ok: true })
})

projectRoutes.post('/views/:id/undelete', async (c) => {
  const { view, userId } = await requireView(c, c.req.param('id'), 'editor', { allowDeleted: true })
  await undeleteProjectView(c.env.DB, view.id, userId, Date.now())
  return c.json({ view: await getProjectView(c.env.DB, view.id) })
})

projectRoutes.post('/views/:id/duplicate', async (c) => {
  const { view, userId } = await requireView(c, c.req.param('id'), 'editor')
  return c.json({ view: await duplicateProjectView(c.env.DB, view, userId, Date.now()) }, 201)
})

projectRoutes.post('/cards/:id/contents', async (c) => {
  const { card, userId } = await requireCard(c, c.req.param('id'), 'editor')
  const input = await projectBody(c, ProjectContentCreateSchema)
  const versions = await prepareProjectRequestVersions(c, input)
  const content = await createProjectContent(c.env.DB, card, userId, input, Date.now())
  await commitProjectRequestVersions(c, versions)
  return c.json({ content }, 201)
})

projectRoutes.get('/contents/:id', async (c) => {
  const { content } = await requireContent(c, c.req.param('id'), 'viewer')
  return c.json({ content })
})

projectRoutes.patch('/contents/:id', async (c) => {
  const { content, userId } = await requireContent(c, c.req.param('id'), 'editor')
  const patch = await projectBody(c, ProjectContentPatchSchema)
  const versions = await prepareProjectRequestVersions(c, patch)
  const updated = await patchProjectContent(c.env.DB, content, patch, userId, Date.now())
  await commitProjectRequestVersions(c, versions)
  return c.json({ content: updated })
})

projectRoutes.delete('/contents/:id', async (c) => {
  const { content, userId } = await requireContent(c, c.req.param('id'), 'editor')
  const versions = await prepareProjectRequestVersions(c, undefined)
  await softDeleteProjectContent(c.env.DB, content, userId, Date.now())
  await commitProjectRequestVersions(c, versions)
  return c.json({ ok: true })
})

projectRoutes.post('/contents/:id/undelete', async (c) => {
  const { content, userId } = await requireContent(c, c.req.param('id'), 'editor', { allowDeleted: true })
  const versions = await prepareProjectRequestVersions(c, undefined)
  await undeleteProjectContent(c.env.DB, content, userId, Date.now())
  await commitProjectRequestVersions(c, versions)
  return c.json({ content: await getProjectContent(c.env.DB, content.id) })
})

projectRoutes.post('/contents/:id/move', async (c) => {
  const { content, userId } = await requireContent(c, c.req.param('id'), 'editor')
  const input = await projectBody(c, ProjectContentMoveSchema, JSON_BODY_LIMITS.small)
  const versions = await prepareProjectRequestVersions(c, input)
  const moved = await moveProjectContent(c.env.DB, content, input.targetId, input.where, userId, Date.now())
  await commitProjectRequestVersions(c, versions)
  return c.json({ content: moved })
})

projectRoutes.get('/cards/:id/versions', async (c) => {
  const { card } = await requireCard(c, c.req.param('id'), 'viewer')
  return c.json({ versions: await listProjectCardVersions(c.env.DB, card.id) })
})

projectRoutes.get('/cards/:id/versions/:versionId', async (c) => {
  const { card, role } = await requireCard(c, c.req.param('id'), 'viewer')
  const version = await getProjectCardVersion(c.env.DB, card.id, c.req.param('versionId'))
  if (!version) throw ApiError.notFound('Version not found')
  const properties = await readBoardProperties(c.env.DB, card.boardId)
  return c.json({ version: redactProjectCardVersion(version, properties, role) })
})

projectRoutes.post('/cards/:id/versions/:versionId/restore', async (c) => {
  const { card, board, userId, role } = await requireCard(c, c.req.param('id'), 'editor')
  const input = await projectBody(c, ProjectCardVersionRestoreSchema)
  if (input.expectedUpdateAt !== card.updateAt) throw ApiError.conflict('Card changed on another device')
  const version = await getProjectCardVersion(c.env.DB, card.id, c.req.param('versionId'))
  if (!version) throw ApiError.notFound('Version not found')
  const versionBackup = { drafts: await prepareProjectCardVersions(c.env.DB, [card.id]), actorId: userId }
  const now = Math.max(Date.now(), card.updateAt + 1)
  const restored = await restoreProjectCardVersion(c.env.DB, c.env, board, card, version, userId, now, role)
  await commitProjectRequestVersions(c, versionBackup)
  await syncProjectCalendarLinksForCard(c.env.DB, card, restored, userId, now)
  const properties = await readBoardProperties(c.env.DB, card.boardId)
  return c.json({ card: projectCardForRole(restored, properties, role) })
})
}