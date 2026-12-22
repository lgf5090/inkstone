/** Registers project card detail, view, content and version routes. */
import type { Hono } from 'hono'
import type { AppBindings } from '../env'
import { isProjectId } from '@shared/project/limits'
import { ProjectBoardFromTemplateSchema, ProjectCardMoveSchema, ProjectCardPatchSchema, ProjectCardVersionRestoreSchema, ProjectContentCreateSchema, ProjectContentMoveSchema, ProjectContentPatchSchema, ProjectCardNoteLinkSchema, ProjectViewPatchSchema } from '@shared/project/validation'
import { ApiError } from '../lib/errors'
import { JSON_BODY_LIMITS } from '../lib/request'
import { projectBody, projectUserId, requireBoard, requireCard, requireContent, requireView } from './auth'
import { getProjectCardVersion, listProjectCardVersions, prepareProjectCardVersions, redactProjectCardVersion, restoreProjectCardVersion } from './versions'
import { rowToComment, rowToContent } from './bundle'
import { getProjectCard, patchProjectCard, softDeleteProjectCard, undeleteProjectCard } from './cards'
import { createProjectContent, getProjectContent, moveProjectContent, patchProjectContent, softDeleteProjectContent, undeleteProjectContent } from './contents'
import { duplicateProjectCard } from './duplicate'
import { moveProjectCard } from './move'
import { readBoardProperties } from './boards'
import { applyCardValueEffects, createCardFromTemplate, saveCardAsTemplate } from './enhance'
import { assertProjectValuesWritable } from './property-access'
import { assertProjectRelationValues, listBackReferences, listRelationOptions, projectRelationTargets, projectRelationBoardIds, rebuildBoardRelations } from './relations'
import { duplicateProjectView, getProjectView, patchProjectView, softDeleteProjectView, undeleteProjectView } from './views'
import { projectCardForRole } from './visibility'
import { listCardNotes, linkCardNote } from './card-notes'
import { syncProjectCalendarLinksForCard } from './project-calendar'
import { syncProjectExternalLinksForCard } from './integrations'
import { commitProjectRequestVersions, prepareProjectRequestVersions } from './routes-support'

