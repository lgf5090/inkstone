/** Project public route registration and handlers. */
import { Hono } from 'hono'
import { ProjectCardCreateSchema, ProjectCardPatchSchema, ProjectCategoryBoardHiddenSchema, ProjectCategoryBoardOrderSchema, ProjectCategoryCreateSchema, ProjectCategoryOrderSchema, ProjectCategoryPatchSchema, ProjectPublicIntakeSchema, ProjectGuestOpenSchema, ProjectGuestPatchSchema } from '@shared/project/validation'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { assertDeclaredBodySize, JSON_BODY_LIMITS, readBytesWithinLimit, readStreamTextWithinLimit, requestClientIp } from '../lib/request'
import { broadcastProjectChange } from './realtime'
import { projectBody, projectUserId, requireBoard } from './auth'
import type { ProjectActivityChange } from '@shared/project/model'
import { recordProjectActivityChanges } from './audit'
import { claimProjectWriteReceipt, completeProjectWriteReceipt, discardProjectWriteReceipt, projectWriteFingerprint, PROJECT_WRITE_CLAIM_TTL_MS, readProjectWriteReceipt } from './idempotency'
import { deliverProjectWebhook, enqueueProjectWebhookEvents } from './webhooks'
import { createProjectCardVersion } from './versions'
import { touchProjectBoard } from './bundle'
import { addBoardToCategory, createProjectCategory, deleteProjectCategory, listProjectCategories, listProjectCategoryBoards, patchProjectCategory, reorderCategoryBoards, reorderProjectCategories, setCategoryBoardHidden } from './categories'
import { createProjectCard, patchProjectCard } from './cards'
import { readBoardProperties } from './boards'
import { ProjectStore } from './store'
import { applyCardValueEffects, recordProjectActivity } from './enhance'
import { toICal } from '../subscriptions/calendar'
import { parseProjectDateValue, projectStampToDay } from '@shared/project/date'
import { readPublicProjectShare, authorizePublicProjectShare } from './shares'
import { assertPublicIntakeValues } from './intake'
import { createProjectIntakeGrant, openProjectGuestCard, readProjectIntakeGrant, assertProjectGuestValues } from './guests'
import { projectRelationTargets } from './relations'
/** Public read-only share reader: no session, the slug (plus optional password) is the capability. */
export const projectPublicRoutes = new Hono<AppBindings>()

projectPublicRoutes.get('/:slug/calendar.ics', async (c) => {
  const slug = c.req.param('slug').replace(/\.ics$/i, '')
  let password = c.req.query('password')
  const basic = /^Basic\s+(.+)$/i.exec(c.req.header('Authorization') ?? '')
  if (!password && basic) {
    let candidate: string | undefined
    try {
      const decoded = atob(basic[1]!.trim())
      const separator = decoded.indexOf(':')
      candidate = separator >= 0 ? decoded.slice(separator + 1) : decoded
    } catch {
      candidate = undefined
    }
    if (candidate) password = candidate
  }
  const bundle = await readPublicProjectShare(c.env.DB, slug, password, Date.now(), requestClientIp(c), { countView: false })
  const dateProperty = bundle.properties.find((property) => property.type === 'date')
  const events = dateProperty
    ? bundle.cards.flatMap((card) => {
      const parsed = parseProjectDateValue(card.values[dateProperty.id] ?? '')
      if (parsed?.from === undefined) return []
      const date = projectStampToDay(parsed.from, parsed.includeTime === true, parsed.timeZone)
      const day = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
      return [{ uid: `${card.id}@inkstone.project`, day, title: card.title || c.req.param('slug'), detail: bundle.board.title }]
    })
    : []
  return new Response(toICal(events, { name: bundle.board.title || 'Inkstone board', stamp: Date.now() }), {
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Robots-Tag': 'noindex',
    },
  })
})

projectPublicRoutes.post('/:slug', async (c) => {
  assertDeclaredBodySize(c.req, JSON_BODY_LIMITS.small)
  const raw = await readStreamTextWithinLimit(c.req.raw.body, JSON_BODY_LIMITS.small)
  if (raw === null) throw ApiError.tooLarge('The request body is too large')
  let password: string | undefined
  if (raw.trim()) {
    try {
      const parsed = JSON.parse(raw) as { password?: unknown }
      if (typeof parsed.password === 'string') password = parsed.password
    } catch {
      throw ApiError.badRequest('The request body is not valid JSON')
    }
  }
  const bundle = await readPublicProjectShare(c.env.DB, c.req.param('slug'), password, Date.now(), requestClientIp(c))
  c.header('Cache-Control', password === undefined ? 'public, max-age=30' : 'private, no-store')
  c.header('X-Robots-Tag', 'noindex')
  return c.json(bundle)
})

