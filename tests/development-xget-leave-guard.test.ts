// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import {
  navigateToAddress,
  replaceAddress,
  setLeaveGuard,
} from '../src/client/lib/app-history'

afterEach(() => {
  setLeaveGuard(null)
  window.history.replaceState(null, '', '/')
})

describe('the app-history leave guard', () => {
  it('cancels programmatic navigation until the guarded screen allows it', () => {
    window.history.replaceState(null, '', '/development/xget/settings')
    let allow = false
    const dispose = setLeaveGuard(() => allow)

    navigateToAddress('/development/xget/help', '')
    expect(window.location.pathname).toBe('/development/xget/settings')

    allow = true
    navigateToAddress('/development/xget/help', '')
    expect(window.location.pathname).toBe('/development/xget/help')
    dispose()
  })

  it('does not swallow address replacements requested by the guard itself', () => {
    window.history.replaceState(null, '', '/development/xget/help')
    let bypass = true
    const dispose = setLeaveGuard(() => bypass)
    replaceAddress('/development/xget/settings', 'q=keep')
    expect(window.location.pathname).toBe('/development/xget/settings')
    expect(window.location.search).toBe('?q=keep')
    bypass = false
    replaceAddress('/development/xget/help', '')
    expect(window.location.pathname).toBe('/development/xget/settings')
    dispose()
  })
})