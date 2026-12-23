import { describe, expect, it } from 'vitest'
import { ADDRESS_LIMITS } from './constants'
import { generateAddress } from './engine/generate'
import {
  AddressImportSchema,
  AddressRecordBatchDeleteSchema,
  AddressRecordBatchUpdateSchema,
  AddressRecordCreateSchema,
  AddressRecordQuerySchema,
  AddressRecordUpdateSchema,
} from './schemas'

const data = generateAddress({
  country: 'us',
  displayMode: 'ui',
  seed: 'record-schema',
  locale: 'en-US',
})

describe('address record schemas', () => {
  it('normalizes tags and category when a record is created', () => {
    const parsed = AddressRecordCreateSchema.parse({
      displayMode: 'ui',
      data,
      category: '  Key   clients ',
      tags: [' Work ', 'work', 'VIP'],
    })
    expect(parsed.category).toBe('Key clients')
    expect(parsed.tags).toEqual(['Work', 'VIP'])
  })

  it('rejects too many tags and tags that cannot be stored safely', () => {
    const tooMany = Array.from({ length: ADDRESS_LIMITS.maxTags + 1 }, (_, index) => `tag${index}`)
    expect(
      AddressRecordCreateSchema.safeParse({ displayMode: 'ui', data, tags: tooMany }).success,
    ).toBe(false)
    expect(
      AddressRecordCreateSchema.safeParse({ displayMode: 'ui', data, tags: ['bad"tag'] }).success,
    ).toBe(false)
    expect(
      AddressRecordCreateSchema.safeParse({ displayMode: 'ui', data, category: 'bad"cat' }).success,
    ).toBe(false)
  })

  it('accepts partial category and tag updates', () => {
    const parsed = AddressRecordUpdateSchema.parse({
      category: 'Personal',
      tags: ['family'],
      isPinned: true,
    })
    expect(parsed.category).toBe('Personal')
    expect(parsed.tags).toEqual(['family'])
    expect(parsed.isPinned).toBe(true)
  })

  it('normalizes record filters', () => {
    const parsed = AddressRecordQuerySchema.parse({
      tag: '  VIP ',
      category: '  Clients ',
    })
    expect(parsed.tag).toBe('VIP')
    expect(parsed.category).toBe('Clients')
  })

  it('bounds batch deletion to safe ids', () => {
    expect(AddressRecordBatchDeleteSchema.safeParse({ ids: ['a', 'b-c'] }).success).toBe(true)
    expect(AddressRecordBatchDeleteSchema.safeParse({ ids: [] }).success).toBe(false)
    expect(AddressRecordBatchDeleteSchema.safeParse({ ids: ['bad id'] }).success).toBe(false)
    expect(
      AddressRecordBatchDeleteSchema.safeParse({
        ids: Array.from({ length: ADDRESS_LIMITS.maxBatchDelete + 1 }, (_, index) => `id${index}`),
      }).success,
    ).toBe(false)
  })

  it('validates batch metadata changes', () => {
    expect(
      AddressRecordBatchUpdateSchema.safeParse({
        ids: ['a'],
        category: 'Clients',
        addTags: ['VIP'],
        removeTags: ['Old'],
      }).success,
    ).toBe(true)
    expect(AddressRecordBatchUpdateSchema.safeParse({ ids: ['a'] }).success).toBe(false)
    expect(
      AddressRecordBatchUpdateSchema.safeParse({
        ids: Array.from({ length: ADDRESS_LIMITS.maxBatchDelete + 1 }, (_, index) => `id${index}`),
        category: 'Clients',
      }).success,
    ).toBe(false)
  })

  it('validates imported backups', () => {
    const record = {
      displayMode: 'ui',
      data,
      label: 'Imported',
      category: 'Backup',
      tags: ['restore'],
      lastUsedAt: 123,
    }
    expect(AddressImportSchema.safeParse({ version: 1, records: [record] }).success).toBe(true)
    expect(AddressImportSchema.safeParse({ records: [] }).success).toBe(false)
    expect(
      AddressImportSchema.safeParse({
        records: Array.from({ length: ADDRESS_LIMITS.maxImportRecords + 1 }, () => record),
      }).success,
    ).toBe(false)
    expect(
      AddressImportSchema.safeParse({
        records: [{ ...record, lastUsedAt: -1 }],
      }).success,
    ).toBe(false)
  })
})
