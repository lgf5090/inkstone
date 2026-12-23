import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { AddressExportCreateSchema } from '@shared/tools/address/schemas'
import type { AddressExportFormat } from '@shared/tools/address/types'
import { ADDRESS_LIMITS } from '@shared/tools/address/constants'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { requireAuth } from '../middleware/auth'
import { createMinuteBudget } from '../lib/rate-limit'
import { AddressExportStore } from '../tools/address/export-service'
import { getAddressExportContentType, readAddressExport } from '../tools/address/r2'

export const toolsAddressExportRoutes = new Hono<AppBindings>()

toolsAddressExportRoutes.use('*', requireAuth)

const exportBudget = createMinuteBudget(
  ADDRESS_LIMITS.exportBudgetPerMinute,
  'Too many export requests at once. Try again in a minute.',
)
const readBudget = createMinuteBudget(
  ADDRESS_LIMITS.readBudgetPerMinute,
  'Too many address reads at once. Try again in a minute.',
)

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/

const ListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(30),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
})

function getUserId(c: Context<AppBindings>): string {
  const user = c.get('user')
  const userId = user?.id || c.get('userId')
  if (!userId) throw ApiError.unauthenticated()
  return userId
}

function requireSafeId(raw: string | undefined): string {
  if (!raw || !SAFE_ID.test(raw)) throw ApiError.badRequest('Invalid id')
  return raw
}

function getStore(c: Context<AppBindings>): AddressExportStore {
  return new AddressExportStore(c.env.DB, getUserId(c))
}

async function parseBody<T>(c: Context<AppBindings>, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown
  try {
    raw = await c.req.json()
  } catch {
    throw ApiError.badRequest('Invalid JSON body')
  }
  const result = schema.safeParse(raw)
  if (!result.success) throw ApiError.badRequest('Invalid request body')
  return result.data
}

toolsAddressExportRoutes.get('/exports', async (c) => {
  readBudget(getUserId(c))
  const query = ListQuerySchema.safeParse(c.req.query())
  if (!query.success) throw ApiError.badRequest('Invalid query parameters')
  const result = await getStore(c).listExports(query.data.limit, query.data.offset)
  return c.json({ ok: true, data: result })
})

toolsAddressExportRoutes.post('/exports', async (c) => {
  exportBudget(getUserId(c))
  const body = await parseBody(c, AddressExportCreateSchema)
  const job = await getStore(c).createExport(c.env.FILES, {
    country: body.country,
    regionCode: body.regionCode,
    districtCode: body.districtCode,
    displayMode: body.displayMode,
    locale: body.locale,
    count: body.count,
    format: body.format,
    fieldKeys: body.fieldKeys,
    seed: body.seed,
    includeSensitive: body.includeSensitive,
  })
  return c.json({ ok: true, data: job }, 201)
})

toolsAddressExportRoutes.get('/exports/:id/file', async (c) => {
  readBudget(getUserId(c))
  const store = getStore(c)
  const row = await store.getExportRow(requireSafeId(c.req.param('id')))
  if (!row) throw ApiError.notFound('Export not found')
  const object = await readAddressExport(c.env.FILES, row.r2_key)
  if (!object) throw ApiError.notFound('Export file not found')
  const format = row.format as AddressExportFormat
  const filename = `addresses-${row.country}-${row.count}-${new Date(row.created_at)
    .toISOString()
    .slice(0, 10)}.${format}`
  return new Response(object.body, {
    headers: {
      'Content-Type': getAddressExportContentType(format),
      'Content-Length': String(object.size),
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })
})

toolsAddressExportRoutes.delete('/exports', async (c) => {
  exportBudget(getUserId(c))
  await getStore(c).deleteAllExports(c.env.FILES)
  return c.json({ ok: true })
})

toolsAddressExportRoutes.delete('/exports/:id', async (c) => {
  exportBudget(getUserId(c))
  const deleted = await getStore(c).deleteExport(c.env.FILES, requireSafeId(c.req.param('id')))
  if (!deleted) throw ApiError.notFound('Export not found')
  return c.json({ ok: true })
})
