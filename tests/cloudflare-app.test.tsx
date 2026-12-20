// @vitest-environment jsdom
import { createElement } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { getLocale, initI18n } from '../src/client/lib/i18n'
import { flushLazyModules, installTestGlobals, renderElement } from '../src/client/lib/test-render'
import { CloudflareApp } from '../src/client/features/cloudflare/CloudflareApp'
import { cfT, ensureCloudflareMessages } from '../src/client/features/cloudflare/i18n'

beforeAll(async () => {
  installTestGlobals()
  await initI18n()
  await ensureCloudflareMessages(getLocale())
})

afterEach(() => vi.unstubAllGlobals())

describe('the Cloudflare container', () => {
  it('draws its fifteen-screen rail once its copy arrives', async () => {
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const url = new URL(raw, 'http://localhost')
      if (url.pathname.endsWith('/quota')) return Response.json({ accounts: [] })
      if (url.pathname.endsWith('/accounts')) return Response.json({ accounts: [], total: 0, counts: { all: 0, active: 0, unverified: 0 }, quota: [] })
      if (url.pathname.endsWith('/ai/usage')) return Response.json([])
      if (url.pathname.endsWith('/tasks')) return Response.json({ tasks: [] })
      if (url.pathname.endsWith('/sources')) return Response.json({ sources: [] })
      if (url.pathname.endsWith('/settings')) return Response.json({ platform: 'cloudflare-workers', demo_account_ids: '', r2: true, vault: true, version: '0.0.0' })
      if (url.pathname.endsWith('/audit-log/actions')) return Response.json({ actions: [] })
      if (url.pathname.endsWith('/audit-log')) return Response.json({ logs: [], total: 0, actions: [] })
      return new Response('not found', { status: 404 })
    })
    const view = renderElement(createElement(CloudflareApp))
    // Tick inside act so the container's own data effects settle without React's act warning.
    const railReady = () => document.querySelectorAll('nav a[href^="/cloudflare"]').length === 15
    await flushLazyModules(railReady, 2000)
    expect(railReady()).toBe(true)
    expect(document.querySelectorAll('nav a[href^="/cloudflare"]').length).toBe(15)
    // The dashboard opens on top of the rail: its sort control is named, and empty panels are compact.
    await flushLazyModules(
      () => document.querySelector(`button[aria-label="${cfT('cloudflare.dashboard.sort_by')}"]`) !== null
        && document.querySelector('.cf-state-block-compact') !== null,
      2000,
    )
    expect(document.querySelector(`button[aria-label="${cfT('cloudflare.dashboard.sort_by')}"]`)).not.toBeNull()
    expect(document.querySelectorAll('.cf-state-block-compact').length).toBeGreaterThan(0)
    const links = [...document.querySelectorAll('nav a[href^="/cloudflare"]')]
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/cloudflare',
      '/cloudflare/accounts',
      '/cloudflare/dns',
      '/cloudflare/network',
      '/cloudflare/platform',
      '/cloudflare/alerting',
      '/cloudflare/toolbox',
      '/cloudflare/zero-trust',
      '/cloudflare/workers',
      '/cloudflare/storage',
      '/cloudflare/tunnels',
      '/cloudflare/ai',
      '/cloudflare/browser-render',
      '/cloudflare/store',
      '/cloudflare/settings',
    ])
    expect(links[0]?.getAttribute('aria-current')).toBe('page')
    view.unmount()
  })
})
