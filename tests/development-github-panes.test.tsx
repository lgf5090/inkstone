// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../src/client/lib/i18n'
import { renderElement, stubBreakpoint, type RenderedElement } from '../src/client/lib/test-render'
import { GithubPanes } from '../src/client/features/development/github/GithubPanes'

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
})
