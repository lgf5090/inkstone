import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { musicApi } from '../src/client/features/music/api'
import { musicText } from '../src/client/features/music/components/labels'
import { SubsonicTokensPanel } from '../src/client/features/music/components/SubsonicTokensPanel'

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
    await Promise.resolve()
  })
}

function buttonByText(scope: HTMLElement, text: string): HTMLButtonElement | undefined {
  return [...scope.querySelectorAll<HTMLButtonElement>('button')]
    .find((button) => (button.textContent ?? '').trim() === text)
}

let rendered: RenderedElement | null = null

beforeEach(async () => {
  installTestGlobals()
  localStorage.clear()
  await initI18n()
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('OpenSubsonic token settings panel (F-18)', () => {
  it('shows endpoint and username, creates a one-time token and revokes it', async () => {
    const list = vi.spyOn(musicApi, 'subsonicTokens')
      .mockResolvedValueOnce({
        username: 'owner',
        endpoint: '/api/subsonic/rest',
        items: [{ id: 'token-1', name: 'Old phone', createdAt: 1_700_000_000_000, lastUsedAt: 0 }],
      })
      .mockResolvedValue({
        username: 'owner',
        endpoint: '/api/subsonic/rest',
        items: [],
      })
    const create = vi.spyOn(musicApi, 'createSubsonicToken').mockResolvedValue({
      item: {
        id: 'token-2',
        name: 'New phone',
        token: 'inksub_0123456789abcdefghjkmnoprs_secretvalue123456789',
        createdAt: 1_700_000_100_000,
        lastUsedAt: 0,
      },
    })
    const revoke = vi.spyOn(musicApi, 'revokeSubsonicToken').mockResolvedValue({ removed: true })

    rendered = renderElement(createElement(SubsonicTokensPanel))
    await flush()

    expect(rendered.container.querySelector<HTMLInputElement>(
      `input[aria-label="${musicText('music.subsonic.endpoint')}"]`,
    )?.value).toBe(`${window.location.origin}/api/subsonic/rest`)
    expect(rendered.container.querySelector<HTMLInputElement>(
      `input[aria-label="${musicText('music.subsonic.username')}"]`,
    )?.value).toBe('owner')
    expect(rendered.container.textContent).toContain('Old phone')

    act(() => buttonByText(rendered!.container, musicText('music.subsonic.revoke'))!.click())
    await flush()
    expect(revoke).toHaveBeenCalledWith('token-1')
    expect(list).toHaveBeenCalledTimes(2)

    const nameInput = rendered.container.querySelector<HTMLInputElement>(
      `input[placeholder="${musicText('music.subsonic.token_name_placeholder')}"]`,
    )!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    await act(async () => {
      setter?.call(nameInput, 'New phone')
      nameInput.dispatchEvent(new Event('input', { bubbles: true }))
      nameInput.dispatchEvent(new Event('change', { bubbles: true }))
      await flush()
    })
    act(() => buttonByText(rendered!.container, musicText('music.subsonic.create'))!.click())
    await flush()

    expect(create).toHaveBeenCalledWith('New phone')
    expect(rendered.container.querySelector<HTMLInputElement>(
      `input[aria-label="${musicText('music.subsonic.created')}"]`,
    )?.value).toBe('inksub_0123456789abcdefghjkmnoprs_secretvalue123456789')
  })
})
