// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { matchMockPath, mockMethodMatches, renderMockTemplate } from '../src/shared/development/api-tester/mock-template'

describe('mock path matching', () => {
  it('captures named segments and decodes them', () => {
    expect(matchMockPath('/users/:id/posts/:postId', '/users/42/posts/a%20b')).toEqual({ id: '42', postId: 'a b' })
    expect(matchMockPath('/', '/')).toEqual({})
    expect(matchMockPath('/users/:id', '/users')).toBeNull()
    expect(matchMockPath('/users/:id', '/users/1/extra')).toBeNull()
    expect(matchMockPath('/users/:id', '/orders/1')).toBeNull()
  })

  it('supports trailing wildcards', () => {
    expect(matchMockPath('/files/*', '/files/a/b/c.txt')).toEqual({ '*': 'a/b/c.txt' })
    expect(matchMockPath('/files/*', '/files')).toEqual({ '*': '' })
  })

  it('matches exact methods and ANY', () => {
    expect(mockMethodMatches('GET', 'get')).toBe(true)
    expect(mockMethodMatches('GET', 'POST')).toBe(false)
    expect(mockMethodMatches('ANY', 'PATCH')).toBe(true)
  })
})

describe('mock template rendering', () => {
  it('renders generated values and leaves unknown expressions intact', () => {
    let value = 0
    const random = () => {
      value = (value + 0.25) % 1
      return value
    }
    const rendered = renderMockTemplate(
      '{"id":"{{mock:int}}","uuid":"{{mock:uuid}}","ts":{{mock:timestamp}},"iso":"{{mock:iso}}","ok":{{mock:boolean}},"name":"{{mock:name}}","email":"{{mock:email}}","id2":"{{params.id}}","q":"{{query.q}}","keep":"{{nope}}"}',
      {
        params: { id: '42' },
        request: { method: 'GET', path: '/users/42', query: { q: 'hi' } },
        now: 1_700_000_000_000,
        random,
      },
    )
    const parsed = JSON.parse(rendered) as Record<string, string | number | boolean>
    expect(parsed.id).toBe('2500')
    expect(parsed.uuid).toMatch(/^[0-9a-f-]{36}$/)
    expect(parsed.ts).toBe(1_700_000_000)
    expect(parsed.iso).toBe('2023-11-14T22:13:20.000Z')
    expect(typeof parsed.ok).toBe('boolean')
    expect(parsed.name).toBeTypeOf('string')
    expect(parsed.email).toContain('@example.com')
    expect(parsed.id2).toBe('42')
    expect(parsed.q).toBe('hi')
    expect(parsed.keep).toBe('{{nope}}')
  })

  it('replaces bare path parameter names', () => {
    expect(renderMockTemplate('/users/{{id}}', {
      params: { id: '7' },
      request: { method: 'GET', path: '/users/7', query: {} },
    })).toBe('/users/7')
  })
})