projectPublicRoutes.post('/:slug/intake', async (c) => {
  const key = c.req.header('Idempotency-Key')
  if (!key || !/^[A-Za-z0-9_-]{8,64}$/.test(key)) throw ApiError.badRequest('A valid Idempotency-Key is required')
  assertDeclaredBodySize(c.req, JSON_BODY_LIMITS.project)
  const bytes = await readBytesWithinLimit(c.req.raw.body, JSON_BODY_LIMITS.project)
  let raw: unknown
  try {
    raw = JSON.parse(new TextDecoder().decode(bytes)) as unknown
  } catch {
    throw ApiError.badRequest('The request body is not valid JSON')
  }
  const parsed = ProjectPublicIntakeSchema.safeParse(raw)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw ApiError.badRequest(issue ? `${issue.path.join('.')}: ${issue.message}` : 'Validation failed')
  }
  const input = parsed.data
  const slug = c.req.param('slug')
  const now = Date.now()
  const context = await authorizePublicProjectShare(c.env.DB, slug, input.password, now, requestClientIp(c), 'intake')
  const properties = await readBoardProperties(c.env.DB, context.board.id)
  await assertPublicIntakeValues(c.env.DB, context.board.id, properties, context.intake, input.values)
  const receiptUser = `public:intake:${slug}`
  const bodyHash = await projectWriteFingerprint(bytes.buffer as ArrayBuffer)
  const claim = {
    method: 'POST',
    path: `/api/project/public/${slug}/intake`,
    bodyHash,
    boardId: context.board.id,
    requiredRole: '' as const,
    ownerRequired: false,
  }
  let claimed = false
  for (let attempt = 0; attempt < 2; attempt += 1) {
    claimed = await claimProjectWriteReceipt(c.env.DB, receiptUser, key, claim, now)
    if (claimed) break
    const stored = await readProjectWriteReceipt(c.env.DB, receiptUser, key)
    if (stored?.state === 'legacy' || (stored?.state === 'pending' && now - stored.createdAt > PROJECT_WRITE_CLAIM_TTL_MS)) {
      await discardProjectWriteReceipt(c.env.DB, receiptUser, key)
      continue
    }
    if (!stored || stored.state !== 'complete') throw ApiError.conflict('Intake submission is already in progress')
    if (stored.method !== claim.method || stored.path !== claim.path || stored.bodyHash !== bodyHash || stored.boardId !== context.board.id) {
      throw ApiError.conflict('Idempotency key was already used for a different request')
    }
    return c.json(JSON.parse(stored.body) as { ok: true, cardId: string, editable: boolean }, 201)
  }
  if (!claimed) throw ApiError.conflict('Intake submission is already in progress')
  try {
    const cardInput = ProjectCardCreateSchema.parse({ title: input.title, values: input.values })
    const card = await createProjectCard(c.env.DB, context.board, 'public:intake', cardInput, now)
    let editToken: string | undefined
    if (context.intake.editable) {
      try {
        editToken = await createProjectIntakeGrant(c.env.DB, {
          cardId: card.id,
          boardId: card.boardId,
          shareSlug: slug,
          fieldIds: context.intake.propertyIds,
          expiresAt: context.row.expires_at,
          now,
        })
      } catch (error) {
        console.warn('[inkstone] public intake edit grant failed:', error instanceof Error ? error.message : error)
      }
    }
    const response = { ok: true as const, cardId: card.id, editable: editToken !== undefined }
    await completeProjectWriteReceipt(c.env.DB, receiptUser, key, 201, JSON.stringify(response), now)
    await touchProjectBoard(c.env.DB, context.board.id, now).catch((error: unknown) => {
      console.warn('[inkstone] public intake board cursor bump failed:', error instanceof Error ? error.message : error)
    })
    const schedule = (task: Promise<unknown>): void => {
      try { c.executionCtx?.waitUntil(task) } catch { /* no ExecutionContext in tests */ }
    }
    schedule(broadcastProjectChange(c.env, context.board.id, now, null, { entity: 'card', cardId: card.id }))
    const activity = (async () => {
      const activityId = await recordProjectActivity(c.env.DB, context.board.id, 'public:intake', 'post', card.id, 'Public intake created a card', now)
      await recordProjectActivityChanges(c.env.DB, activityId, context.board.id, 'public:intake', [{
        entity: 'card', entityId: card.id, field: 'created', newValue: true,
      }], now)
    })()
    schedule(activity)
    const webhook = enqueueProjectWebhookEvents(c.env.DB, context.board.id, 'card.created', {
      boardId: context.board.id, event: 'card.created', targetId: card.id, method: 'POST', path: c.req.path, at: now,
    }, now).then((ids) => Promise.all(ids.map((id) => deliverProjectWebhook(c.env.DB, c.env, id, now))))
    schedule(webhook)
    return c.json({ ...response, ...(editToken ? { editToken } : {}) }, 201)
  } catch (error) {
    await discardProjectWriteReceipt(c.env.DB, receiptUser, key)
    throw error
  }
})

