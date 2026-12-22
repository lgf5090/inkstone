/** Project board base route registration. */
import type { Hono } from 'hono'
import type { AppBindings } from '../env'
import { PROJECT_LIMITS } from '@shared/project/limits'
import { ProjectBoardCreateSchema, ProjectBoardFromTemplateSchema, ProjectBoardPatchSchema, ProjectBatchDeleteSchema, ProjectBatchSchema, ProjectCardCreateSchema, ProjectCardMarksSchema, ProjectDefaultViewPutSchema, ProjectViewCreateSchema } from '@shared/project/validation'
import { ApiError } from '../lib/errors'
import { JSON_BODY_LIMITS } from '../lib/request'
import { consumeAttemptBudget } from '../lib/throttle'
import { projectBody, projectUserId, requireBoard, requireBoardOwner } from './auth'
import { batchDeleteProjectBoard, batchPatchProjectBoard, projectBatchStatementCount } from './batch'
import { assertProjectBatchStatementLimit } from './d1'
import { projectBoardCursor, readAllProjectBoardBundle, readProjectBoardBundle } from './bundle'
import { createProjectCard } from './cards'
import { duplicateProjectBoard } from './duplicate'
import { createProjectBoard, getProjectBoardRow, patchProjectBoard, readBoardProperties, readProjectPropertyRevision, softDeleteProjectBoard, undeleteProjectBoard } from './boards'
import { readProjectCardMarks, readProjectDefaultView, writeProjectCardMarks, writeProjectDefaultView } from './preferences'
import { assertProjectValuesWritable } from './property-access'
import { assertProjectRelationValues, projectRelationTargets } from './relations'
import { createBoardFromTemplate, listProjectTemplates, saveBoardAsTemplate } from './templates'
import { createProjectView } from './views'
import { projectCardForRole, projectPropertiesForRole } from './visibility'
import { commitProjectRequestVersions, prepareProjectRequestVersions } from './routes-support'
import { registerProjectBoardOverviewRoutes } from './routes-board-overview'
import { registerProjectCardLinksTimeRoutes } from './routes-card-links-time'
import { registerProjectBoardFilesRoutes } from './routes-board-files'

export function registerProjectBoardRoutes(projectRoutes: Hono<AppBindings>): void {
registerProjectBoardOverviewRoutes(projectRoutes)
registerProjectCardLinksTimeRoutes(projectRoutes)
registerProjectBoardFilesRoutes(projectRoutes)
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
