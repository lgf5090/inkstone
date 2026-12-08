// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  appendQueryPair,
  encodeResolvedQuery,
  paramsFromUrl,
  queryKeysOf,
  urlFromParams,
  urlWithoutQuery,
} from '../src/client/features/development/api-tester/lib/url-params'
import type { KeyValue } from '../src/shared/development/api-tester/types'

const row = (patch: Partial<KeyValue> = {}): KeyValue => ({
  id: 'r1',
  key: 'q',
  value: '1',
  enabled: true,
  ...patch,
})

describe('reading a query into the params table', () => {
  it('derives one row per pair and keeps the order the URL spells', () => {
    const rows = paramsFromUrl('https://api.example.com/users?b=2&a=1&a=3', [])
    expect(rows.map((entry) => [entry.key, entry.value])).toEqual([['b', '2'], ['a', '1'], ['a', '3']])
    expect(rows.every((entry) => entry.enabled)).toBe(true)
  })

  it('decodes a pair so the table shows what the reader meant', () => {
    const rows = paramsFromUrl('https://api.example.com/users?q=hello%20world&flag', [])
    expect(rows.map((entry) => [entry.key, entry.value])).toEqual([['q', 'hello world'], ['flag', '']])
  })

  it('keeps the row identity of a pair that did not change', () => {
    const previous = [row({ id: 'kept', key: 'q', value: '1' })]
    const rows = paramsFromUrl('https://api.example.com/users?q=1', previous)
    expect(rows[0]?.id).toBe('kept')
  })

  it('carries a disabled row the URL does not carry', () => {
    const previous = [row({ id: 'off', key: 'debug', value: 'x', enabled: false })]
    const rows = paramsFromUrl('https://api.example.com/users?q=1', previous)
    expect(rows.map((entry) => entry.id)).toEqual([expect.any(String), 'off'])
    expect(rows[1]?.enabled).toBe(false)
  })

  it('drops a disabled row once the URL carries its key again', () => {
    const previous = [row({ id: 'off', key: 'debug', value: 'x', enabled: false })]
    const rows = paramsFromUrl('https://api.example.com/users?debug=y', previous)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ key: 'debug', value: 'y', enabled: true })
  })

  it('treats a ? inside a fragment as no query at all', () => {
    const rows = paramsFromUrl('https://api.example.com/users#frag?a=1', [])
    expect(rows).toEqual([])
  })

  it('leaves a relative URL alone', () => {
    expect(paramsFromUrl('/users?q=1', [])).toEqual([row({ id: expect.any(String), key: 'q', value: '1' })])
    expect(urlWithoutQuery('/users')).toBe('/users')
  })
})

describe('writing the table back into the URL', () => {
  it('rebuilds the query from the enabled rows', () => {
    const url = urlFromParams('https://api.example.com/users?old=1', [
      row({ key: 'q', value: '1' }),
      row({ id: 'r2', key: 'page', value: '2' }),
    ])
    expect(url).toBe('https://api.example.com/users?q=1&page=2')
  })

  it('leaves a disabled row out of the query', () => {
    const url = urlFromParams('https://api.example.com/users', [
      row({ key: 'q', value: '1' }),
      row({ id: 'r2', key: 'debug', value: 'x', enabled: false }),
    ])
    expect(url).toBe('https://api.example.com/users?q=1')
  })

  it('keeps a {{variable}} in a cell resolvable', () => {
    const url = urlFromParams('https://api.example.com/users', [row({ key: 'q', value: '{{term}}' })])
    expect(url).toBe('https://api.example.com/users?q={{term}}')
  })

  it('encodes a literal cell that is not a placeholder', () => {
    const url = urlFromParams('https://api.example.com/users', [row({ key: 'q', value: 'a b&c' })])
    expect(url).toBe('https://api.example.com/users?q=a%20b%26c')
  })

  it('keeps the fragment after the query', () => {
    const url = urlFromParams('https://api.example.com/users#top', [row({ key: 'q', value: '1' })])
    expect(url).toBe('https://api.example.com/users?q=1#top')
  })

  it('removes the query when no row is enabled', () => {
    expect(urlFromParams('https://api.example.com/users?q=1', [])).toBe('https://api.example.com/users')
  })
})

describe('the send side', () => {
  it('reports the keys a query already carries', () => {
    expect([...queryKeysOf('https://api.example.com/users?a=1&b=2&c')]).toEqual(['a', 'b', 'c'])
    expect([...queryKeysOf('https://api.example.com/users')]).toEqual([])
  })

  it('encodes only what a resolved query cannot carry raw', () => {
    expect(encodeResolvedQuery('https://api.example.com/u?q=hello world&a=1,2&b=c+d')).toBe(
      'https://api.example.com/u?q=hello%20world&a=1,2&b=c+d',
    )
  })

  it('leaves a path untouched', () => {
    expect(encodeResolvedQuery('https://api.example.com/a b?q=1')).toBe('https://api.example.com/a b?q=1')
  })

  it('appends a pair without re-encoding what is already there', () => {
    expect(appendQueryPair('https://api.example.com/u?a=1,2', 'k', 'v w')).toBe(
      'https://api.example.com/u?a=1,2&k=v%20w',
    )
    expect(appendQueryPair('https://api.example.com/u', 'k', 'v')).toBe('https://api.example.com/u?k=v')
  })

  it('round-trips a URL through the table without changing what the reader meant', () => {
    const original = 'https://api.example.com/users?a=1,2&b=c+d&e=%2F'
    const rows = paramsFromUrl(original, [])
    const rebuilt = urlFromParams(original, rows)
    // A table edit normalises the encoding, which is expected; what must survive is the decoded value.
    expect(paramsFromUrl(rebuilt, []).map((entry) => [entry.key, entry.value])).toEqual(
      rows.map((entry) => [entry.key, entry.value]),
    )
  })

  it('leaves a query nobody edited byte for byte on the way out', () => {
    const original = 'https://api.example.com/users?a=1,2&b=c+d&e=%2F'
    expect(encodeResolvedQuery(original)).toBe(original)
  })
})
