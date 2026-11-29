// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n, t } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { SettingsPage } from '../src/client/features/imgbed/settings/SettingsPage'
import { OthersSettingsForm } from '../src/client/features/imgbed/settings/forms'
import { LibraryPage } from '../src/client/features/imgbed/library/LibraryPage'
import { AlbumsPage } from '../src/client/features/imgbed/albums/AlbumsPage'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

const stats = {
  totalFiles: 7,
  totalBytes: 1024,
  totalViews: 3,
  totalBandwidthBytes: 2048,
  popularFiles: [],
  topBandwidthFiles: [],
  categoryStats: { images: 7 },
  accessStats: { normal: 7, blocked: 0 },
  labelStats: {},
  oldestAt: null,
  newestAt: null,
  lastUpdatedAt: null,
  uploadTrend: {
    labels: ['2026-11-29'], total: [7], range: null,
    groupBy: { category: { series: [], limited: false }, directory: { series: [], limited: false } },
  },
}

const emptyList = {
  files: [], directories: [], totalCount: 0, directFileCount: 0, directFolderCount: 0, returnedCount: 0,
}

const sidebar = {
  counts: { all: 7, favorite: 1, pinned: 0, images: 7, videos: 0, audios: 0, other: 0 },
  channels: [], tags: [], activity: [],
}

let rendered: RenderedElement | null = null

beforeAll(async () => { await initI18n() }, 30_000)
beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 501 })
  localStorage.clear()
})
afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.unstubAllGlobals()
})

async function settle(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 40 && !predicate(); attempt += 1) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  }
  expect(predicate()).toBe(true)
}

async function click(element: HTMLElement): Promise<void> {
  await act(async () => { element.click() })
}

