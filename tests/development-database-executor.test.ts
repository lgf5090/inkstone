// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  queries: [] as Array<{ sql: string; params: unknown[] }>,
  fail: false,
  truncated: false,
  production: false,
}))

vi.mock('../src/worker/development/database/query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/worker/development/database/query')>()
  return {
    ...actual,
    executeQuery: async (_env: unknown, _db: unknown, _userId: string, _connectionId: string, sql: string, params: unknown[] = []) => {
      if (state.fail) throw new actual.QueryFailure('permission', 'Authentication error')
      state.queries.push({ sql, params })
      return { columns: ['a'], rows: [[1]], durationMs: 1, ...(state.truncated ? { truncated: true } : {}) }
    },
  }
})

vi.mock('../src/worker/development/database/store', () => ({
  listConnections: async () => [{ id: '0123456789abcdefghjkmnpqrs', name: 'One', type: 'd1', d1DatabaseName: 'db' }],
  findConnection: async () => ({
    id: '0123456789abcdefghjkmnpqrs',
    name: 'One',
    type: 'd1',
    production: state.production,
    readOnly: false,
    unlockedUntil: 0,
  }),
}))

vi.mock('../src/worker/assistant/tools', () => ({
  ToolError: class ToolError extends Error {},
}))

import { executeDatabaseTool, formatToolResult } from '../src/worker/development/database/executor'
import { DATABASE_TOOLS } from '../src/worker/assistant/database-tools'
import type { ToolContext } from '../src/worker/assistant/tools'
import type { Env } from '../src/worker/env'

const env = { DB: {} } as Env

beforeEach(() => {
  state.queries = []
  state.fail = false
  state.truncated = false
  state.production = false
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

  it('preserves upstream truncation in compact assistant results', async () => {
    state.truncated = true
    const definition = DATABASE_TOOLS.find((tool) => tool.name === 'database_run_query')
    if (!definition || !('run' in definition)) throw new Error('Missing database_run_query tool')
    const ctx = {
      env,
      store: { userId: 'u1' },
      databaseConnectionId: '0123456789abcdefghjkmnpqrs',
    } as unknown as ToolContext

    const result = await definition.run({ sql: 'select 1' }, ctx)
    expect(result).toMatchObject({ columns: ['a'], rows: [[1]], rowCount: 1, truncated: true })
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

  it('refuses agent writes to production connections with a localized terminal error while allowing reads', async () => {
    state.production = true
    const connectionId = '0123456789abcdefghjkmnpqrs'

    const zh = await executeDatabaseTool(env, 'u1', 'run_query', {
      connectionId,
      sql: 'update t set v = 1 where id = 1',
      confirm: true,
    }).catch((error: unknown) => error)
    expect(zh).toMatchObject({ name: 'DatabaseToolTerminalError', code: 'database_production_readonly_for_agent' })
    expect((zh as Error).message).toMatch(/生产连接不允许/)
    expect(state.queries).toHaveLength(0)

    const en = await executeDatabaseTool(env, 'u1', 'run_query', {
      connectionId,
      sql: 'update t set v = 1 where id = 1',
      confirm: true,
    }, 'en-US').catch((error: unknown) => error)
    expect((en as Error).message).toMatch(/cannot write to a production connection/)

    await executeDatabaseTool(env, 'u1', 'run_query', { connectionId, sql: 'select * from t' })
    expect(state.queries).toHaveLength(1)

    state.production = false
    await executeDatabaseTool(env, 'u1', 'run_query', {
      connectionId,
      sql: 'update t set v = 1 where id = 1',
      confirm: true,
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
