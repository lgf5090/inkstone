// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../src/client/lib/i18n'
import { renderElement, stubBreakpoint, type RenderedElement } from '../src/client/lib/test-render'
import { GithubPanes } from '../src/client/features/development/github/GithubPanes'
import { loadLayoutPrefs, saveLayoutPrefs } from '../src/client/features/development/github/prefs'

function panes(active: boolean, detailKey: string | null, detailDisabled = false) {
  return (
    <GithubPanes
      title="GitHub"
      active={active}
      detailKey={detailKey}
      detailDisabled={detailDisabled}
      sidebar={({ closeSidebar }) => <button type="button" data-testid="sidebar-action" onClick={closeSidebar}>select</button>}
      list={({ toggleSidebar, toggleDetail, detailDisabled: disabled }) => (
        <div>
          <button type="button" data-testid="open-sidebar" onClick={toggleSidebar}>sidebar</button>
          <button type="button" data-testid="toggle-detail" onClick={toggleDetail} disabled={disabled}>detail</button>
        </div>
      )}
      detail={<div data-testid="detail-content">detail</div>}
    />
  )
}

function click(rendered: RenderedElement, testId: string): void {
  const button = rendered.container.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)
  expect(button).toBeTruthy()
  act(() => button!.click())
}

function drawerCount(): number {
  return document.body.querySelectorAll('[data-surface="drawer"]').length
}

describe('GitHub pane drawer lifecycle', () => {
  let rendered: RenderedElement | null = null
  const originalWidth = window.innerWidth

  beforeEach(async () => {
    await initI18n()
    localStorage.clear()
    stubBreakpoint(false)
    window.innerWidth = 800
  })

  afterEach(() => {
    rendered?.unmount()
    rendered = null
    window.innerWidth = originalWidth
    vi.unstubAllGlobals()
  })

  it('closes the sidebar after a selection', () => {
    rendered = renderElement(panes(true, null))
    click(rendered, 'open-sidebar')
    expect(drawerCount()).toBe(1)
    const action = document.body.querySelector<HTMLButtonElement>('[data-testid="sidebar-action"]')
    expect(action).toBeTruthy()
    act(() => action!.click())
    expect(drawerCount()).toBe(0)
  })

  it('closes drawers when the tab becomes inactive or its detail disappears', () => {
    rendered = renderElement(panes(true, 'repo-1'))
    expect(drawerCount()).toBe(1)
    click(rendered, 'open-sidebar')
    expect(drawerCount()).toBe(2)
    rendered.rerender(panes(false, 'repo-1'))
    expect(drawerCount()).toBe(0)
    rendered.rerender(panes(true, 'repo-1'))
    expect(drawerCount()).toBe(0)
    rendered.rerender(panes(true, 'repo-2'))
    expect(drawerCount()).toBe(1)
    rendered.rerender(panes(true, null))
    expect(drawerCount()).toBe(0)
  })

  it('allows an empty detail pane to be collapsed', () => {
    stubBreakpoint(true)
    window.innerWidth = 1400
    rendered = renderElement(panes(true, null, true))
    expect(rendered.container.querySelector('[data-testid="detail-content"]')).not.toBeNull()
    const toggle = rendered.container.querySelector<HTMLButtonElement>('[data-testid="toggle-detail"]')
    expect(toggle?.disabled).toBe(false)
    click(rendered, 'toggle-detail')
    expect(rendered.container.querySelector('[data-testid="detail-content"]')).toBeNull()
  })

  it('uses the available container width instead of the viewport width', () => {
    let resize: ((entries: { contentRect: { width: number } }[]) => void) | undefined
    class Observer {
      constructor(callback: (entries: { contentRect: { width: number } }[]) => void) { resize = callback }
      observe() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', Observer)
    window.innerWidth = 1400
    rendered = renderElement(panes(true, null))
    expect(rendered.container.querySelector('[data-testid="github-panes-wide"]')).not.toBeNull()
    act(() => resize?.([{ contentRect: { width: 900 } }]))
    expect(rendered.container.querySelector('[data-testid="github-panes-compact"]')).not.toBeNull()
  })

  it('persists separator resets and keeps the detail ratio within bounds', async () => {
    stubBreakpoint(true)
    window.innerWidth = 1400
    saveLayoutPrefs({ sidebarWidth: 280, detailRatio: 0.6 })
    rendered = renderElement(panes(true, null))
    const separators = rendered.container.querySelectorAll<HTMLElement>('[role="separator"]')
    expect(separators).toHaveLength(2)
    act(() => {
      separators[0]!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
      separators[1]!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 250)) })
    expect(loadLayoutPrefs()).toEqual({ sidebarWidth: 240, detailRatio: 0.5 })
    act(() => separators[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true })))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 250)) })
    expect(loadLayoutPrefs().detailRatio).toBe(0.7)
    expect(separators[1]!.getAttribute('aria-valuemax')).toBe('70')
  })
})
