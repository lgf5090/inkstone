import { Hono, type Context } from 'hono'
import { z } from 'zod'
import {
  AddressHistoryAppendSchema,
  AddressImportSchema,
  AddressListQuerySchema,
  AddressRecordBatchDeleteSchema,
  AddressRecordBatchUpdateSchema,
  AddressRecordCreateSchema,
  AddressRecordQuerySchema,
  AddressRecordUpdateSchema,
  AddressSettingsUpdateSchema,
  AddressShareCreateSchema,
} from '@shared/tools/address/schemas'
import { ADDRESS_LIMITS } from '@shared/tools/address/constants'
import { isKnownAddressRegion } from '@shared/tools/address/engine/validation'
import type { GeneratedAddress } from '@shared/tools/address/types'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { requireAuth } from '../middleware/auth'
import { createMinuteBudget } from '../lib/rate-limit'
import { AddressStore } from '../tools/address/store'
import { AddressShareStore } from '../tools/address/shares'

export const toolsAddressRoutes = new Hono<AppBindings>()

toolsAddressRoutes.use('*', requireAuth)

const writeBudget = createMinuteBudget(
  ADDRESS_LIMITS.writeBudgetPerMinute,
  'Too many address changes at once. Try again in a minute.',
)
const readBudget = createMinuteBudget(
  ADDRESS_LIMITS.readBudgetPerMinute,
  'Too many address reads at once. Try again in a minute.',
)

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/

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

function getStore(c: Context<AppBindings>): AddressStore {
  return new AddressStore(c.env.DB, getUserId(c))
}

function getShareStore(c: Context<AppBindings>): AddressShareStore {
  return new AddressShareStore(c.env.DB, getUserId(c))
}

const textEncoder = new TextEncoder()

async function parseBody<T>(
  c: Context<AppBindings>,
  schema: z.ZodType<T>,
  maxBytes?: number,
  tooLargeMessage = 'Request payload is too large',
): Promise<T> {
  if (maxBytes !== undefined) {
    const declared = Number(c.req.header('content-length'))
    if (Number.isFinite(declared) && declared > maxBytes) throw ApiError.tooLarge(tooLargeMessage)
  }
  let text: string
  try {
    text = await c.req.text()
  } catch {
    throw ApiError.badRequest('Invalid JSON body')
  }
  if (maxBytes !== undefined && textEncoder.encode(text).byteLength > maxBytes) {
    throw ApiError.tooLarge(tooLargeMessage)
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw ApiError.badRequest('Invalid JSON body')
  }
  const result = schema.safeParse(raw)
  if (!result.success) throw ApiError.badRequest('Invalid request body')
  return result.data
}

function requireAddressRegion(data: GeneratedAddress, index?: number): void {
  if (isKnownAddressRegion(data.country, data.regionCode)) return
  if (index === undefined) throw ApiError.badRequest('Unknown region for the selected country')
  throw ApiError.badRequest(`Invalid request body: records[${index}].data.regionCode`)
}

toolsAddressRoutes.get('/records', async (c) => {
  readBudget(getUserId(c))
  const query = AddressRecordQuerySchema.safeParse(c.req.query())
  if (!query.success) throw ApiError.badRequest('Invalid query parameters')
  const { pinned, ...rest } = query.data
  const result = await getStore(c).listRecords({
    ...rest,
    pinned: pinned === '1' ? true : undefined,
  })
  return c.json({ ok: true, data: result })
})

toolsAddressRoutes.get('/records/facets', async (c) => {
  readBudget(getUserId(c))
  const facets = await getStore(c).listRecordFacets()
  return c.json({ ok: true, data: facets })
})

toolsAddressRoutes.get('/records/:id', async (c) => {
  readBudget(getUserId(c))
  const record = await getStore(c).getRecord(requireSafeId(c.req.param('id')))
  if (!record) throw ApiError.notFound('Record not found')
  return c.json({ ok: true, data: record })
})

toolsAddressRoutes.post('/records', async (c) => {
  const userId = getUserId(c)
  writeBudget(userId)
  const body = await parseBody(
    c,
    AddressRecordCreateSchema,
    ADDRESS_LIMITS.maxRecordBytes,
    'Address payload is too large',
  )
  requireAddressRegion(body.data)
  const record = await getStore(c).createRecord({
    label: body.label,
    note: body.note,
    category: body.category,
    tags: body.tags,
    displayMode: body.displayMode,
    data: body.data as GeneratedAddress,
  })
  return c.json({ ok: true, data: record }, 201)
})

toolsAddressRoutes.patch('/records/:id', async (c) => {
  writeBudget(getUserId(c))
  const body = await parseBody(c, AddressRecordUpdateSchema)
  const record = await getStore(c).updateRecord(requireSafeId(c.req.param('id')), body)
  if (!record) throw ApiError.notFound('Record not found')
  return c.json({ ok: true, data: record })
})