projectPublicRoutes.post('/:slug/guest/open', async (c) => {
  const input = await projectBody(c, ProjectGuestOpenSchema)
  const now = Date.now()
  const slug = c.req.param('slug')
  const context = await authorizePublicProjectShare(c.env.DB, slug, input.password, now, requestClientIp(c), 'guest')
  const grant = await readProjectIntakeGrant(c.env.DB, slug, input.cardId, input.token, now)
  if (!grant || grant.card.boardId !== context.board.id) throw ApiError.notFound('Edit link not found')
  return c.json(await openProjectGuestCard(c.env.DB, context.board.id, grant.card, grant.fieldIds))
})

projectPublicRoutes.post('/:slug/guest', async (c) => {
  const key = c.req.header('Idempotency-Key')
  if (!key || !/^[A-Za-z0-9_-]{8,64}$/.test(key)) throw ApiError.badRequest('A valid Idempotency-Key is required')
  const input = await projectBody(c, ProjectGuestPatchSchema)
  const now = Date.now()
  const slug = c.req.param('slug')
  const context = await authorizePublicProjectShare(c.env.DB, slug, input.password, now, requestClientIp(c), 'guest')
  const grant = await readProjectIntakeGrant(c.env.DB, slug, input.cardId, input.token, now)
  if (!grant || grant.card.boardId !== context.board.id) throw ApiError.notFound('Edit link not found')
  const receiptUser = `public:guest:${slug}:${input.cardId}`
  const bodyHash = await projectWriteFingerprint(new TextEncoder().encode(JSON.stringify(input)).buffer as ArrayBuffer)
  const claim = {
    method: 'POST',
    path: `/api/project/public/${slug}/guest`,
    bodyHash,
    boardId: context.board.id,
    requiredRole: '' as const,
    ownerRequired: false,
  }
  let claimed = false
  for (let attempt = 0; attempt < 2; attempt += 1) {
    claimed = await claimProjectWriteReceipt(c.env.DB, receiptUser, key, claim, now)
    if (claimed) break
    const stored = await readProjectWriteReceipt(c.env.DB, receiptUser, key)
    if (stored?.state === 'legacy' || (stored?.state === 'pending' && now - stored.createdAt > PROJECT_WRITE_CLAIM_TTL_MS)) {
      await discardProjectWriteReceipt(c.env.DB, receiptUser, key)
      continue
    }
    if (!stored || stored.state !== 'complete') throw ApiError.conflict('Guest edit is already in progress')
    if (stored.method !== claim.method || stored.path !== claim.path || stored.bodyHash !== bodyHash || stored.boardId !== context.board.id) {
      throw ApiError.conflict('Idempotency key was already used for a different request')
    }
    return c.json(JSON.parse(stored.body) as { ok: true, cardId: string, updateAt: number }, 200)
  }
  if (!claimed) throw ApiError.conflict('Guest edit is already in progress')
  try {
    if (input.expectedUpdateAt !== grant.card.updateAt) throw ApiError.conflict('Card changed on another device')
    const properties = await readBoardProperties(c.env.DB, context.board.id)
    await assertProjectGuestValues(c.env.DB, context.board.id, properties, grant.fieldIds, input.values ?? {})
    await createProjectCardVersion(c.env.DB, grant.card.id, 'public:guest', now).catch((error: unknown) => {
      console.warn('[inkstone] public guest version snapshot failed:', error instanceof Error ? error.message : error)
    })
    const patch = ProjectCardPatchSchema.parse({ title: input.title, values: input.values })
    const updated = await patchProjectCard(c.env.DB, grant.card, patch, 'public:guest', now, projectRelationTargets(properties))
    await applyCardValueEffects(c.env.DB, c.env, context.board, grant.card, updated, properties, 'public:guest', now).catch((error: unknown) => {
      console.warn('[inkstone] public guest value effects failed:', error instanceof Error ? error.message : error)
    })
    const response = { ok: true as const, cardId: updated.id, updateAt: updated.updateAt }
    await completeProjectWriteReceipt(c.env.DB, receiptUser, key, 200, JSON.stringify(response), now)
    await touchProjectBoard(c.env.DB, context.board.id, now).catch((error: unknown) => {
      console.warn('[inkstone] public guest board cursor bump failed:', error instanceof Error ? error.message : error)
    })
    const changes: ProjectActivityChange[] = []
    if (input.title !== undefined && input.title !== grant.card.title) {
      changes.push({ entity: 'card', entityId: updated.id, field: 'title', oldValue: grant.card.title, newValue: input.title })
    }
    for (const [propertyId, value] of Object.entries(input.values ?? {})) {
      if (value === grant.card.values[propertyId]) continue
      changes.push({ entity: 'card', entityId: updated.id, field: `values.${propertyId}`, oldValue: '[redacted]', newValue: '[redacted]' })
    }
    const schedule = (task: Promise<unknown>): void => {
      try { c.executionCtx?.waitUntil(task) } catch { /* no ExecutionContext in tests */ }
    }
    schedule(broadcastProjectChange(c.env, context.board.id, now, null, { entity: 'card', cardId: updated.id }))
    const activity = (async () => {
      const activityId = await recordProjectActivity(c.env.DB, context.board.id, 'public:guest', 'patch', updated.id, 'Public guest edited a submission', now)
      await recordProjectActivityChanges(c.env.DB, activityId, context.board.id, 'public:guest', changes, now)
    })()
    schedule(activity)
    const webhook = enqueueProjectWebhookEvents(c.env.DB, context.board.id, 'card.updated', {
      boardId: context.board.id, event: 'card.updated', targetId: updated.id, method: 'POST', path: c.req.path, at: now,
    }, now).then((ids) => Promise.all(ids.map((id) => deliverProjectWebhook(c.env.DB, c.env, id, now))))
    schedule(webhook)
    return c.json(response)
  } catch (error) {
    await discardProjectWriteReceipt(c.env.DB, receiptUser, key)
    throw error
  }
})

