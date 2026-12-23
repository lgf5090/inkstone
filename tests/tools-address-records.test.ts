// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it } from 'vitest'
import { initializeDatabase } from '../src/worker/db/schema'
import { AddressStore } from '../src/worker/tools/address/store'
import { AddressShareStore } from '../src/worker/tools/address/shares'
import { generateAddress } from '../src/shared/tools/address/engine/generate'
import { testBindings } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

let sqlite: DatabaseSync
let db: D1Database
let store: AddressStore

function makeData(seed: string) {
  return generateAddress({
    country: 'us',
    displayMode: 'ui',
    seed,
    locale: 'en-US',
  })
}

beforeEach(async () => {
  sqlite = new DatabaseSync(':memory:')
  db = makeD1(sqlite)
  await initializeDatabase(testBindings(db))
  store = new AddressStore(db, 'user-1')
})

describe('address favorites metadata', () => {
  it('stores tags and category, filters by both, and facets every value', async () => {
    const first = await store.createRecord({
      label: 'Work US',
      note: 'Onboarding call',
      category: 'Clients',
      tags: ['VIP', 'Work'],
      displayMode: 'ui',
      data: makeData('favorite-one'),
    })
    const second = await store.createRecord({
      label: 'Family',
      category: 'Personal',
      tags: ['family'],
      displayMode: 'ui',
      data: makeData('favorite-two'),
    })

    expect(first.category).toBe('Clients')
    expect(first.tags).toEqual(['VIP', 'Work'])
    expect(first.lastUsedAt).toBeGreaterThan(0)
    expect(second.category).toBe('Personal')

    expect((await store.listRecords({ category: 'clients' })).total).toBe(1)
    expect((await store.listRecords({ tag: 'vip' })).total).toBe(1)
    expect((await store.listRecords({ query: 'onboarding' })).total).toBe(1)
    expect((await store.listRecords({ query: 'family' })).total).toBe(1)

    const facets = await store.listRecordFacets()
    expect(facets.categories).toEqual(
      expect.arrayContaining([
        { name: 'Clients', count: 1 },
        { name: 'Personal', count: 1 },
      ]),
    )
    expect(facets.tags).toEqual(
      expect.arrayContaining([
        { name: 'VIP', count: 1 },
        { name: 'Work', count: 1 },
        { name: 'family', count: 1 },
      ]),
    )
  })

  it('rewrites the search text and filters when metadata changes', async () => {
    const record = await store.createRecord({
      label: 'Work US',
      note: 'Onboarding call',
      category: 'Clients',
      tags: ['Work'],
      displayMode: 'ui',
      data: makeData('favorite-update'),
    })

    const updated = await store.updateRecord(record.id, {
      note: 'Renewal call',
      category: 'Priority',
      tags: ['VIP', 'Priority'],
    })
    expect(updated?.category).toBe('Priority')
    expect(updated?.tags).toEqual(['VIP', 'Priority'])
    expect((await store.listRecords({ tag: 'work' })).total).toBe(0)
    expect((await store.listRecords({ tag: 'priority' })).total).toBe(1)
    expect((await store.listRecords({ category: 'priority' })).total).toBe(1)
    expect((await store.listRecords({ query: 'renewal' })).total).toBe(1)
    expect((await store.listRecords({ query: 'onboarding' })).total).toBe(0)
  })

  it('updates metadata in batches and skips tags when a record is full', async () => {
    const first = await store.createRecord({
      label: 'First',
      category: 'Clients',
      tags: ['Work'],
      displayMode: 'ui',
      data: makeData('batch-one'),
    })
    const second = await store.createRecord({
      label: 'Second',
      category: 'Clients',
      tags: ['Work'],
      displayMode: 'ui',
      data: makeData('batch-two'),
    })
    const full = await store.createRecord({
      label: 'Full',
      tags: Array.from({ length: 12 }, (_, index) => `tag${index}`),
      displayMode: 'ui',
      data: makeData('batch-full'),
    })

    const result = await store.batchUpdateRecords({
      ids: [first.id, second.id, full.id],
      category: 'Priority',
      addTags: ['VIP'],
      removeTags: ['Work'],
    })
    expect(result.updated).toBe(3)
    expect(result.tagsSkipped).toBe(1)
    const updatedFirst = await store.getRecord(first.id)
    expect(updatedFirst?.category).toBe('Priority')
    expect(updatedFirst?.tags).toEqual(['VIP'])
    expect((await store.listRecords({ tag: 'work' })).total).toBe(0)
    expect((await store.listRecords({ tag: 'vip' })).total).toBe(2)
    expect((await store.getRecord(full.id))?.tags).toHaveLength(12)
  })

  it('imports backups and preserves their last-used timestamp', async () => {
    const template = await store.createRecord({
      label: 'Template',
      displayMode: 'ui',
      data: makeData('import-template'),
    })
    const imported = await store.importRecords([
      {
        label: 'Imported',
        note: 'From backup',
        category: 'Restore',
        tags: ['restore'],
        displayMode: 'ui',
        data: template.data,
        lastUsedAt: 111,
      },
    ])
    expect(imported).toBe(1)
    const page = await store.listRecords({ query: 'imported' })
    expect(page.total).toBe(1)
    expect(page.items[0].category).toBe('Restore')
    expect(page.items[0].tags).toEqual(['restore'])
    expect(page.items[0].lastUsedAt).toBe(111)
  })

  it('records the last-used time when a favorite is touched', async () => {
    const record = await store.createRecord({
      label: 'Touch',
      displayMode: 'ui',
      data: makeData('touch-record'),
    })
    const touched = await store.touchRecord(record.id)
    expect(touched?.lastUsedAt).toBeGreaterThanOrEqual(record.lastUsedAt)
    expect(touched?.updatedAt).toBe(record.updatedAt)
  })

  it('keeps the display mode of history entries and searches localized names', async () => {
    const native = generateAddress({
      country: 'cn',
      displayMode: 'native',
      seed: 'history-native',
      locale: 'en-US',
    })
    expect(await store.appendHistory([{ displayMode: 'native', address: native }])).toBe(1)
    const page = await store.listHistory({ query: '中国' })
    expect(page.total).toBe(1)
    expect(page.items[0].displayMode).toBe('native')
    expect(page.items[0].data.country).toBe('cn')
  })

  it('deletes selected favorites together with their share links', async () => {
    const first = await store.createRecord({
      label: 'First',
      category: 'Clients',
      tags: ['VIP'],
      displayMode: 'ui',
      data: makeData('favorite-delete-one'),
    })
    const second = await store.createRecord({
      label: 'Second',
      displayMode: 'ui',
      data: makeData('favorite-delete-two'),
    })
    const shares = new AddressShareStore(db, 'user-1')
    await shares.createShare(first, 1)

    expect(await store.deleteRecords([first.id, second.id, first.id])).toBe(2)
    expect(await store.getRecord(first.id)).toBeNull()
    expect(await store.getRecord(second.id)).toBeNull()

    const remainingShares = await db
      .prepare('SELECT COUNT(*) AS total FROM tools_address_t_shares WHERE user_id = ?1')
      .bind('user-1')
      .first<{ total: number }>()
    expect(remainingShares?.total).toBe(0)
    expect(await store.listRecordFacets()).toEqual({ categories: [], tags: [] })
  })
})
