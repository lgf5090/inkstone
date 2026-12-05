import { describe, expect, it } from 'vitest'
import { generateAddress } from '@shared/tools/address/engine/generate'
import type { AddressRecord } from '@shared/tools/address/types'
import { buildAddressBackup, parseAddressBackup } from './lib'

const data = generateAddress({
  country: 'us',
  displayMode: 'ui',
  seed: 'backup-record',
  locale: 'en-US',
})

const record: AddressRecord = {
  id: 'record-1',
  label: 'Work US',
  note: 'Client onboarding',
  category: 'Clients',
  tags: ['VIP', 'Work'],
  isPinned: true,
  country: 'us',
  regionCode: data.regionCode,
  displayMode: 'ui',
  data,
  createdAt: 100,
  updatedAt: 200,
  lastUsedAt: 300,
}

describe('address favorites backup', () => {
  it('serializes the favorites metadata and address data', () => {
    const backup = buildAddressBackup([record], 1_700_000_000_000)
    expect(backup.version).toBe(1)
    expect(backup.exportedAt).toBe(1_700_000_000_000)
    expect(backup.records).toEqual([
      {
        label: 'Work US',
        note: 'Client onboarding',
        category: 'Clients',
        tags: ['VIP', 'Work'],
        displayMode: 'ui',
        data,
        lastUsedAt: 300,
      },
    ])
  })

  it('reads object and array backups', () => {
    const backup = buildAddressBackup([record], 1_700_000_000_000)
    expect(parseAddressBackup(JSON.stringify(backup))).toEqual(backup.records)
    expect(parseAddressBackup(JSON.stringify(backup.records))).toEqual(backup.records)
  })

  it('rejects malformed backups', () => {
    expect(parseAddressBackup('not json')).toBeNull()
    expect(parseAddressBackup('null')).toBeNull()
    expect(parseAddressBackup('{}')).toBeNull()
    expect(parseAddressBackup('{"records":"nope"}')).toBeNull()
    expect(parseAddressBackup('{"records":[]}')).toEqual([])
  })
})
