/** Project board route registration for collaboration, integrations, automation, and members. */
import type { Hono } from 'hono'
import type { AppBindings } from '../env'
import { projectBoardToCsv } from '@shared/project/csv'
import { ProjectApiTokenCreateSchema, ProjectSprintCreateSchema, ProjectSprintPatchSchema, ProjectWebhookCreateSchema, ProjectWebhookPatchSchema, ProjectMemberAddSchema, ProjectMemberPatchSchema, ProjectAutomationCreateSchema, ProjectAutomationPatchSchema, ProjectSharePutSchema, ProjectIntegrationCreateSchema, ProjectIntegrationPatchSchema } from '@shared/project/validation'
import { ApiError } from '../lib/errors'
import { assertDeclaredBodySize, FORM_BODY_LIMITS, JSON_BODY_LIMITS, readBytesWithinLimit } from '../lib/request'
import { consumeAttemptBudget } from '../lib/throttle'
import { exportProjectBoardArchive, importProjectAccountArchive, importProjectBoardArchive } from './archive'
import { projectBody, projectUserId, requireBoard, requireBoardOwner, requireCard } from './auth'
import { createProjectApiToken, listProjectApiTokens, revokeProjectApiToken } from './tokens'
import { createProjectWebhook, deleteProjectWebhook, listProjectWebhooks, patchProjectWebhook } from './webhooks'
import { createProjectSprint, deleteProjectSprint, getProjectSprint, listProjectSprints, patchProjectSprint, readSprintDetail, setCardSprint } from './sprints'
import { readAllProjectBoardBundle } from './bundle'
import { getProjectCardRow } from './cards'
import { projectBoardMetadata, readBoardProperties } from './boards'
import { addProjectMember, joinProjectBoard, leaveProjectBoard, listProjectMembers, listProjectPeople, removeProjectMember, setProjectMemberRole } from './members'
import { deleteProjectShare, getProjectShare, putProjectShare } from './shares'
import { createProjectAutomation, deleteProjectAutomation, listProjectAutomations, patchProjectAutomation } from './automations'
import { projectPropertiesForRole } from './visibility'
import { createProjectExternalIssue, deleteProjectIntegration, listProjectExternalLinks, listProjectIntegrations, patchProjectIntegration, saveProjectIntegration } from './integrations'
import { projectExportFilename } from './routes-support'