describe('imgbed product UI remediation', () => {
  it('clears a stats error after retry and keeps old data visible while refreshing', async () => {
    let statsCalls = 0
    let releaseRefresh: ((response: Response) => void) | undefined
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/imgbed/manage/stats')) {
        statsCalls += 1
        if (statsCalls === 1) return new Response('{}', { status: 500 })
        if (statsCalls === 3) return await new Promise<Response>((resolve) => { releaseRefresh = resolve })
        return jsonResponse(stats)
      }
      return jsonResponse({})
    }))
    rendered = renderElement(createElement(SettingsPage))
    await settle(() => rendered!.container.textContent?.includes(t('imgbed.common.retry')) ?? false)
    await click([...rendered.container.querySelectorAll('button')].find((button) => button.textContent === t('imgbed.common.retry'))!)
    await settle(() => rendered!.container.textContent?.includes('7') ?? false)
    expect(rendered.container.textContent).not.toContain(t('imgbed.common.retry'))
    expect(rendered.container.querySelector('details summary')?.textContent).toBe(t('imgbed.settings.trend_data'))
    expect(rendered.container.querySelector('details table')?.textContent).toContain('2026-11-29')

    const refresh = rendered.container.querySelector<HTMLButtonElement>('button[aria-label="Refresh"]')!
    await click(refresh)
    expect(rendered.container.textContent).toContain('7')
    expect(rendered.container.querySelector('[role="status"]')?.textContent).toContain(t('imgbed.common.loading'))
    await act(async () => { releaseRefresh!(jsonResponse(stats)) })
  })

  it('retries a failed channels request in place', async () => {
    let channelCalls = 0
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/imgbed/manage/stats')) return jsonResponse(stats)
      if (url.includes('/api/imgbed/channels')) {
        channelCalls += 1
        return channelCalls === 1 ? new Response('{}', { status: 500 }) : jsonResponse({ channels: [] })
      }
      if (url.includes('/api/imgbed/manage/quota')) return jsonResponse({ usage: [] })
      if (url.endsWith('/api/imgbed/settings/upload')) return await new Promise<Response>(() => {})
      return jsonResponse({})
    }))
    rendered = renderElement(createElement(SettingsPage))
    await settle(() => rendered!.container.textContent?.includes('7') ?? false)
    const upload = [...rendered.container.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
      .find((button) => button.textContent === t('imgbed.settings.upload'))!
    await click(upload)
    await settle(() => rendered!.container.textContent?.includes(t('imgbed.common.retry')) ?? false)
    await click([...rendered.container.querySelectorAll('button')].find((button) => button.textContent === t('imgbed.common.retry'))!)
    await settle(() => rendered!.container.textContent?.includes(t('imgbed.settings.no_data')) ?? false)
    expect(channelCalls).toBe(2)
  })

  it('groups Other settings into labelled sections with setting rows', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ value: {
      publicBrowse: { enabled: false, allowedDir: '' },
      randomImageAPI: { enabled: false, allowedDir: '' },
      trash: { retentionDays: 30 },
      webDAV: { enabled: false, username: '', uploadChannel: '', channelName: '', hasPassword: false },
    } })))
    rendered = renderElement(createElement(OthersSettingsForm))
    await settle(() => Boolean(rendered!.container.querySelector('[data-setting-title]')))
    expect([...rendered!.container.querySelectorAll('section')].map((section) => section.getAttribute('aria-label'))).toEqual([
      t('imgbed.settings.public_browse'),
      t('imgbed.settings.random_api'),
      t('imgbed.settings.trash_retention'),
      t('imgbed.settings.webdav'),
    ])
    expect(rendered!.container.querySelectorAll('[data-setting-title]').length).toBeGreaterThanOrEqual(9)
  })

  it('shows a sidebar failure instead of zero counts and retries it', async () => {
    let sidebarCalls = 0
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/imgbed/manage/sidebar')) {
        sidebarCalls += 1
        return sidebarCalls === 1 ? new Response('{}', { status: 500 }) : jsonResponse(sidebar)
      }
      if (url.includes('/api/imgbed/manage/list')) return jsonResponse(emptyList)
      return jsonResponse({})
    }))
    rendered = renderElement(createElement(LibraryPage))
    await settle(() => rendered!.container.textContent?.includes(t('imgbed.common.retry')) ?? false)
    expect(rendered!.container.textContent).not.toContain(t('imgbed.library.activity_total', { days: 120, count: 0 }))
    await click([...rendered!.container.querySelectorAll('button')].find((button) => button.textContent === t('imgbed.common.retry'))!)
    await settle(() => rendered!.container.textContent?.includes(t('imgbed.library.activity_total', { days: 120, count: 0 })) ?? false)
    expect(sidebarCalls).toBe(2)
  })

  it('uses the shared Drawer for mobile filters and restores trigger focus after Escape', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/imgbed/manage/sidebar')) return jsonResponse(sidebar)
      if (url.includes('/api/imgbed/manage/list')) return jsonResponse(emptyList)
      return jsonResponse({})
    }))
    rendered = renderElement(createElement(LibraryPage))
    await settle(() => Boolean(rendered!.container.querySelector('button[aria-label="Filters"]')))
    const trigger = rendered!.container.querySelector<HTMLButtonElement>('button[aria-label="Filters"]')!
    await click(trigger)
    const drawer = document.querySelector<HTMLElement>('[data-surface="drawer"]')!
    expect(drawer).not.toBeNull()
    expect(drawer.contains(document.activeElement)).toBe(true)
    const focusable = [...drawer.querySelectorAll<HTMLElement>('button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])')]
    const first = focusable[0]!
    const last = focusable[focusable.length - 1]!
    act(() => { last.focus() })
    await act(async () => { last.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })) })
    expect(document.activeElement).toBe(first)
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
    await settle(() => document.activeElement === trigger)
  })

  it('focuses the album name input and returns focus to the real create trigger', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ albums: [] })))
    rendered = renderElement(createElement(AlbumsPage))
    await settle(() => rendered!.container.textContent?.includes(t('imgbed.album.empty')) ?? false)
    const trigger = [...rendered!.container.querySelectorAll('button')]
      .find((button) => button.textContent === t('imgbed.album.create'))!
    act(() => { trigger.focus() })
    await click(trigger)
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    const name = dialog.querySelector<HTMLInputElement>('input[data-autofocus]')!
    expect(name).not.toBeNull()
    expect(document.activeElement).toBe(name)
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
    await settle(() => document.activeElement === trigger)
  })
})
