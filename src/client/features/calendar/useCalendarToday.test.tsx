// @vitest-environment jsdom
import { act, createElement, type ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderElement, type RenderedElement } from '../../lib/test-render'
import { useCalendarToday } from './useCalendarToday'

let view: RenderedElement

function Probe({ timeZone }: { timeZone: string }): ReactElement {
  const today = useCalendarToday(timeZone)
  return createElement('output', null, today.toString())
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-11-15T15:59:50Z'))
})

afterEach(() => {
  view?.unmount()
  vi.useRealTimers()
})

describe('useCalendarToday', () => {
  it('advances the day at local midnight in the calendar time zone', async () => {
    await act(async () => { view = renderElement(createElement(Probe, { timeZone: 'Asia/Shanghai' })) })
    expect(view.container.querySelector('output')?.textContent).toBe('2026-11-15')
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000) })
    expect(view.container.querySelector('output')?.textContent).toBe('2026-11-16')
  })

  it('catches up when the page becomes visible again after sleeping', async () => {
    await act(async () => { view = renderElement(createElement(Probe, { timeZone: 'Asia/Shanghai' })) })
    vi.setSystemTime(new Date('2026-11-16T16:05:00Z'))
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(view.container.querySelector('output')?.textContent).toBe('2026-11-17')
  })
})