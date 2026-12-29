// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { useSession } from '../src/client/store/session'
import { useUi } from '../src/client/store/ui'

vi.mock('../src/client/lib/sync', () => ({ useSyncEngine: () => undefined }))
vi.mock('../src/client/features/music/MusicApp', () => ({
  MusicApp: () => createElement('div', { 'data-music-app': '' }),
}))
vi.mock('../src/client/features/shell/MusicDockHost', () => ({
  MusicDockHost: () => createElement('div', { 'data-music-dock': '', role: 'dialog' }),
}))
vi.mock('../src/client/features/shell/AppShell', () => ({
  AppShell: () => createElement('div', { 'data-notebook': '' }),
}))

import { AppTabHost } from '../src/client/features/shell/AppTabHost'

let view: RenderedElement | null = null

beforeEach(async () => {
  localStorage.clear()
  await initI18n()
  useSession.setState({
    user: { id: 'u', login: 'owner', username: 'owner', name: 'Owner', avatarUrl: '', role: 'owner', createdAt: 0 },
  })
  act(() => { window.history.replaceState(null, '', '/music') })
  useUi.setState({ assistantDockOpen: false })
})

afterEach(() => {
  view?.unmount()
  view = null
  vi.restoreAllMocks()
})

describe('global music assistant dock', () => {
  it('mounts exactly one dock from the app shell when the music tab opens it', async () => {
    view = renderElement(createElement(AppTabHost))
    await act(async () => { await Promise.resolve() })
    expect(view.container.querySelectorAll('[data-music-dock]')).toHaveLength(0)
    await act(async () => { useUi.setState({ assistantDockOpen: true }); await Promise.resolve() })
    await vi.waitFor(() => expect(view!.container.querySelectorAll('[data-music-dock]')).toHaveLength(1))
    expect(view.container.querySelector('[data-music-app]')).not.toBeNull()
  })
})
