/** Request log and request statistics routes for the assistant API. */
import { Hono } from 'hono'
import { type AssistantStatsDimension, LOG_BATCH_DELETE_LIMIT, LOG_MAX_ROWS_LIMIT, LOG_NOTE_MAX_CHARS, LOG_RETENTION_MAX_DAYS } from '@shared/assistant'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { JSON_BODY_LIMITS, readJson } from '../lib/request'
import { isValidId } from '../lib/id'
import { optionalText, requestLogQuery, requiredId, store } from './assistant-route-support'
export const logRoutes = new Hono<AppBindings>()
/**
 * Totals for one slice of the ring.
 *
 * Three scopes, one question: `key` answers "how is this credential doing", `provider` answers "how is
 * this vendor doing", `all` answers "what has this account spent". The rollups carry the counts and the
 * tokens; the attempt log supplies the latency and the last-use stamp.
 */
logRoutes.get('/stats/keys', async (c) => {
  const s = store(c)
  const scope = c.req.query('scope')
  const rows = await s.keyStats({
    scope: scope === 'all' || scope === 'provider' ? scope : 'key',
    ...(c.req.query('providerId') !== undefined ? { providerId: c.req.query('providerId')! } : {}),
    ...(c.req.query('keyId') !== undefined ? { keyId: c.req.query('keyId')! } : {}),
  })
  return c.json({ rows })
})

/** The attempts behind the current filters, with the total behind the pager. */
logRoutes.get('/logs', async (c) => c.json(await store(c).listRequestLogs(requestLogQuery(c))))

/** The values the filter menus can offer, drawn from the account's own rows. */
logRoutes.get('/logs/facets', async (c) => c.json(await store(c).logFacets()))

/** Totals, trend and ranking over the same filtered slice the log screen reads. */
logRoutes.get('/stats/requests', async (c) => {
  const dimension = c.req.query('dimension')
  const dimensions: AssistantStatsDimension[] = ['provider', 'key', 'model', 'operation', 'status', 'day']
  return c.json(await store(c).logStats({
    ...requestLogQuery(c),
    dimension: dimensions.includes(dimension as AssistantStatsDimension)
      ? dimension as AssistantStatsDimension : 'provider',
  }))
})

logRoutes.get('/logs/:id', async (c) => {
  const entry = await store(c).getRequestLog(requiredId(c.req.param('id')))
  if (!entry) throw ApiError.notFound('Log entry not found')
  return c.json({ entry })
})

logRoutes.patch('/logs/:id', async (c) => {
  const body = await readJson<{ note?: unknown, starred?: unknown }>(c, JSON_BODY_LIMITS.small)
  const entry = await store(c).patchRequestLog(requiredId(c.req.param('id')), {
    ...(body.note !== undefined ? { note: optionalText(body.note, LOG_NOTE_MAX_CHARS) ?? '' } : {}),
    ...(body.starred !== undefined ? { starred: body.starred === true } : {}),
  })
  if (!entry) throw ApiError.notFound('Log entry not found')
  return c.json({ entry })
})

logRoutes.post('/logs/delete', async (c) => {
  const body = await readJson<{ ids?: unknown, includeStarred?: unknown }>(c, JSON_BODY_LIMITS.small)
  const ids = (Array.isArray(body.ids) ? body.ids : [])
    .filter((id): id is string => typeof id === 'string' && isValidId(id))
    .slice(0, LOG_BATCH_DELETE_LIMIT)
  if (!ids.length) throw ApiError.badRequest('No log ids were given.')
  return c.json({ deleted: await store(c).deleteRequestLogs({ ids, includeStarred: body.includeStarred === true }) })
})

/** A manual cleanup, or a preview of one. An age or a row count is required so it cannot mean "all". */
logRoutes.post('/logs/cleanup', async (c) => {
  const body = await readJson<{ days?: unknown, rows?: unknown, dryRun?: unknown, cutoff?: unknown }>(c, JSON_BODY_LIMITS.small)
  const bounded = (value: unknown, max: number): number =>
    typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(Math.trunc(value), max)) : 0
  const days = bounded(body.days, LOG_RETENTION_MAX_DAYS)
  const rows = bounded(body.rows, LOG_MAX_ROWS_LIMIT)
  if (days <= 0 && rows <= 0) throw ApiError.badRequest('A cleanup needs an age or a row count.')
  const cutoff = typeof body.cutoff === 'number' && Number.isFinite(body.cutoff) ? Math.trunc(body.cutoff) : undefined
  return c.json(await store(c).cleanupRequestLogs({
    ...requestLogQuery(c), days, rows, dryRun: body.dryRun === true,
    ...(cutoff !== undefined ? { cutoff } : {}),
  }))
})

/** Removes one attempt, or every attempt in a slice, or the whole log. */
logRoutes.delete('/logs', async (c) => {
  const s = store(c)
  const providerId = c.req.query('providerId')
  const keyId = c.req.query('keyId')
  const all = c.req.query('all') === '1'
  if (!all && providerId === undefined && keyId === undefined) {
    throw ApiError.badRequest('A log deletion needs an explicit scope or all=1.')
  }
  const deleted = await s.deleteRequestLogs({
    ...(providerId !== undefined ? { providerId } : {}),
    ...(keyId !== undefined ? { keyId } : {}),
    ...(all ? { all: true } : {}),
    ...(c.req.query('includeStarred') === '1' ? { includeStarred: true } : {}),
  })
  return c.json({ deleted })
})

logRoutes.delete('/logs/:id', async (c) => {
  const s = store(c)
  const deleted = await s.deleteRequestLogs({ id: requiredId(c.req.param('id')), includeStarred: true })
  if (!deleted) throw ApiError.notFound('Log entry not found')
  return c.json({ deleted })
})