export function registerProjectBoardSettingsRoutes(projectRoutes: Hono<AppBindings>): void {
projectRoutes.get('/boards/:id/share', async (c) => {
  const { board, userId } = await requireBoardOwner(c, c.req.param('id'))
  return c.json({ share: await getProjectShare(c.env.DB, board.id, userId) })
})

projectRoutes.put('/boards/:id/share', async (c) => {
  const { board, userId } = await requireBoardOwner(c, c.req.param('id'))
  const input = await projectBody(c, ProjectSharePutSchema, JSON_BODY_LIMITS.small)
  return c.json({ share: await putProjectShare(c.env.DB, board, userId, input, Date.now()) })
})

projectRoutes.delete('/boards/:id/share', async (c) => {
  const { board, userId } = await requireBoardOwner(c, c.req.param('id'))
  await deleteProjectShare(c.env.DB, board.id, userId)
  return c.json({ ok: true })
})

projectRoutes.get('/boards/:id/integrations', async (c) => {
  const { board } = await requireBoard(c, c.req.param('id'), 'viewer')
  return c.json({ integrations: await listProjectIntegrations(c.env.DB, board.id) })
})

projectRoutes.post('/boards/:id/integrations', async (c) => {
  const { board, userId } = await requireBoard(c, c.req.param('id'), 'admin')
  await consumeAttemptBudget(c.env.DB, [{ key: `project-integration-create:${userId}`, maxAttempts: 20, windowMs: 60 * 60 * 1000 }])
  const input = await projectBody(c, ProjectIntegrationCreateSchema, JSON_BODY_LIMITS.small)
  const integration = await saveProjectIntegration(c.env.DB, c.env, board.id, userId, input, Date.now())
  return c.json({ integration }, 201)
})

projectRoutes.patch('/boards/:id/integrations/:integrationId', async (c) => {
  const { board } = await requireBoard(c, c.req.param('id'), 'admin')
  const input = await projectBody(c, ProjectIntegrationPatchSchema, JSON_BODY_LIMITS.small)
  const integration = await patchProjectIntegration(c.env.DB, board.id, c.req.param('integrationId'), input.enabled, Date.now())
  if (!integration) throw ApiError.notFound('Integration not found')
  return c.json({ integration })
})

projectRoutes.delete('/boards/:id/integrations/:integrationId', async (c) => {
  const { board } = await requireBoard(c, c.req.param('id'), 'admin')
  await deleteProjectIntegration(c.env.DB, board.id, c.req.param('integrationId'))
  return c.json({ ok: true })
})

projectRoutes.get('/cards/:id/external-links', async (c) => {
  const { card } = await requireCard(c, c.req.param('id'), 'viewer')
  return c.json({ links: await listProjectExternalLinks(c.env.DB, card.id) })
})

projectRoutes.post('/cards/:id/external-links/:provider', async (c) => {
  const { card, userId } = await requireCard(c, c.req.param('id'), 'editor')
  const provider = c.req.param('provider')
  if (provider !== 'github' && provider !== 'jira') throw ApiError.badRequest('Unsupported integration provider')
  await consumeAttemptBudget(c.env.DB, [{ key: `project-external-link:${userId}`, maxAttempts: 30, windowMs: 60 * 60 * 1000 }])
  const link = await createProjectExternalIssue(c.env.DB, c.env, card, provider)
  return c.json({ link }, 201)
})

projectRoutes.get('/boards/:id/automations', async (c) => {
  const { board } = await requireBoard(c, c.req.param('id'), 'viewer')
  return c.json({ automations: await listProjectAutomations(c.env.DB, board.id) })
})

projectRoutes.post('/boards/:id/automations', async (c) => {
  const { board, userId } = await requireBoard(c, c.req.param('id'), 'admin')
  const input = await projectBody(c, ProjectAutomationCreateSchema, JSON_BODY_LIMITS.small)
  return c.json({ automation: await createProjectAutomation(c.env.DB, board.id, userId, input, Date.now()) }, 201)
})

projectRoutes.patch('/boards/:id/automations/:ruleId', async (c) => {
  const { board } = await requireBoard(c, c.req.param('id'), 'admin')
  const input = await projectBody(c, ProjectAutomationPatchSchema, JSON_BODY_LIMITS.small)
  const automation = await patchProjectAutomation(c.env.DB, board.id, c.req.param('ruleId'), input, Date.now())
  if (!automation) throw ApiError.notFound('Automation not found')
  return c.json({ automation })
})

projectRoutes.delete('/boards/:id/automations/:ruleId', async (c) => {
  const { board } = await requireBoard(c, c.req.param('id'), 'admin')
  await deleteProjectAutomation(c.env.DB, board.id, c.req.param('ruleId'))
  return c.json({ ok: true })
})

/** Account-level machine credentials; the plaintext secret is returned once, at creation only. */
projectRoutes.get('/tokens', async (c) => {
  return c.json({ tokens: await listProjectApiTokens(c.env.DB, projectUserId(c)) })
})

projectRoutes.post('/tokens', async (c) => {
  const userId = projectUserId(c)
  await consumeAttemptBudget(c.env.DB, [{ key: `project-token-create:${userId}`, maxAttempts: 20, windowMs: 60 * 60 * 1000 }])
  const input = await projectBody(c, ProjectApiTokenCreateSchema, JSON_BODY_LIMITS.small)
  if (input.boardId) await requireBoard(c, input.boardId, 'admin')
  return c.json(await createProjectApiToken(c.env.DB, userId, input, Date.now()), 201)
})

projectRoutes.delete('/tokens/:id', async (c) => {
  const revoked = await revokeProjectApiToken(c.env.DB, projectUserId(c), c.req.param('id'), Date.now())
  if (!revoked) throw ApiError.notFound('Token not found')
  return c.json({ ok: true })
})

projectRoutes.get('/boards/:id/webhooks', async (c) => {
  const { board } = await requireBoard(c, c.req.param('id'), 'admin')
  return c.json({ webhooks: await listProjectWebhooks(c.env.DB, board.id) })
})

projectRoutes.post('/boards/:id/webhooks', async (c) => {
  const { board, userId } = await requireBoard(c, c.req.param('id'), 'admin')
  await consumeAttemptBudget(c.env.DB, [{ key: `project-webhook-create:${userId}`, maxAttempts: 20, windowMs: 60 * 60 * 1000 }])
  const input = await projectBody(c, ProjectWebhookCreateSchema, JSON_BODY_LIMITS.small)
  return c.json(await createProjectWebhook(c.env.DB, c.env, board.id, userId, input, Date.now()), 201)
})

projectRoutes.patch('/boards/:id/webhooks/:hookId', async (c) => {
  const { board } = await requireBoard(c, c.req.param('id'), 'admin')
  const input = await projectBody(c, ProjectWebhookPatchSchema, JSON_BODY_LIMITS.small)
  const webhook = await patchProjectWebhook(c.env.DB, board.id, c.req.param('hookId'), input, Date.now())
  if (!webhook) throw ApiError.notFound('Webhook not found')
  return c.json({ webhook })
})

projectRoutes.delete('/boards/:id/webhooks/:hookId', async (c) => {
  const { board } = await requireBoard(c, c.req.param('id'), 'admin')
  await deleteProjectWebhook(c.env.DB, board.id, c.req.param('hookId'))
  return c.json({ ok: true })
})

projectRoutes.get('/boards/:id/sprints', async (c) => {
  const { board } = await requireBoard(c, c.req.param('id'), 'viewer')
  return c.json({ sprints: await listProjectSprints(c.env.DB, board.id) })
})

projectRoutes.post('/boards/:id/sprints', async (c) => {
  const { board, userId } = await requireBoard(c, c.req.param('id'), 'editor')
  const input = await projectBody(c, ProjectSprintCreateSchema, JSON_BODY_LIMITS.small)
  return c.json({ sprint: await createProjectSprint(c.env.DB, board.id, userId, input, Date.now()) }, 201)
})

projectRoutes.get('/boards/:id/sprints/:sprintId', async (c) => {
  const { board, role } = await requireBoard(c, c.req.param('id'), 'viewer')
  const detail = await readSprintDetail(c.env.DB, board, role, c.req.param('sprintId'), Date.now(), projectUserId(c))
  if (!detail) throw ApiError.notFound('Sprint not found')
  return c.json(detail)
})

projectRoutes.patch('/boards/:id/sprints/:sprintId', async (c) => {
  const { board } = await requireBoard(c, c.req.param('id'), 'editor')
  const input = await projectBody(c, ProjectSprintPatchSchema, JSON_BODY_LIMITS.small)
  const sprint = await patchProjectSprint(c.env.DB, board.id, c.req.param('sprintId'), input, Date.now())
  if (!sprint) throw ApiError.notFound('Sprint not found')
  return c.json({ sprint })
})

projectRoutes.delete('/boards/:id/sprints/:sprintId', async (c) => {
  const { board } = await requireBoard(c, c.req.param('id'), 'editor')
  await deleteProjectSprint(c.env.DB, board.id, c.req.param('sprintId'), Date.now())
  return c.json({ ok: true })
})

projectRoutes.put('/boards/:id/sprints/:sprintId/cards/:cardId', async (c) => {
  const { board } = await requireBoard(c, c.req.param('id'), 'editor')
  const sprintId = c.req.param('sprintId')
  const sprint = await getProjectSprint(c.env.DB, board.id, sprintId)
  if (!sprint) throw ApiError.notFound('Sprint not found')
  const cardId = c.req.param('cardId')
  const card = await getProjectCardRow(c.env.DB, cardId)
  if (!card || card.board_id !== board.id || card.delete_at !== 0) throw ApiError.notFound('Card not found')
  await setCardSprint(c.env.DB, board.id, cardId, sprintId, Date.now())
  return c.json({ ok: true })
})

projectRoutes.delete('/boards/:id/sprints/:sprintId/cards/:cardId', async (c) => {
  const { board } = await requireBoard(c, c.req.param('id'), 'editor')
  const sprintId = c.req.param('sprintId')
  const sprint = await getProjectSprint(c.env.DB, board.id, sprintId)
  if (!sprint) throw ApiError.notFound('Sprint not found')
  const cardId = c.req.param('cardId')
  const edge = await c.env.DB.prepare(
    'SELECT 1 FROM project_sprint_cards WHERE board_id = ?1 AND sprint_id = ?2 AND card_id = ?3',
  ).bind(board.id, sprintId, cardId).first()
  if (!edge) throw ApiError.notFound('Card is not in this sprint')
  await setCardSprint(c.env.DB, board.id, cardId, null, Date.now())
  return c.json({ ok: true })
})

projectRoutes.get('/boards/:id/properties', async (c) => {
  const { board, role } = await requireBoard(c, c.req.param('id'), 'viewer')
  return c.json({ properties: projectPropertiesForRole(await readBoardProperties(c.env.DB, board.id), role) })
})

projectRoutes.get('/boards/:id/metadata', async (c) => {
  const { board } = await requireBoard(c, c.req.param('id'), 'viewer')
  return c.json(await projectBoardMetadata(c.env.DB, board.id))
})

projectRoutes.get('/boards/:id/archive', async (c) => {
  const { board, role, userId } = await requireBoard(c, c.req.param('id'), 'viewer')
  await consumeAttemptBudget(c.env.DB, [{ key: `project-board-archive:${userId}`, maxAttempts: 30, windowMs: 60 * 60 * 1000 }])
  const archive = await exportProjectBoardArchive(c.env.DB, { r2: c.env.FILES, kv: c.env.FILES_KV }, board, role, projectUserId(c))
  return new Response(archive.body, {
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${projectExportFilename(board.id, 'boardarchive')}"`,
      'Content-Length': String(archive.size),
      'Cache-Control': 'private, no-store',
    },
  })
})

