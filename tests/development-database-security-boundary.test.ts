// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { executeD1Query } from '../src/worker/development/database/d1'
import { executeQuery } from '../src/worker/development/database/query'
import { assertReadOnlyStatement, explainSql } from '../src/worker/development/database/tool-core'
import { isAgentWrite } from '../src/worker/development/database/ai'
import type { Env } from '../src/worker/env'

const CONNECTION_ID = '0123456789abcdefghjkmnpqrs'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('database read-only execution boundary', () => {
  it('rejects multi-statement explain payloads before prefixing', () => {
    expect(() => explainSql('SELECT 1; DELETE FROM important_table')).toThrow('one statement')
    expect(() => explainSql('DELETE FROM important_table')).toThrow('read-only')
    expect(explainSql('SELECT * FROM important_table')).toBe(
      'EXPLAIN QUERY PLAN SELECT * FROM important_table',
    )
  })

  it('rejects writes hidden in an explain tool call when agent writes are off', () => {
    expect(isAgentWrite('explain_query', {
      sql: 'SELECT 1; DELETE FROM important_table',
    })).toBe(true)
    expect(isAgentWrite('explain_query', { sql: 'DELETE FROM important_table' })).toBe(true)
    expect(isAgentWrite('explain_query', { sql: 'SELECT 1' })).toBe(false)
  })

  it('rejects multi-statement queries before resolving a connection', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await expect(executeQuery(
      {} as Env,
      {} as D1Database,
      'user-a',
      CONNECTION_ID,
      'SELECT 1; DELETE FROM important_table',
    )).rejects.toMatchObject({ status: 400, message: 'Run one statement at a time.' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects D1 responses that contain more than one statement result', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      success: true,
      result: [
        { success: true, results: [{ id: 1 }], meta: {} },
        { success: true, results: [], meta: { changes: 1 } },
      ],
    })))
    await expect(executeD1Query({
      accountId: 'acct-1',
      apiToken: 'token',
      databaseId: 'db-1',
      sql: 'SELECT 1; DELETE FROM important_table',
    })).rejects.toMatchObject({
      name: 'D1ApiError',
      message: 'Cloudflare API returned 2 result(s) for one statement',
    })
  })

  it('keeps a single read-only statement available to explain', () => {
    expect(assertReadOnlyStatement('WITH x AS (SELECT 1) SELECT * FROM x')).toBe(
      'WITH x AS (SELECT 1) SELECT * FROM x',
    )
  })
})
