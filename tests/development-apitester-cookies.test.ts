// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { CookieRecord } from '../src/shared/development/api-tester/types'
import { cookieHeaderFor, cookieMatches, mergeResponseCookies } from '../src/client/features/development/api-tester/lib/cookies'

const cookie = (patch: Partial<CookieRecord> = {}): CookieRecord => ({
  id: 'c1',
  name: 'sid',
  value: 'abc',
  domain: 'example.com',
  path: '/',
  ...patch,
})

describe('API Tester cookie jar', () => {
  it('matches domain, path, secure and expiry rules', () => {
    const url = new URL('https://api.example.com/v1/users')
    expect(cookieMatches(cookie({ path: '/' }), url)).toBe(true)
    expect(cookieMatches(cookie({ path: '/v1' }), url)).toBe(true)
    expect(cookieMatches(cookie({ path: '/v2' }), url)).toBe(false)
    expect(cookieMatches(cookie({ domain: 'other.com' }), url)).toBe(false)
    expect(cookieMatches(cookie({ secure: true }), new URL('http://api.example.com/v1'))).toBe(false)
    expect(cookieMatches(cookie({ expiresAt: 1 }), url, 2)).toBe(false)
  })

  it('builds the Cookie header longest path first and skips expired rows', () => {
    const url = new URL('https://api.example.com/v1/users')
    const header = cookieHeaderFor(url, [
      cookie({ id: 'a', name: 'root', path: '/' }),
      cookie({ id: 'b', name: 'api', path: '/v1' }),
      cookie({ id: 'c', name: 'old', expiresAt: 1 }),
    ], 2)
    expect(header).toBe('api=abc; root=abc')
  })

  it('merges Set-Cookie rows by name/domain/path and removes expired ones', () => {
    const existing = [cookie({ id: 'old', name: 'sid', value: 'old' })]
    const merged = mergeResponseCookies(existing, {
      url: 'https://api.example.com/login',
      cookies: [
        { name: 'sid', value: 'new', domain: 'example.com', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' },
        { name: 'gone', value: 'x', domain: 'example.com', path: '/', expiresAt: 1 },
      ],
    }, 100)
    expect(merged).toEqual([
      { id: 'old', name: 'sid', value: 'new', domain: 'example.com', path: '/', expiresAt: undefined, secure: true, httpOnly: true, sameSite: 'Lax', updatedAt: 100 },
    ])
  })

  it('keeps the SameSite attribute the response declared', () => {
    const merged = mergeResponseCookies([], {
      url: 'https://api.example.com/login',
      cookies: [
        { name: 'strict', value: 's', path: '/', sameSite: 'Strict' },
        { name: 'default', value: 'd', path: '/' },
      ],
    }, 100)
    expect(merged.map((entry) => [entry.name, entry.sameSite])).toEqual([['strict', 'Strict'], ['default', undefined]])
  })

  it('refuses SameSite=None without Secure, as a browser would', () => {
    const merged = mergeResponseCookies([], {
      url: 'https://api.example.com/login',
      cookies: [
        { name: 'insecure', value: 'x', path: '/', sameSite: 'None' },
        { name: 'secure', value: 'y', path: '/', sameSite: 'None', secure: true },
      ],
    }, 100)
    expect(merged.map((entry) => entry.name)).toEqual(['secure'])
  })

  it('evicts the least recently written rows instead of the newest', () => {
    const existing = Array.from({ length: 500 }, (_, index) => cookie({
      id: `old-${index}`,
      name: `old-${index}`,
      updatedAt: index,
    }))
    const merged = mergeResponseCookies(existing, {
      url: 'https://api.example.com/login',
      cookies: [{ name: 'fresh', value: 'v', path: '/' }],
    }, 1_000)
    expect(merged).toHaveLength(500)
    expect(merged.some((entry) => entry.name === 'fresh')).toBe(true)
    expect(merged.some((entry) => entry.name === 'old-0')).toBe(false)
    expect(merged.some((entry) => entry.name === 'old-1')).toBe(true)
  })

  it('drops expired rows before it counts the ceiling', () => {
    const existing = Array.from({ length: 500 }, (_, index) => cookie({
      id: `old-${index}`,
      name: `old-${index}`,
      updatedAt: index,
      expiresAt: index < 10 ? 1 : undefined,
    }))
    const merged = mergeResponseCookies(existing, {
      url: 'https://api.example.com/login',
      cookies: [{ name: 'fresh', value: 'v', path: '/' }],
    }, 1_000)
    expect(merged).toHaveLength(491)
    expect(merged.some((entry) => entry.name === 'old-0')).toBe(false)
    expect(merged.some((entry) => entry.name === 'fresh')).toBe(true)
  })

  it('refuses a Domain that is not a suffix of the host that set it', () => {
    const merged = mergeResponseCookies([], {
      url: 'https://api.example.com/login',
      cookies: [
        { name: 'sid', value: 'x', domain: 'evil.com', path: '/' },
        { name: 'wide', value: 'y', domain: 'com', path: '/' },
        { name: 'parent', value: 'z', domain: 'other.example.com', path: '/' },
      ],
    })
    expect(merged).toEqual([])
  })

  it('refuses a Domain that names a public suffix', () => {
    const merged = mergeResponseCookies([], {
      url: 'https://shop.co.uk/login',
      cookies: [
        { name: 'sid', value: 'x', domain: 'co.uk', path: '/' },
        { name: 'wide', value: 'y', domain: 'uk', path: '/' },
      ],
    })
    expect(merged).toEqual([])
  })

  it('keeps a Domain that is a suffix of the host, and a cookie with no Domain at all', () => {
    const merged = mergeResponseCookies([], {
      url: 'https://api.example.com/login',
      cookies: [
        { name: 'sid', value: 'x', domain: '.example.com', path: '/' },
        { name: 'exact', value: 'y', domain: 'api.example.com', path: '/' },
        { name: 'hostonly', value: 'z', path: '/' },
      ],
    })
    expect(merged.map((entry) => entry.domain).sort()).toEqual(['api.example.com', 'api.example.com', 'example.com'])
  })

  it('does not let a refused cookie delete the row it would have replaced', () => {
    const existing = [cookie({ id: 'kept', name: 'sid', value: 'original', domain: 'example.com' })]
    const merged = mergeResponseCookies(existing, {
      url: 'https://api.example.com/login',
      cookies: [{ name: 'sid', value: 'x', domain: 'evil.com', path: '/', expiresAt: 1 }],
    }, 100)
    expect(merged).toEqual([{ ...cookie({ id: 'kept', name: 'sid', value: 'original', domain: 'example.com' }) }])
  })

  it('never sends a refused cookie to an unrelated host', () => {
    const jar = mergeResponseCookies([], {
      url: 'https://evil.example/plant',
      cookies: [{ name: 'sid', value: 'stolen', domain: 'com', path: '/' }],
    })
    expect(cookieHeaderFor(new URL('https://bank.com/'), jar)).toBe('')
  })

  it('drops cookies whose name or value falls outside the RFC 6265 grammar', () => {
    const merged = mergeResponseCookies([], {
      url: 'https://api.example.com/login',
      cookies: [
        { name: 'sid', value: 'bad; value', path: '/' },
        { name: 'bad name', value: 'x', path: '/' },
        { name: 'inj', value: 'x\r\nX-Evil: 1', path: '/' },
        { name: 'good', value: 'abc123', path: '/' },
        { name: 'quoted', value: '"hello"', path: '/' },
      ],
    })
    expect(merged.map((entry) => entry.name).sort()).toEqual(['good', 'quoted'])
  })

  it('never builds a Cookie header from a malformed jar row', () => {
    const jar = [
      cookie({ id: 'a', name: 'good', value: '1', domain: 'api.example.com' }),
      cookie({ id: 'b', name: 'bad', value: 'x\r\nX-Evil: 1', domain: 'api.example.com' }),
      cookie({ id: 'c', name: 'bad name', value: '1', domain: 'api.example.com' }),
    ]
    expect(cookieHeaderFor(new URL('https://api.example.com/'), jar)).toBe('good=1')
  })
})