projectRoutes.get('/boards/:id/csv', async (c) => {
  const { board, role } = await requireBoard(c, c.req.param('id'), 'viewer')
  const bundle = await readAllProjectBoardBundle(c.env.DB, board, role, projectUserId(c))
  return new Response(projectBoardToCsv(bundle), {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${projectExportFilename(board.id, 'csv')}"`,
    },
  })
})

projectRoutes.post('/boards/import', async (c) => {
  const userId = projectUserId(c)
  await consumeAttemptBudget(c.env.DB, [{ key: `project-import:${userId}`, maxAttempts: 20, windowMs: 60 * 60 * 1000 }])
  assertDeclaredBodySize(c.req, FORM_BODY_LIMITS.import)
  const bytes = await readBytesWithinLimit(c.req.raw.body, FORM_BODY_LIMITS.import)
  return c.json(await importProjectBoardArchive(c.env.DB, { r2: c.env.FILES, kv: c.env.FILES_KV }, userId, bytes, Date.now()), 201)
})

projectRoutes.post('/boards/import-account', async (c) => {
  const userId = projectUserId(c)
  await consumeAttemptBudget(c.env.DB, [{ key: `project-import-account:${userId}`, maxAttempts: 10, windowMs: 60 * 60 * 1000 }])
  assertDeclaredBodySize(c.req, FORM_BODY_LIMITS.import)
  const bytes = await readBytesWithinLimit(c.req.raw.body, FORM_BODY_LIMITS.import)
  return c.json({ boards: await importProjectAccountArchive(c.env.DB, { r2: c.env.FILES, kv: c.env.FILES_KV }, userId, bytes, Date.now()) }, 201)
})