export function registerProjectCardDetailRoutes(projectRoutes: Hono<AppBindings>): void {
projectRoutes.get('/cards/:id', async (c) => {
  const { card } = await requireCard(c, c.req.param('id'), 'viewer')
  return c.json({ card })
})

projectRoutes.get('/cards/:id/detail', async (c) => {
  const { card } = await requireCard(c, c.req.param('id'), 'viewer')
  const [contents, comments] = await Promise.all([
    c.env.DB.prepare('SELECT * FROM project_card_contents WHERE card_id = ?1 AND board_id = ?2 AND delete_at = 0 ORDER BY position, id').bind(card.id, card.boardId).all<Parameters<typeof rowToContent>[0]>(),
    c.env.DB.prepare('SELECT * FROM project_comments WHERE card_id = ?1 AND board_id = ?2 AND delete_at = 0 ORDER BY create_at, id').bind(card.id, card.boardId).all<Parameters<typeof rowToComment>[0]>(),
  ])
  return c.json({ contents: contents.results.map(rowToContent), comments: comments.results.map(rowToComment) })
})

projectRoutes.patch('/cards/:id', async (c) => {
  const { rawCard, board, userId, role } = await requireCard(c, c.req.param('id'), 'editor')
  const patch = await projectBody(c, ProjectCardPatchSchema)
  const properties = await readBoardProperties(c.env.DB, rawCard.boardId)
  await assertProjectValuesWritable(c.env.DB, rawCard.boardId, role, patch.values)
  await assertProjectRelationValues(c.env.DB, properties, patch.values, userId)
  const versions = await prepareProjectRequestVersions(c, patch)
  const now = Date.now()
  const updated = await patchProjectCard(c.env.DB, rawCard, patch, userId, now, projectRelationTargets(properties))
  await commitProjectRequestVersions(c, versions)
  const fresh = patch.values !== undefined
    ? await applyCardValueEffects(c.env.DB, c.env, board, rawCard, updated, properties, userId, now)
    : updated
  await syncProjectCalendarLinksForCard(c.env.DB, rawCard, fresh, userId, now)
  const externalSync = syncProjectExternalLinksForCard(c.env.DB, c.env, fresh)
  externalSync.catch((error: unknown) => console.warn('[inkstone] project external issue dispatch failed:', error instanceof Error ? error.message : error))
  try { c.executionCtx?.waitUntil(externalSync) } catch { /* no ExecutionContext in tests */ }
  return c.json({ card: projectCardForRole(fresh, properties, role) })
})

projectRoutes.delete('/cards/:id', async (c) => {
  const { card, userId } = await requireCard(c, c.req.param('id'), 'editor')
  const versions = await prepareProjectRequestVersions(c, undefined)
  await softDeleteProjectCard(c.env.DB, card.id, userId, Date.now())
  await commitProjectRequestVersions(c, versions)
  return c.json({ ok: true })
})

projectRoutes.post('/cards/:id/undelete', async (c) => {
  const { card, board, userId, role } = await requireCard(c, c.req.param('id'), 'editor', { allowDeleted: true })
  const now = Date.now()
  await undeleteProjectCard(c.env.DB, card.id, userId, now)
  const relatedBoardIds = new Set([board.id, ...await projectRelationBoardIds(c.env.DB, card.id)])
  for (const relatedBoardId of relatedBoardIds) {
    await rebuildBoardRelations(c.env.DB, relatedBoardId, await readBoardProperties(c.env.DB, relatedBoardId), now)
  }
  const restored = await getProjectCard(c.env.DB, card.id)
  const properties = await readBoardProperties(c.env.DB, board.id)
  return c.json({ card: projectCardForRole(restored!, properties, role) })
})

projectRoutes.get('/boards/:id/relation-cards', async (c) => {
  const boardId = c.req.param('id')
  if (!isProjectId(boardId)) throw ApiError.badRequest('invalid board id')
  return c.json({ cards: await listRelationOptions(c.env.DB, boardId, projectUserId(c), 200) })
})

projectRoutes.get('/cards/:id/relations', async (c) => {
  const { card } = await requireCard(c, c.req.param('id'), 'viewer')
  return c.json({ references: await listBackReferences(c.env.DB, card.id, projectUserId(c)) })
})

projectRoutes.post('/cards/:id/duplicate', async (c) => {
  const { card, userId } = await requireCard(c, c.req.param('id'), 'editor')
  return c.json({ card: await duplicateProjectCard(c.env.DB, card, userId, Date.now()) }, 201)
})

projectRoutes.post('/cards/:id/move', async (c) => {
  const { card, userId, role } = await requireCard(c, c.req.param('id'), 'editor')
  const input = await projectBody(c, ProjectCardMoveSchema, JSON_BODY_LIMITS.small)
  const target = await requireBoard(c, input.targetBoardId, 'editor')
  const moved = await moveProjectCard(c.env.DB, card, input.targetBoardId, userId, Date.now(), role, target.role)
  const properties = await readBoardProperties(c.env.DB, moved.boardId)
  return c.json({ card: projectCardForRole(moved, properties, target.role) })
})

projectRoutes.post('/cards/:id/save-as-template', async (c) => {
  const { card } = await requireCard(c, c.req.param('id'), 'editor')
  await saveCardAsTemplate(c.env.DB, card.id, Date.now())
  return c.json({ ok: true })
})

projectRoutes.post('/boards/:id/cards/from-template', async (c) => {
  const { board, userId, role } = await requireBoard(c, c.req.param('id'), 'editor')
  const input = await projectBody(c, ProjectBoardFromTemplateSchema, JSON_BODY_LIMITS.small)
  const properties = await readBoardProperties(c.env.DB, board.id)
  const card = await createCardFromTemplate(c.env.DB, board, userId, input.templateId, Date.now(), { properties, role })
  return c.json({ card: projectCardForRole(card, properties, role) }, 201)
})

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

projectRoutes.get('/cards/:id/notes', async (c) => {
  const { card } = await requireCard(c, c.req.param('id'), 'viewer')
  return c.json({ notes: await listCardNotes(c.env.DB, card.id, projectUserId(c)) })
})

projectRoutes.post('/cards/:id/notes', async (c) => {
  const { card } = await requireCard(c, c.req.param('id'), 'editor')
  const input = await projectBody(c, ProjectCardNoteLinkSchema)
  const note = await linkCardNote(c.env.DB, card.id, input.noteId, projectUserId(c), Date.now())
  return c.json({ note }, 201)
})
}
