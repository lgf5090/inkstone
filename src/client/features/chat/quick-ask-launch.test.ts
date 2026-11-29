// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { openQuickAskFromLocation, useQuickAsk } from './quick-ask-store'

const original = useQuickAsk.getState()

afterEach(() => {
  useQuickAsk.setState(original, true)
  window.history.replaceState({}, '', '/')
})

describe('Quick Ask desktop launch', () => {
  it('opens once and consumes only the launch query', () => {
    window.history.replaceState({}, '', '/?quickAsk=1&view=chat')
    expect(openQuickAskFromLocation()).toBe(true)
    expect(useQuickAsk.getState().open).toBe(true)
    expect(useQuickAsk.getState().context).toEqual({ noteId: null, noteTitle: '', selection: '', whole: '', from: 0, to: 0 })
    expect(window.location.search).toBe('?view=chat')
    expect(openQuickAskFromLocation()).toBe(false)
  })

  it('does nothing on an ordinary launch', () => {
    window.history.replaceState({}, '', '/chat')
    expect(openQuickAskFromLocation()).toBe(false)
    expect(useQuickAsk.getState().open).toBe(false)
  })
})
