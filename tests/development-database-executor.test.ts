// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  queries: [] as Array<{ sql: string; params: unknown[] }>,
  fail: false,
}))

vi.mock('../src/worker/development/database/query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/worker/development/database/query')>()
  return {
    ...actual,
    executeQuery: async (_env: unknown, _db: unknown, _userId: string, _connectionId: string, sql: string, params: unknown[] = []) => {
      if (state.fail) throw new actual.QueryFailure('permission', 'Authentication error')
      state.queries.push({ sql, params })
      return { columns: ['a'], rows: [[1]], durationMs: 1 }
    },
  }
})

vi.mock('../src/worker/development/database/store', () => ({
  listConnections: async () => [{ id: '0123456789abcdefghjkmnpqrs', name: 'One', type: 'd1', d1DatabaseName: 'db' }],
}))

import { executeDatabaseTool, formatToolResult } from '../src/worker/development/database/executor'
import type { Env } from '../src/worker/env'

const env = { DB: {} } as Env

beforeEach(() => {
  state.queries = []
  state.fail = false
})

describe('database tool executor', () => {
  it('surfaces a classified query failure instead of a generic internal error', async () => {
    state.fail = true
    await expect(executeDatabaseTool(env, 'u1', 'list_tables', {
      connectionId: '0123456789abcdefghjkmnpqrs',
    })).rejects.toMatchObject({ status: 403, message: 'The database refused the credentials' })
  })

  it('formats rows and truncates cell text', () => {
    const formatted = formatToolResult({ columns: ['a', 'b'], rows: [[1, 'x'.repeat(600)]], durationMs: 1 })
    expect(formatted.rows[0]?.a).toBe(1)
    expect(String(formatted.rows[0]?.b).endsWith('…')).toBe(true)
    expect(formatted.truncated).toBe(false)
  })

  it('lists tables by name', async () => {
    const result = await executeDatabaseTool(env, 'u1', 'list_tables', { connectionId: '0123456789abcdefghjkmnpqrs' }) as { rows: unknown[] }
    expect(result.rows).toHaveLength(1)
    expect(state.queries[0]?.sql).toContain('sqlite_master')
  })

  it('requires confirm for writes, refuses destructive statements, and accepts reads', async () => {
    await expect(executeDatabaseTool(env, 'u1', 'run_query', {
      connectionId: '0123456789abcdefghjkmnpqrs',
      sql: 'delete from t where id = 1',
    })).rejects.toThrow('confirm')
    expect(state.queries).toHaveLength(0)

    await executeDatabaseTool(env, 'u1', 'run_query', {
      connectionId: '0123456789abcdefghjkmnpqrs',
      sql: 'delete from t where id = 1',
      confirm: true,
    })
    expect(state.queries).toHaveLength(1)

    await expect(executeDatabaseTool(env, 'u1', 'run_query', {
      connectionId: '0123456789abcdefghjkmnpqrs',
      sql: 'delete from t',
      confirm: true,
    })).rejects.toThrow('destructive')

    await expect(executeDatabaseTool(env, 'u1', 'run_query', {
      connectionId: '0123456789abcdefghjkmnpqrs',
      sql: 'WITH doomed AS (SELECT id FROM t) DELETE FROM t',
      confirm: true,
    })).rejects.toThrow('destructive')

    await expect(executeDatabaseTool(env, 'u1', 'run_query', {
      connectionId: '0123456789abcdefghjkmnpqrs',
      sql: 'WITH doomed AS (SELECT id FROM t) DELETE FROM t WHERE id IN (SELECT id FROM doomed)',
    })).rejects.toThrow('confirm')

    await executeDatabaseTool(env, 'u1', 'run_query', {
      connectionId: '0123456789abcdefghjkmnpqrs',
      sql: 'select * from t',
    })
    expect(state.queries).toHaveLength(2)
  })

  it('quotes a preview table and clamps its limit', async () => {
    await executeDatabaseTool(env, 'u1', 'preview_table', { connectionId: '0123456789abcdefghjkmnpqrs', table: 't', limit: 150 })
    expect(state.queries[0]?.sql).toBe('SELECT * FROM "t" LIMIT 150')
    expect(state.queries[0]?.params).toEqual([])
  })

  it('prefixes explain queries and refuses writes or scripts', async () => {
    await executeDatabaseTool(env, 'u1', 'explain_query', { connectionId: '0123456789abcdefghjkmnpqrs', sql: 'select 1' })
    expect(state.queries[0]?.sql).toBe('EXPLAIN QUERY PLAN select 1')

    await expect(executeDatabaseTool(env, 'u1', 'explain_query', {
      connectionId: '0123456789abcdefghjkmnpqrs',
      sql: 'select 1; delete from t',
    })).rejects.toThrow('one statement')
    await expect(executeDatabaseTool(env, 'u1', 'explain_query', {
      connectionId: '0123456789abcdefghjkmnpqrs',
      sql: 'delete from t',
    })).rejects.toThrow('read-only')
    expect(state.queries).toHaveLength(1)
  })
})
