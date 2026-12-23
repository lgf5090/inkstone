// @vitest-environment node
import { beforeAll, describe, expect, it } from 'vitest'
import type {
  DatabaseCapabilities,
  DatabaseCapabilityFlag,
  DatabaseDriverType,
} from '../src/shared/development/database/types'
import {
  createDriver,
  DATABASE_CAPABILITIES,
  getDatabaseCapabilities,
  SqliteWorkerDriver,
} from '../src/client/features/development/database/drivers'
import {
  databaseCapabilityReason,
  databaseCapabilitySummary,
} from '../src/client/features/development/database/capability-text'

const FLAGS: DatabaseCapabilityFlag[] = [
  'canCancelQuery',
  'supportsSchemaRebuild',
  'supportsForeignKeyToggle',
]

const DRIVER_TYPES: DatabaseDriverType[] = ['d1', 'turso', 'sqlite']

beforeAll(async () => {
  const { initI18n, setLocale } = await import('../src/client/lib/i18n')
  await initI18n()
  await setLocale('en-US', false)
})

describe('database Studio capability contract', () => {
  it('provides every flag, limit and reason for each driver', () => {
    expect(Object.keys(DATABASE_CAPABILITIES).toSorted()).toEqual([...DRIVER_TYPES].toSorted())
    for (const type of DRIVER_TYPES) {
      const capabilities = getDatabaseCapabilities(type) satisfies DatabaseCapabilities
      for (const flag of FLAGS) {
        expect(typeof capabilities[flag], `${type}.${flag}`).toBe('boolean')
        if (!capabilities[flag]) {
          expect(capabilities.unavailableCapabilities, `${type}.${flag} reason`).toContain(flag)
        }
      }
      expect(capabilities.maxSqlBytes).toBeGreaterThan(0)
      expect(capabilities.maxParameters).toBeGreaterThan(0)
      expect(capabilities.maxResultBytes).toBe(8 * 1024 * 1024)
      expect(capabilities.maxResultRows).toBe(2_000)
      expect(databaseCapabilitySummary(type)).toBeTruthy()
    }
  })

  it('describes D1 as batch-only with its upstream and Studio limits', () => {
    const d1 = getDatabaseCapabilities('d1')
    expect(d1).toMatchObject({
      canCancelQuery: false,
      supportsSchemaRebuild: true,
      supportsForeignKeyToggle: false,
      maxSqlBytes: 100 * 1024,
      maxParameters: 100,
      maxResultBytes: 8 * 1024 * 1024,
      maxResultRows: 2_000,
    })
    expect(databaseCapabilitySummary('d1')).toMatch(/batch transaction/i)
    expect(databaseCapabilitySummary('d1')).toMatch(/100 KB/)
    expect(databaseCapabilitySummary('d1')).toMatch(/100 parameters/)
    expect(databaseCapabilityReason('d1', 'supportsForeignKeyToggle')).toMatch(/foreign_keys/i)
  })

  it('describes Turso as libSQL batch-backed with the same Studio limits', () => {
    const turso = getDatabaseCapabilities('turso')
    expect(turso).toMatchObject({
      canCancelQuery: false,
      supportsSchemaRebuild: true,
      supportsForeignKeyToggle: false,
      maxSqlBytes: 500_000,
      maxParameters: 1_000,
    })
    expect(databaseCapabilitySummary('turso')).toMatch(/libSQL/i)
  })

  it('describes local SQLite Worker transactions and OPFS persistence with a memory fallback', () => {
    const sqlite = getDatabaseCapabilities('sqlite')
    expect(sqlite).toMatchObject({
      canCancelQuery: true,
      supportsSchemaRebuild: true,
      supportsForeignKeyToggle: true,
      maxSqlBytes: 500_000,
      maxParameters: 1_000,
    })
    expect(databaseCapabilitySummary('sqlite')).toMatch(/Worker/i)
    expect(databaseCapabilitySummary('sqlite')).toMatch(/OPFS/i)
    expect(databaseCapabilitySummary('sqlite')).toMatch(/memory fallback|without OPFS/i)
  })

  it('distinguishes Worker cancellation from the main-thread SQLite fallback', () => {
    const worker = new SqliteWorkerDriver({ kind: 'local', label: 'worker' })
    const memory = createDriver({ kind: 'local', label: 'memory' })
    try {
      expect(worker.canCancelQuery).toBe(true)
      expect(memory.canCancelQuery).toBe(false)
      expect(databaseCapabilityReason('sqlite', 'canCancelQuery')).toMatch(/main-thread/)
    } finally {
      worker.close()
      memory.close()
    }
  })
})
