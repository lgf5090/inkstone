// @vitest-environment jsdom
import axe from 'axe-core'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n, t } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { ApiPage } from '../src/client/features/development/certhub/CerthubApiPage'
import { SettingsPage } from '../src/client/features/development/certhub/CerthubSettingsPage'

function dataResponse(data: unknown): Response {
  return new Response(JSON.stringify({ ok: true, data }), { status: 200, headers: { 'Content-Type': 'application/json' } })
}

describe('CertHub page accessibility', () => {
  let rendered: RenderedElement | null = null

  beforeEach(async () => {
    await initI18n()
  })

  afterEach(() => {
    rendered?.unmount()
    rendered = null
    vi.unstubAllGlobals()
  })

  it('has no axe violations on the API page', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/tokens')) return dataResponse({ items: [] })
      if (url.includes('/api-logs')) return dataResponse({ items: [] })
      return dataResponse({})
    })
    vi.stubGlobal('fetch', fetchMock)
    rendered = renderElement(<ApiPage />)
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)) })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(rendered.container.textContent).toContain(t('development.certhub.api.tryit_subtitle'))
    const result = await axe.run(rendered.container, { rules: { 'color-contrast': { enabled: false } } })
    expect(result.violations.map((entry) => `${entry.id}: ${entry.help}`)).toEqual([])
  })

  it('has no axe violations on the settings page', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/settings')) {
        return dataResponse({
          settings: {
            defaultCa: 'lets-encrypt',
            defaultKeyAlgorithm: 'eccp256',
            defaultChallengeMode: 'dns-01',
            defaultAutoRenew: true,
            renewDaysBefore: 30,
            deployWebhookUrl: '',
            deployWebhookConfigured: false,
            requireReauthForKeys: false,
            notifyOnIssued: true,
            notifyOnFailed: true,
            notifyOnExpiring: true,
            notifyOnExpired: true,
          },
        })
      }
      if (url.endsWith('/tokens')) return dataResponse({ items: [] })
      return dataResponse({})
    })
    vi.stubGlobal('fetch', fetchMock)
    rendered = renderElement(<SettingsPage compact={false} />)
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)) })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(rendered.container.textContent).toContain(t('development.certhub.settings.deploy_section'))
    const result = await axe.run(rendered.container, { rules: { 'color-contrast': { enabled: false } } })
    expect(result.violations.map((entry) => `${entry.id}: ${entry.help} ${entry.nodes.map((node) => node.html).join(' | ')}`)).toEqual([])
  })
})