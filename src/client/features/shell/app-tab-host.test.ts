import { act, createElement, useEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The notebook and the sync engine are both stubbed: what this file is about is which container the
// host puts down for which address, and mounting the real shell would spend the run on CodeMirror.
// The engine is counted by mount rather than by call, because a hook body runs once a render and the
// engine it owns is created once a mount.
const stubs = vi.hoisted(() => ({ mounts: 0, unmounts: 0 }))
vi.mock('../../lib/sync', () => ({
  useSyncEngine: () => {
    useEffect(() => {
      stubs.mounts += 1
      return () => { stubs.unmounts += 1 }
    }, [])
  },
}))
vi.mock('./AppShell', () => ({
  AppShell: () => createElement('div', { 'data-notebook': '' }),
}))
vi.mock('../calendar/CalendarApp', () => ({
  CalendarApp: () => createElement('section', { 'data-calendar-app': '' }),
}))
vi.mock('../project/ProjectApp', () => ({
  ProjectApp: () => createElement('section', { 'data-project-app': '' }),
}))

import { initI18n } from '../../lib/i18n'
import { useSession } from '../../store/session'
import { navigateToPath } from '../../lib/app-history'
import { renderElement, type RenderedElement } from '../../lib/test-render'
import { APP_TABS } from './app-tabs'
import { AppRail } from './AppRail'
import { AppTabHost } from './AppTabHost'

let view: RenderedElement

function clickTab(path: string): void {
  const link = view.container.querySelector<HTMLAnchorElement>(`nav a[href="${path}"]`)
  if (!link) throw new Error(`the rail offers no link to ${path}`)
  act(() => { link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })) })
}

function notebook(): HTMLElement | null {
  return visibleNotebook()
}

/**
 * Suspense keeps the tree it replaced mounted but hidden while a lazy container arrives, so a plain
 * query would report the notebook on a screen that is not showing it.
 */
function visibleNotebook(): HTMLElement | null {
  return [...view.container.querySelectorAll<HTMLElement>('[data-notebook]')]
    .find((element) => element.style.display !== 'none') ?? null
}

function placeholderHeading(): string | null {
  return view.container.querySelector('section header span')?.textContent ?? null
}

beforeEach(async () => {
  localStorage.clear()
  stubs.mounts = 0
  stubs.unmounts = 0
  await initI18n()
  useSession.setState({
    user: { id: 'u', login: 'owner', username: 'owner', name: 'Owner', avatarUrl: '', role: 'owner', createdAt: 0 },
  })
  act(() => { window.history.replaceState(null, '', '/') })
})

afterEach(() => {
  view?.unmount()
})

describe('the tab host', () => {
  it('puts the notebook in the first container, at the bare origin', () => {
    view = renderElement(createElement(AppTabHost))
    expect(notebook()).not.toBeNull()
    expect(view.container.querySelector('nav')).not.toBeNull()
  })

  it('swaps the container without reloading, and keeps the rail up', async () => {
    view = renderElement(createElement(AppTabHost))
    await act(async () => { clickTab('/calendar'); await Promise.resolve() })
    expect(window.location.pathname).toBe('/calendar')
    expect(notebook()).toBeNull()
    expect(view.container.querySelector('[data-calendar-app]')).not.toBeNull()
    expect(placeholderHeading()).toBeNull()
    expect(view.container.querySelectorAll('nav a[href]').length).toBe(APP_TABS.length)
  })

  it('mounts the project app for its own address, not a placeholder', async () => {
    view = renderElement(createElement(AppTabHost))
    await act(async () => { clickTab('/project'); await Promise.resolve() })
    expect(window.location.pathname).toBe('/project')
    expect(view.container.querySelector('[data-project-app]')).not.toBeNull()
    expect(placeholderHeading()).toBeNull()
    expect(view.container.querySelector('nav a[href="/project"][aria-current="page"]')).not.toBeNull()
  })

  it('keeps the sync engine of the account mounted across a tab switch', () => {
    view = renderElement(createElement(AppTabHost))
    expect(stubs.mounts).toBe(1)
    clickTab('/todo')
    clickTab('/notes')
    clickTab('/music')
    expect(notebook()).toBeNull()
    // The engine answers for the account, not the screen: one mount for the whole session is the
    // point of hanging it off the host rather than leaving it inside the notebook.
    expect(stubs.unmounts).toBe(0)
  })

  it('names the container the address asked for, on both sides of the switch', () => {
    view = renderElement(createElement(AppTabHost))
    // Both apps have arrived by now, so the tell is the other way round: an address with a
    // container never gets the placeholder, and one without it still does.
    act(() => { navigateToPath('/rss') })
    expect(placeholderHeading()).toBeNull()
    expect(view.container.querySelector('nav a[href="/rss"][aria-current="page"]')).not.toBeNull()
    act(() => { navigateToPath('/music') })
    expect(placeholderHeading()).toBeNull()
    expect(view.container.querySelector('nav a[href="/music"][aria-current="page"]')).not.toBeNull()
  })

  it('hands a container its own sub-address instead of falling back to the notebook', () => {
    view = renderElement(createElement(AppTabHost))
    act(() => { navigateToPath('/reading/book-42') })
    // A deep link into an app must stay on that app's tab; the placeholder is the tell, because the
    // notebook answering this address would look like the route had been forgotten.
    expect(placeholderHeading()).toBeNull()
    expect(notebook()).toBeNull()
    expect(view.container.querySelector('[data-notebook]')).not.toBeNull()
    expect(view.container.querySelector('nav a[href="/reading"][aria-current="page"]')).not.toBeNull()
  })

  it('hides the rail on a phone-width viewport but keeps the active container', () => {
    const originalWidth = window.innerWidth
    Object.defineProperty(window, 'innerWidth', { value: 375, configurable: true })
    try {
      view = renderElement(createElement(AppTabHost))
      expect(view.container.querySelector('nav')).toBeNull()
      expect(notebook()).not.toBeNull()
    } finally {
      Object.defineProperty(window, 'innerWidth', { value: originalWidth, configurable: true })
    }
  })

  it('renders the rail it is described by', () => {
    view = renderElement(createElement(AppRail))
    expect(view.container.querySelectorAll('nav a[href]').length).toBe(APP_TABS.length)
  })
})
