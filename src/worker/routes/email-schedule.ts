import { Hono, type Context } from 'hono'
import { EMAIL_SCHEDULE_MAX_MS, EMAIL_SCHEDULE_OPERATION_MAX_CHARS } from '@shared/email/model'
import { ApiError } from '../lib/errors'
import { isValidId } from '../lib/id'
import { JSON_BODY_LIMITS, readJson } from '../lib/request'
import { requireAuth, requireOwner } from '../middleware/auth'
import type { AppBindings } from '../env'
import { getEmailAccount, type EmailAccountRow } from '../email/account-store'
import {
  cancelScheduledSendState,
  cleanupScheduledSends,
  getScheduledSendState,
  listScheduledSendPage,
  rescheduleScheduledSend,
  scheduleDraftSend,
} from '../email/scheduled-send'

type Ctx = Context<AppBindings>

async function requireAccount(c: Ctx): Promise<EmailAccountRow> {
  const id = c.req.param('id') ?? ''
  if (!isValidId(id)) throw new ApiError(404, 'email_account_not_found', 'Mailbox not found')
  const account = await getEmailAccount(c.env.DB, c.get('userId'), id)
  if (!account) throw new ApiError(404, 'email_account_not_found', 'Mailbox not found')
  return account
}

function sendAtValue(value: unknown): number {
  if (typeof value !== 'number' && typeof value !== 'string') {
    throw ApiError.badRequest('A send time is required')
  }
  const parsed = typeof value === 'number'
    ? value
    : /^\d+$/.test(value)
      ? Number(value)
      : Date.parse(value)
  if (!Number.isSafeInteger(parsed)) throw ApiError.badRequest('The send time is not a valid date')
  const now = Date.now()
  if (parsed <= now) throw ApiError.badRequest('The send time must be in the future')
  if (parsed > now + EMAIL_SCHEDULE_MAX_MS) {
    throw ApiError.badRequest('The send time must be within one year')
  }
  return parsed
}

function integerQuery(value: string | undefined): number | null {
  if (value === undefined || value === '') return null
  if (!/^\d+$/.test(value)) throw ApiError.badRequest('The query value must be an integer')
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed)) throw ApiError.badRequest('The query value must be an integer')
  return parsed
}

function operationIdValue(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw ApiError.badRequest('The operation id must be a string')
  const operation = value.trim()
  if (!operation) return undefined
  if (operation.length > EMAIL_SCHEDULE_OPERATION_MAX_CHARS) {
    throw ApiError.badRequest('The operation id is too long')
  }
  return operation
}

export const emailScheduleRoutes = new Hono<AppBindings>()

emailScheduleRoutes.use('*', requireAuth)
emailScheduleRoutes.use('*', requireOwner)

emailScheduleRoutes.get('/accounts/:id/scheduled', async (c) => {
  const account = await requireAccount(c)
  const status = c.req.query('status')
  if (status !== undefined && status !== 'active' && status !== 'history') {
    throw ApiError.badRequest('The scheduled send status filter is invalid')
  }
  const limit = integerQuery(c.req.query('limit'))
  const page = await listScheduledSendPage(c.env, c.get('userId'), account.id, {
    status: status === 'history' ? 'history' : 'active',
    ...(c.req.query('cursor') ? { cursor: c.req.query('cursor')! } : {}),
    ...(limit !== null ? { limit } : {}),
  })
  return c.json(page)
})

emailScheduleRoutes.delete('/accounts/:id/scheduled', async (c) => {
  const account = await requireAccount(c)
  const olderThan = integerQuery(c.req.query('olderThan'))
  if (olderThan === null || olderThan < 0) {
    throw ApiError.badRequest('The cleanup cutoff is required')
  }
  const limit = integerQuery(c.req.query('limit'))
  const deleted = await cleanupScheduledSends(
    c.env,
    c.get('userId'),
    account.id,
    olderThan,
    limit ?? undefined,
  )
  return c.json({ deleted })
})

emailScheduleRoutes.patch('/accounts/:id/scheduled/:jobId', async (c) => {
  const account = await requireAccount(c)
  const jobId = c.req.param('jobId') ?? ''
  if (!isValidId(jobId)) throw ApiError.notFound('Scheduled send not found')
  const body = await readJson<{ sendAt?: unknown }>(c, JSON_BODY_LIMITS.small)
  const sendAt = sendAtValue(body.sendAt)
  const job = await rescheduleScheduledSend(c.env, c.get('userId'), account.id, jobId, sendAt)
  if (!job) throw ApiError.notFound('Scheduled send not found')
  return c.json(job)
})

emailScheduleRoutes.post('/accounts/:id/drafts/:draftId/schedule', async (c) => {
  const account = await requireAccount(c)
  const draftId = c.req.param('draftId') ?? ''
  if (!isValidId(draftId)) throw ApiError.notFound('Draft not found')
  const body = await readJson<{ sendAt?: unknown; operationId?: unknown }>(c, JSON_BODY_LIMITS.small)
  const sendAt = sendAtValue(body.sendAt)
  const operationId = operationIdValue(body.operationId)
  const job = await scheduleDraftSend(c.env, c.get('userId'), account.id, draftId, sendAt, operationId)
  return c.json(job, 201)
})

emailScheduleRoutes.get('/accounts/:id/scheduled/:jobId', async (c) => {
  const account = await requireAccount(c)
  const jobId = c.req.param('jobId') ?? ''
  if (!isValidId(jobId)) throw ApiError.notFound('Scheduled send not found')
  const state = await getScheduledSendState(c.env, c.get('userId'), jobId, account.id)
  if (!state) throw ApiError.notFound('Scheduled send not found')
  return c.json(state)
})

emailScheduleRoutes.delete('/accounts/:id/scheduled/:jobId', async (c) => {
  const account = await requireAccount(c)
  const jobId = c.req.param('jobId') ?? ''
  if (!isValidId(jobId)) throw ApiError.notFound('Scheduled send not found')
  const state = await cancelScheduledSendState(c.env, c.get('userId'), jobId, account.id)
  if (!state) throw ApiError.notFound('Scheduled send not found')
  return c.json(state)
})
