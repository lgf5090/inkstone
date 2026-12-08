// @vitest-environment node
import { describe, expect, it } from 'vitest'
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

const FLAGS: DatabaseCapabilityFlag[] = [
  'canCancelQuery',
  'supportsPersistentTransaction',
  'supportsKeysetPagination',
  'supportsSchemaRebuild',
  'supportsForeignKeyToggle',
  'supportsTimeTravel',
  'supportsBranching',
  'supportsBackupRestore',
  'supportsAttachDatabase',
  'supportsVirtualTables',
  'supportsPersistentStorage',
]

const DRIVER_TYPES: DatabaseDriverType[] = ['d1', 'turso', 'sqlite']

describe('database Studio capability contract', () => {
  it('provides every flag, limit, transaction mode and reason for each driver', () => {
    expect(Object.keys(DATABASE_CAPABILITIES).toSorted()).toEqual([...DRIVER_TYPES].toSorted())
    for (const type of DRIVER_TYPES) {
      const capabilities = getDatabaseCapabilities(type) satisfies DatabaseCapabilities
      for (const flag of FLAGS) {
        expect(typeof capabilities[flag], `${type}.${flag}`).toBe('boolean')
        if (!capabilities[flag]) {
          expect(capabilities.unavailableReasons[flag], `${type}.${flag} reason`).toBeTruthy()
        }
      }
      expect(capabilities.maxSqlBytes).toBeGreaterThan(0)
      expect(capabilities.maxParameters).toBeGreaterThan(0)
      expect(capabilities.maxResultBytes).toBe(8 * 1024 * 1024)
      expect(capabilities.maxResultRows).toBe(2_000)
      expect(capabilities.summary).toBeTruthy()
    }
  })

  it('describes D1 as batch-only with its upstream and Studio limits', () => {
    const d1 = getDatabaseCapabilities('d1')
    expect(d1).toMatchObject({
      canCancelQuery: false,
      supportsPersistentTransaction: false,
      supportsKeysetPagination: true,
      supportsSchemaRebuild: true,
      supportsForeignKeyToggle: false,
      supportsTimeTravel: true,
      supportsBranching: false,
      supportsBackupRestore: true,
      supportsAttachDatabase: false,
      supportsVirtualTables: false,
      maxSqlBytes: 100 * 1024,
      maxParameters: 100,
      maxResultBytes: 8 * 1024 * 1024,
      maxResultRows: 2_000,
      transactionMode: 'batch',
    })
    expect(d1.summary).toMatch(/batch transaction/i)
    expect(d1.summary).toMatch(/100 KB/)
    expect(d1.summary).toMatch(/100 parameters/)
    expect(d1.unavailableReasons.supportsPersistentTransaction).toMatch(/batch|request/i)
  })

  it('describes Turso as libSQL batch-backed with branching and backup support', () => {
    const turso = getDatabaseCapabilities('turso')
    expect(turso).toMatchObject({
      canCancelQuery: false,
      supportsPersistentTransaction: false,
      supportsKeysetPagination: true,
      supportsSchemaRebuild: true,
      supportsForeignKeyToggle: false,
      supportsTimeTravel: false,
      supportsBranching: true,
      supportsBackupRestore: true,
      supportsAttachDatabase: false,
      supportsVirtualTables: true,
      maxSqlBytes: 500_000,
      maxParameters: 1_000,
      transactionMode: 'libsql-batch',
    })
    expect(turso.summary).toMatch(/libSQL/i)
    expect(turso.unavailableReasons.supportsPersistentTransaction).toMatch(/libSQL|request/i)
  })

  it('describes local SQLite Worker transactions and OPFS persistence with a memory fallback', () => {
    const sqlite = getDatabaseCapabilities('sqlite')
    expect(sqlite).toMatchObject({
      canCancelQuery: true,
      supportsPersistentTransaction: true,
      supportsKeysetPagination: true,
      supportsSchemaRebuild: true,
      supportsForeignKeyToggle: true,
      supportsTimeTravel: false,
      supportsBranching: false,
      supportsBackupRestore: true,
      supportsAttachDatabase: true,
      supportsVirtualTables: true,
      supportsPersistentStorage: true,
      maxSqlBytes: 500_000,
      maxParameters: 1_000,
      transactionMode: 'persistent',
    })
    expect(sqlite.summary).toMatch(/Worker/i)
    expect(sqlite.summary).toMatch(/OPFS/i)
    expect(sqlite.summary).toMatch(/memory fallback|without OPFS/i)
  })

  it('distinguishes Worker cancellation from the main-thread SQLite fallback', () => {
    const worker = new SqliteWorkerDriver({ kind: 'local', label: 'worker' })
    const memory = createDriver({ kind: 'local', label: 'memory' })
    try {
      expect(worker.canCancelQuery).toBe(true)
      expect(memory.canCancelQuery).toBe(false)
      expect(getDatabaseCapabilities('sqlite').unavailableReasons.canCancelQuery).toMatch(/main-thread/)
    } finally {
      worker.close()
      memory.close()
    }
  })
})
