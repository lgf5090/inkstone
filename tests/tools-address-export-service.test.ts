// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as exportEngine from '../src/shared/tools/address/engine/export'
import { ADDRESS_LIMITS } from '../src/shared/tools/address/constants'
import { initializeDatabase } from '../src/worker/db/schema'
import { AddressExportStore } from '../src/worker/tools/address/export-service'
import { readAddressExport } from '../src/worker/tools/address/r2'
import { testBindings, testR2Bucket } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

let sqlite: DatabaseSync
let db: D1Database
let r2: ReturnType<typeof testR2Bucket>
let store: AddressExportStore

beforeEach(async () => {
  sqlite = new DatabaseSync(':memory:')
  db = makeD1(sqlite)
  r2 = testR2Bucket()
  await initializeDatabase(testBindings(db))
  store = new AddressExportStore(db, 'user-export')
})

function input(overrides: Partial<Parameters<AddressExportStore['createExport']>[1]> = {}): Parameters<AddressExportStore['createExport']>[1] {
  return {
    country: 'us' as const,
    displayMode: 'ui' as const,
    locale: 'en-US' as const,
    count: 1,
    format: 'csv' as const,
    fieldKeys: ['firstName', 'lastName', 'email', 'cardNumber', 'cardCvv'],
    seed: 'export-service',
    ...overrides,
  }
}

describe('address export service', () => {
  it('excludes sensitive fields by default and includes them when opted in', async () => {
    const safe = await store.createExport(r2 as unknown as R2Bucket, input())
    const safeRow = await store.getExportRow(safe.id)
    const safeFile = await readAddressExport(r2 as unknown as R2Bucket, safeRow!.r2_key)
    const safeText = await new Response(safeFile!.body).text()
    expect(safeText).toContain('first_name')
    expect(safeText).not.toContain('card_number')
    expect(safeText).not.toContain('card_cvv')

    const withSensitive = await store.createExport(r2 as unknown as R2Bucket, input({ includeSensitive: true }))
    const row = await store.getExportRow(withSensitive.id)
    const file = await readAddressExport(r2 as unknown as R2Bucket, row!.r2_key)
    const text = await new Response(file!.body).text()
    expect(text).toContain('card_number')
    expect(text).toContain('card_cvv')
  })

  it('rejects exports that exceed the byte cap before uploading', async () => {
    const bigBytes = new Uint8Array(ADDRESS_LIMITS.maxExportBytes + 1)
    const spy = vi.spyOn(exportEngine, 'serializeAddresses').mockReturnValueOnce({
      bytes: bigBytes,
      contentType: 'text/csv; charset=utf-8',
      extension: 'csv',
    })
    await expect(store.createExport(r2 as unknown as R2Bucket, input())).rejects.toMatchObject({ status: 413 })
    expect(await store.listExports()).toMatchObject({ total: 0 })
    spy.mockRestore()
  })

  it('keeps at most thirty export jobs and removes excess rows', async () => {
    const now = Date.now()
    for (let index = 0; index < 31; index += 1) {
      sqlite.prepare(
        `INSERT INTO tools_address_t_exports (
           user_id, id, country, region_code, format, count, field_keys_json, r2_key, file_size, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run('user-export', `old-${index}`, 'us', '', 'csv', 1, '[]', `key-${index}`, 10, now - 10_000 + index)
    }
    const created = await store.createExport(r2 as unknown as R2Bucket, input())
    const listed = await store.listExports(100)
    expect(listed.total).toBe(ADDRESS_LIMITS.maxExports)
    expect(listed.items.some((item) => item.id === created.id)).toBe(true)
    expect(listed.items.some((item) => item.id === 'old-0')).toBe(false)
  })
})
