// @vitest-environment jsdom
import { act, createElement, Fragment } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmHost } from '../src/client/components/overlay'
import { initI18n, t } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { MUSIC_ACCOUNT_PROVIDERS } from '../src/shared/music/model'
import { musicApi } from '../src/client/features/music/api'
import { MusicSettingsPage } from '../src/client/features/music/pages/MusicSettingsPage'
import { useMusicSettings } from '../src/client/features/music/store/settings'

vi.mock('../src/client/features/music/components/ScrobbleSettings', () => ({ ScrobbleSettings: () => null }))
vi.mock('../src/client/features/music/components/CloudSourceSettings', () => ({ CloudSourceSettings: () => null }))
vi.mock('../src/client/features/music/components/ShortcutSettings', () => ({ ShortcutSettings: () => null }))
vi.mock('../src/client/features/music/components/BlocklistPanel', () => ({ BlocklistPanel: () => null }))
vi.mock('../src/client/features/music/components/CustomResolverPanel', () => ({ CustomResolverPanel: () => null }))
vi.mock('../src/client/features/music/components/PrivacyPanel', () => ({ PrivacyPanel: () => null }))

let rendered: RenderedElement | null = null

function buttonByText(
  scope: { querySelectorAll: (selector: string) => unknown },
  label: string,
): { textContent: string | null; click(): void } | undefined {
  const buttons = scope.querySelectorAll('button') as Iterable<{ textContent: string | null; click(): void }>
  return Array.from(buttons).find((button) => (button.textContent ?? '').trim() === label)
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => window.setTimeout(resolve, 0))
    await Promise.resolve()
  })
}

function openUnbindDialog(): HTMLElement {
  const unbindLabel = t('music.settings.account.unbind_all')
  const trigger = buttonByText(rendered!.container, unbindLabel)!
  expect(trigger).toBeDefined()
  act(() => trigger.click())
  const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')
  expect(dialog).not.toBeNull()
  return dialog!
}

beforeEach(async () => {
  installTestGlobals()
  localStorage.clear()
  await initI18n()
  useMusicSettings.setState({
    serverLoaded: true,
    serverStatus: 'idle',
    serverError: null,
    loadServer: vi.fn(async () => {}),
  })
  vi.spyOn(musicApi, 'account').mockResolvedValue({ account: null } as Awaited<ReturnType<typeof musicApi.account>>)
  vi.spyOn(musicApi, 'subsonicTokens').mockResolvedValue({
    username: 'owner',
    endpoint: '/api/subsonic/rest',
    items: [],
  })
})

afterEach(() => {
  act(() => rendered?.unmount())
  rendered = null
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('music settings unbind all accounts', () => {
  it('asks for confirmation first and sends no logout request when cancelled', async () => {
    const logout = vi.spyOn(musicApi, 'logoutProvider').mockResolvedValue({ ok: true })
    rendered = renderElement(createElement(Fragment, null, createElement(MusicSettingsPage), createElement(ConfirmHost)))

    openUnbindDialog()
    expect(logout).not.toHaveBeenCalled()

    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!
    act(() => buttonByText(dialog, t('common.cancel'))!.click())
    await flush()
    expect(logout).not.toHaveBeenCalled()
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()

    const confirmDialog = openUnbindDialog()
    act(() => buttonByText(confirmDialog, t('music.settings.account.unbind_all'))!.click())
    await flush()
    expect(logout).toHaveBeenCalledTimes(MUSIC_ACCOUNT_PROVIDERS.length)
    expect(logout).toHaveBeenCalledWith('netease')
    expect(logout).toHaveBeenCalledWith('bilibili')
  })

  it('reports partial failures with platform names and retries only failed platforms', async () => {
    const failing = new Set<string>(['qq', 'kugou'])
    const logout = vi.spyOn(musicApi, 'logoutProvider').mockImplementation(async (provider: string) => {
      if (failing.has(provider)) throw new Error('network down')
      return { ok: true }
    })
    rendered = renderElement(createElement(Fragment, null, createElement(MusicSettingsPage), createElement(ConfirmHost)))

    const dialog = openUnbindDialog()
    act(() => buttonByText(dialog, t('music.settings.account.unbind_all'))!.click())
    await flush()

    expect(logout).toHaveBeenCalledTimes(4)
    const accountText = rendered.container.textContent ?? ''
    expect(accountText).not.toContain(t('music.settings.account.unbound_all'))
    expect(accountText).toContain(t('music.settings.provider.qq'))
    expect(accountText).toContain(t('music.settings.provider.kugou'))
    expect(accountText).not.toContain(t('music.settings.provider.bilibili') + '、')
    expect(document.body.querySelector('[role="alert"]')).not.toBeNull()

    failing.clear()
    logout.mockClear()
    const retryButton = buttonByText(rendered.container, t('music.settings.account.retry_failed_unbind'))
    expect(retryButton).toBeDefined()
    act(() => retryButton!.click())
    await flush()

    expect(logout.mock.calls.map((call) => call[0]).sort()).toEqual(['kugou', 'qq'])
    expect(rendered.container.textContent).toContain(t('music.settings.account.unbound_all'))
  })

  it('announces success only when every provider logout succeeds', async () => {
    const logout = vi.spyOn(musicApi, 'logoutProvider').mockResolvedValue({ ok: true })
    rendered = renderElement(createElement(Fragment, null, createElement(MusicSettingsPage), createElement(ConfirmHost)))

    const dialog = openUnbindDialog()
    act(() => buttonByText(dialog, t('music.settings.account.unbind_all'))!.click())
    await flush()

    expect(logout).toHaveBeenCalledTimes(MUSIC_ACCOUNT_PROVIDERS.length)
    expect(rendered.container.textContent).toContain(t('music.settings.account.unbound_all'))
  })
})
