import { afterEach, describe, expect, it, vi } from 'vitest'
import { D1_MAX_BOUND_PARAMETERS, D1_MAX_SQL_BYTES } from '../src/shared/development/database/types'
import { D1ApiError, encodeD1Statement, executeD1Query } from '../src/worker/development/database/d1'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('D1 parameter encoding', () => {
  it('keeps ordinary JSON parameters and SQL unchanged', () => {
    expect(encodeD1Statement('SELECT ?, ?, ?, ?', [1, 'text', true, null])).toEqual({
      sql: 'SELECT ?, ?, ?, ?',
      params: [1, 'text', true, null],
    })
  })

  it('casts exact int64 text and inlines BLOB values as hex literals', () => {
    expect(encodeD1Statement('UPDATE t SET id = ?, payload = ? WHERE id = ?', [
      9_007_199_254_740_993n,
      new Uint8Array([0, 1, 254, 255]),
      7n,
    ])).toEqual({
      sql: "UPDATE t SET id = CAST(? AS INTEGER), payload = X'0001feff' WHERE id = CAST(? AS INTEGER)",
      params: ['9007199254740993', '7'],
    })
  })

  it('does not rewrite placeholder-like text in literals or comments', () => {
    const sql = "SELECT '?', ':name', '-- ?' /* ? */, :name, @other, $last"
    expect(encodeD1Statement(sql, ['a', 'b', 'c'])).toEqual({
      sql: "SELECT '?', ':name', '-- ?' /* ? */, ?, ?, ?",
      params: ['a', 'b', 'c'],
    })
  })

  it('supports numbered placeholders without duplicating parameter slots', () => {
    expect(encodeD1Statement('SELECT ?2, ?1, ?2', ['a', 'b'])).toEqual({
      sql: 'SELECT ?, ?, ?',
      params: ['b', 'a', 'b'],
    })
  })

  it('rejects undefined, missing, extra and over-budget parameters', () => {
    expect(() => encodeD1Statement('SELECT ?', [undefined])).toThrow(/cannot be undefined/i)
    expect(() => encodeD1Statement('SELECT ?', [])).toThrow(/more placeholders/i)
    expect(() => encodeD1Statement('SELECT 1', [1])).toThrow(/every bound parameter/i)
    expect(() => encodeD1Statement('SELECT ?', Array.from({ length: D1_MAX_BOUND_PARAMETERS + 1 }, () => 1))).toThrow(/at most 100/i)
  })

  it('rejects BLOB expansion beyond the D1 SQL byte limit', () => {
    const bytes = new Uint8Array(Math.ceil(D1_MAX_SQL_BYTES / 2))
    expect(() => encodeD1Statement('SELECT ?', [bytes])).toThrow(/byte limit/i)
  })

  it('sends encoded parameters through the D1 REST adapter', async () => {
    const fetchMock = vi.fn(async (..._args: Parameters<typeof fetch>) => new Response(JSON.stringify({
      success: true,
      result: [{ success: true, results: [], meta: { changes: 0 } }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)

    await executeD1Query({
      accountId: 'account',
      apiToken: 'token',
      databaseId: 'database',
      sql: 'SELECT ?',
      params: [9_007_199_254_740_993n],
    })

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit
    expect(JSON.parse(String(init.body))).toEqual({
      sql: 'SELECT CAST(? AS INTEGER)',
      params: ['9007199254740993'],
    })
  })

  it('uses a typed API error for invalid D1 parameter contracts', () => {
    expect(() => encodeD1Statement('SELECT ?', [undefined])).toThrow(D1ApiError)
  })
})