/** Register project category routes. */
export function registerProjectCategoryRoutes(projectRoutes: Hono<AppBindings>): void {
  projectRoutes.post('/categories', async (c) => {
    const input = await projectBody(c, ProjectCategoryCreateSchema, JSON_BODY_LIMITS.small)
    return c.json({ category: await createProjectCategory(c.env.DB, projectUserId(c), input, Date.now()) }, 201)
  })
  
  projectRoutes.get('/categories', async (c) => {
    const userId = projectUserId(c)
    const [categories, categoryBoards] = await Promise.all([
      listProjectCategories(c.env.DB, userId),
      listProjectCategoryBoards(c.env.DB, userId),
    ])
    return c.json({ categories, categoryBoards })
  })
  
  projectRoutes.put('/categories/order', async (c) => {
    const input = await projectBody(c, ProjectCategoryOrderSchema, JSON_BODY_LIMITS.small)
    await reorderProjectCategories(c.env.DB, projectUserId(c), input.categoryIds, Date.now())
    return c.json({ ok: true })
  })
  
  projectRoutes.patch('/categories/:id', async (c) => {
    const input = await projectBody(c, ProjectCategoryPatchSchema, JSON_BODY_LIMITS.small)
    return c.json({ category: await patchProjectCategory(c.env.DB, projectUserId(c), c.req.param('id'), input, Date.now()) })
  })
  
  projectRoutes.delete('/categories/:id', async (c) => {
    await deleteProjectCategory(c.env.DB, projectUserId(c), c.req.param('id'), Date.now())
    return c.json({ ok: true })
  })
  
  projectRoutes.put('/categories/:id/boards/order', async (c) => {
    const input = await projectBody(c, ProjectCategoryBoardOrderSchema, JSON_BODY_LIMITS.small)
    const userId = projectUserId(c)
    const visible = new Set((await new ProjectStore(c.env.DB, userId).boards()).map((board) => board.id))
    if (input.boardIds.some((boardId) => !visible.has(boardId))) throw ApiError.notFound('Board not found')
    await reorderCategoryBoards(c.env.DB, userId, c.req.param('id'), input.boardIds, Date.now())
    return c.json({ ok: true })
  })
  
  projectRoutes.post('/categories/:id/boards/:boardId', async (c) => {
    const userId = projectUserId(c)
    await requireBoard(c, c.req.param('boardId'), 'viewer')
    const edge = await addBoardToCategory(c.env.DB, userId, c.req.param('id'), c.req.param('boardId'), Date.now())
    return c.json({ categoryBoard: edge }, 201)
  })
  
  projectRoutes.put('/categories/:id/boards/:boardId/hidden', async (c) => {
    const input = await projectBody(c, ProjectCategoryBoardHiddenSchema, JSON_BODY_LIMITS.small)
    await requireBoard(c, c.req.param('boardId'), 'viewer')
    const edge = await setCategoryBoardHidden(c.env.DB, projectUserId(c), c.req.param('id'), c.req.param('boardId'), input.hidden, Date.now())
    return c.json({ categoryBoard: edge })
  })
}
