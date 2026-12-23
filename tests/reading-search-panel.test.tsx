// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SearchPanel, type PanelHit } from '../src/client/features/reading/reader/SearchPanel'
import { installTestGlobals } from '../src/client/lib/test-render'

vi.mock('../src/client/lib/i18n', () => ({
  t: (key: string, values?: Record<string, unknown>) => `${key}${values ? `:${JSON.stringify(values)}` : ''}`,
}))

let root: Root | null = null
let host: HTMLElement

beforeEach(() => {
  installTestGlobals()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  if (root) act(() => root!.unmount())
  root = null
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('SearchPanel states', () => {
  it('shows a loading indicator while a query runs and an error when it rejects', async () => {
    vi.useFakeTimers()
    let rejectSearch: (error: Error) => void = () => {}
    const search = vi.fn(() => new Promise<PanelHit[]>((_, reject) => { rejectSearch = reject }))
    act(() => {
      root!.render(
        <SearchPanel search={search} start={null} onJump={vi.fn()} unitLabel={(unit) => `p${unit}`} fixedMode={false} />,
      )
    })
    const field = host.querySelector('input')!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    act(() => {
      setter?.call(field, '道')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(host.textContent).toContain('reading.search_loading')

    await act(async () => { await vi.advanceTimersByTimeAsync(600) })
    expect(search).toHaveBeenCalledWith('道')
    expect(host.textContent).toContain('reading.search_loading')

    await act(async () => {
      rejectSearch(new Error('boom'))
      await Promise.resolve()
    })
    expect(host.textContent).toContain('reading.search_failed')
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
  })

  it('renders results after the search resolves', async () => {
    vi.useFakeTimers()
    const onJump = vi.fn()
    const search = vi.fn(async () => [{ unit: 1, offset: 4, before: 'a', match: '道', after: 'b' }])
    act(() => {
      root!.render(
        <SearchPanel search={search} start={null} onJump={onJump} unitLabel={(unit) => `p${unit}`} fixedMode={false} />,
      )
    })
    const field = host.querySelector('input')!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    act(() => {
      setter?.call(field, '道')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600)
      await Promise.resolve()
    })
    expect(host.querySelectorAll('li')).toHaveLength(1)
    expect(onJump).toHaveBeenCalledWith({ kind: 'epub', chapter: 1, offset: 4 })
  })
})