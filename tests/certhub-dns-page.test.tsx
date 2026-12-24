// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n, t } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { DnsPage } from '../src/client/features/development/certhub/CerthubDnsPage'

let rendered: RenderedElement | null = null

beforeEach(async () => {
  installTestGlobals()
  localStorage.clear()
  await initI18n()
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('DnsPage loading states', () => {
  it('shows an error state with retry instead of an empty list when loading fails', async () => {
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new TypeError('network down'))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, data: { items: [] } }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    await act(async () => {
      rendered = renderElement(createElement(DnsPage, { compact: false }))
      await Promise.resolve()
    })
    const retry = Array.from(rendered!.container.querySelectorAll('button')).find((button) => button.textContent?.includes(t('common.retry')))
    expect(retry).toBeTruthy()
    await act(async () => {
      retry!.click()
      await Promise.resolve()
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(rendered!.container.textContent).toContain(t('development.certhub.dns.empty'))
  })
})