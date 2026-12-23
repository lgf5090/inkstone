// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it } from 'vitest'
import { DEVELOPMENT_DATABASE_SCHEMA_STATEMENTS } from '../src/worker/development/database/schema'
import { getDatabasePreferences, saveDatabasePreferences } from '../src/worker/development/database/store-preferences'
import { claimScheduledTaskRun, findScheduledTask, insertScheduledTask, listDueScheduledTasks, listScheduledTasks, recordScheduledTaskRun, updateScheduledTask } from '../src/worker/development/database/store-tasks'
import { validateScheduledTaskSql } from '../src/worker/development/database/tasks'
import { makeD1 } from './doubles/d1-sqlite'

let db: D1Database

beforeEach(() => {
  const sqlite = new DatabaseSync(':memory:')
  for (const statement of DEVELOPMENT_DATABASE_SCHEMA_STATEMENTS) sqlite.exec(statement)
  db = makeD1(sqlite)
})

describe('database preference store', () => {
  it('stores per-user preferences and increments the revision', async () => {
    expect(await getDatabasePreferences(db, 'alice')).toEqual({ preferences: {}, revision: 0, updatedAt: 0 })
    const first = await saveDatabasePreferences(db, 'alice', { 'inkstone.development.database.layout': '{"sidebarWidth":240}' }, 100)
    expect(first.revision).toBe(1)
    expect(first.preferences['inkstone.development.database.layout']).toBe('{"sidebarWidth":240}')
    const second = await saveDatabasePreferences(db, 'alice', { 'inkstone.development.database.layout': '{"sidebarWidth":260}' }, 200)
    expect(second.revision).toBe(2)
    expect((await getDatabasePreferences(db, 'bob')).preferences).toEqual({})
  })
})

describe('scheduled database task store', () => {
  it('tracks due tasks, claims them once, and records the result', async () => {
    await insertScheduledTask(db, 'alice', {
      id: 'task-a',
      connectionId: 'conn-a',
      name: 'Hourly report',
      sql: 'SELECT 1',
      schedule: '0 * * * *',
      enabled: true,
      allowWrite: false,
      nextRunAt: 1_000,
      createdAt: 100,
      updatedAt: 100,
    })
    const due = await listDueScheduledTasks(db, 1_000, 10)
    expect(due).toHaveLength(1)
    expect(due[0]!.task.name).toBe('Hourly report')
    expect(await claimScheduledTaskRun(db, 'alice', 'task-a', 1_000, 2_000)).toBe(true)
    expect(await claimScheduledTaskRun(db, 'alice', 'task-a', 1_000, 2_000)).toBe(false)
    const updated = await recordScheduledTaskRun(db, 'alice', 'task-a', {
      lastRunAt: 1_100,
      lastStatus: 'success',
      lastError: null,
      lastDurationMs: 42,
      nextRunAt: 3_600_000,
    })
    expect(updated?.lastStatus).toBe('success')
    expect(updated?.lastDurationMs).toBe(42)
    expect(await findScheduledTask(db, 'bob', 'task-a')).toBeNull()
    await updateScheduledTask(db, 'alice', 'task-a', { enabled: false }, 200)
    expect((await listScheduledTasks(db, 'alice'))[0]!.enabled).toBe(false)
  })

  it('requires explicit write permission and one statement for scheduled SQL', () => {
    expect(validateScheduledTaskSql('SELECT 1;', false)).toBe('SELECT 1;')
    expect(() => validateScheduledTaskSql('SELECT 1; SELECT 2', false)).toThrow(/exactly one/)
    expect(() => validateScheduledTaskSql('DELETE FROM users', false)).toThrow(/allowWrite/)
    expect(validateScheduledTaskSql('DELETE FROM users', true)).toBe('DELETE FROM users')
  })
})