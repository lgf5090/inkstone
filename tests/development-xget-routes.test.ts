// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { parseXgetRoute, xgetAddress } from '../src/client/features/development/xget/routes'
import { loadXgetCategory, saveXgetCategory } from '../src/client/features/development/xget/lib/prefs'

beforeEach(() => {
  localStorage.clear()
})

describe('the Xget address', () => {
  it('reads category, view, search and platform from the address', () => {
    expect(parseXgetRoute('/development/xget/package', '')).toMatchObject({
      view: 'platforms',
      category: 'package',
      search: '',
      platform: null,
    })
    expect(parseXgetRoute('/development/xget/stats', '?platform=gh')).toMatchObject({
      view: 'stats',
      platform: 'gh',
    })
    expect(parseXgetRoute('/development/xget/settings', '')).toMatchObject({ view: 'settings' })
    expect(parseXgetRoute('/development/xget/help', '')).toMatchObject({ view: 'help' })
    expect(parseXgetRoute('/development/xget/other', '?q=react')).toMatchObject({
      view: 'platforms',
      category: 'code',
      search: 'react',
    })
    expect(parseXgetRoute('/development/xget', '?platform=Bad Key')).toMatchObject({
      platform: null,
    })
  })

  it('builds the address for a view without dropping the query', () => {
    expect(xgetAddress({ view: 'platforms', category: 'ai' }, { search: 'gpt', platform: 'ip-openai' }))
      .toEqual({
        pathname: '/development/xget/ai',
        search: 'q=gpt&platform=ip-openai',
      })
    expect(xgetAddress({ view: 'stats', category: 'code' })).toEqual({
      pathname: '/development/xget/stats',
      search: '',
    })
    expect(xgetAddress({ view: 'help', category: 'code' })).toEqual({
      pathname: '/development/xget/help',
      search: '',
    })
  })
})

describe('the Xget category preference', () => {
  it('stores one valid category per account', () => {
    expect(loadXgetCategory('user-a')).toBeNull()
    saveXgetCategory('user-a', 'ai')
    expect(loadXgetCategory('user-a')).toBe('ai')
    expect(loadXgetCategory('user-b')).toBeNull()

    localStorage.setItem(
      'inkstone.development.xget.prefs.user-a',
      JSON.stringify({ category: 'not-a-category' }),
    )
    expect(loadXgetCategory('user-a')).toBeNull()
  })
})