projectRoutes.get('/boards/:id/members', async (c) => {
  const { board } = await requireBoard(c, c.req.param('id'), 'viewer')
  const members = await listProjectMembers(c.env.DB, board.id)
  const people = await listProjectPeople(c.env.DB, members.map((member) => member.userId))
  return c.json({ members, people })
})

projectRoutes.post('/boards/:id/members', async (c) => {
  const { board, userId } = await requireBoard(c, c.req.param('id'), 'admin')
  await consumeAttemptBudget(c.env.DB, [{ key: `project-member-add:${userId}`, maxAttempts: 20, windowMs: 60 * 60 * 1000 }])
  const input = await projectBody(c, ProjectMemberAddSchema, JSON_BODY_LIMITS.small)
  const member = await addProjectMember(c.env.DB, board, input.username, input.role, Date.now())
  return c.json({ member }, 201)
})

projectRoutes.patch('/boards/:id/members/:userId', async (c) => {
  const { board } = await requireBoard(c, c.req.param('id'), 'admin')
  const input = await projectBody(c, ProjectMemberPatchSchema, JSON_BODY_LIMITS.small)
  const member = await setProjectMemberRole(c.env.DB, board, c.req.param('userId'), input.role, Date.now())
  return c.json({ member })
})

projectRoutes.delete('/boards/:id/members/:userId', async (c) => {
  const { board } = await requireBoard(c, c.req.param('id'), 'admin')
  await removeProjectMember(c.env.DB, board, c.req.param('userId'))
  return c.json({ ok: true })
})

projectRoutes.post('/boards/:id/join', async (c) => {
  const { board, userId } = await requireBoard(c, c.req.param('id'), 'viewer')
  return c.json(await joinProjectBoard(c.env.DB, board, userId, Date.now()))
})

projectRoutes.post('/boards/:id/leave', async (c) => {
  const { board, userId } = await requireBoard(c, c.req.param('id'), 'viewer')
  await leaveProjectBoard(c.env.DB, board, userId)
  return c.json({ ok: true })
})
}