toolsAddressRoutes.post('/records/batch-delete', async (c) => {
  writeBudget(getUserId(c))
  const body = await parseBody(c, AddressRecordBatchDeleteSchema)
  const deleted = await getStore(c).deleteRecords(body.ids)
  return c.json({ ok: true, data: { deleted } })
})

toolsAddressRoutes.post('/records/batch-update', async (c) => {
  writeBudget(getUserId(c))
  const body = await parseBody(c, AddressRecordBatchUpdateSchema)
  const result = await getStore(c).batchUpdateRecords(body)
  return c.json({ ok: true, data: result })
})

toolsAddressRoutes.post('/records/import', async (c) => {
  writeBudget(getUserId(c))
  const body = await parseBody(
    c,
    AddressImportSchema,
    ADDRESS_LIMITS.maxBackupBytes,
    'Backup payload is too large',
  )
  body.records.forEach((item, index) => requireAddressRegion(item.data, index))
  const imported = await getStore(c).importRecords(body.records)
  return c.json({ ok: true, data: { imported } })
})

toolsAddressRoutes.post('/records/:id/touch', async (c) => {
  writeBudget(getUserId(c))
  const record = await getStore(c).touchRecord(requireSafeId(c.req.param('id')))
  if (!record) throw ApiError.notFound('Record not found')
  return c.json({ ok: true, data: record })
})

toolsAddressRoutes.delete('/records', async (c) => {
  writeBudget(getUserId(c))
  await getStore(c).deleteAllRecords()
  return c.json({ ok: true })
})

toolsAddressRoutes.delete('/records/:id', async (c) => {
  writeBudget(getUserId(c))
  const record = await getStore(c).deleteRecord(requireSafeId(c.req.param('id')))
  if (!record) throw ApiError.notFound('Record not found')
  return c.json({ ok: true })
})

toolsAddressRoutes.post('/records/:id/share', async (c) => {
  writeBudget(getUserId(c))
  const body = await parseBody(c, AddressShareCreateSchema)
  const store = getStore(c)
  const record = await store.getRecord(requireSafeId(c.req.param('id')))
  if (!record) throw ApiError.notFound('Record not found')
  const created = await getShareStore(c).createShare(record, body.expiresInDays)
  return c.json(
    {
      ok: true,
      data: {
        token: created.share.token,
        url: created.url,
        expiresAt: created.share.expiresAt,
      },
    },
    201,
  )
})

toolsAddressRoutes.get('/shares', async (c) => {
  readBudget(getUserId(c))
  const raw = c.req.query('recordId')
  const recordId = raw === undefined ? undefined : requireSafeId(raw)
  const shares = await getShareStore(c).listShares(recordId)
  return c.json({ ok: true, data: shares })
})

toolsAddressRoutes.delete('/shares/:token', async (c) => {
  writeBudget(getUserId(c))
  const token = requireSafeId(c.req.param('token'))
  const revoked = await getShareStore(c).revokeShare(token)
  if (!revoked) throw ApiError.notFound('Share not found')
  return c.json({ ok: true })
})

toolsAddressRoutes.get('/history', async (c) => {
  readBudget(getUserId(c))
  const query = AddressListQuerySchema.safeParse(c.req.query())
  if (!query.success) throw ApiError.badRequest('Invalid query parameters')
  const result = await getStore(c).listHistory(query.data)
  return c.json({ ok: true, data: result })
})

toolsAddressRoutes.post('/history', async (c) => {
  const userId = getUserId(c)
  writeBudget(userId)
  const body = await parseBody(c, AddressHistoryAppendSchema)
  const inserted = await getStore(c).appendHistory(body.items)
  return c.json({ ok: true, data: { inserted } }, 201)
})

toolsAddressRoutes.delete('/history', async (c) => {
  writeBudget(getUserId(c))
  await getStore(c).clearHistory()
  return c.json({ ok: true })
})

toolsAddressRoutes.delete('/history/:id', async (c) => {
  writeBudget(getUserId(c))
  const deleted = await getStore(c).deleteHistory(requireSafeId(c.req.param('id')))
  if (!deleted) throw ApiError.notFound('History record not found')
  return c.json({ ok: true })
})

toolsAddressRoutes.get('/settings', async (c) => {
  readBudget(getUserId(c))
  const settings = await getStore(c).getSettings()
  return c.json({ ok: true, data: settings })
})

toolsAddressRoutes.put('/settings', async (c) => {
  writeBudget(getUserId(c))
  const body = await parseBody(c, AddressSettingsUpdateSchema)
  const settings = await getStore(c).saveSettings(body)
  return c.json({ ok: true, data: settings })
})
