// @vitest-environment jsdom
import { act, createElement, Fragment } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../src/client/lib/i18n'
import { flushLazyModules, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { TrashPage } from '../src/client/features/imgbed/library/TrashPage'
import { ConfirmHost } from '../src/client/components/overlay'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

const file = {
  id: 'photo.png', objectKey: '', fileName: 'photo.png', fileType: 'image/png', sizeBytes: 6,
  width: null, height: null, uploadIp: null, uploadAddress: null, listType: 'None', label: 'None',
  directory: '', source: 'cfr2', externalLink: null, channel: 'CloudflareR2', channelName: 'R2_env',
  channelId: 'env_cfr2_00000000000000000000', isChunked: false, parts: null, uploaderId: null,
  favorite: false, pinned: false, deletedAt: 1_700_000_000_000, viewCount: 0, bandwidthBytes: 0,
  createdAt: 1, updatedAt: 2, tags: [],
}

let rendered: RenderedElement | null = null

beforeAll(async () => { await initI18n() })
beforeEach(() => { window.history.replaceState({}, '', '/imgbed/trash') })
afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.unstubAllGlobals()
})

function mockTrashApi(): { calls: { url: string; method: string; body: unknown }[] } {
  const calls: { url: string; method: string; body: unknown }[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    const rawBody = typeof init?.body === 'string' ? JSON.parse(init.body) as unknown : null
    calls.push({ url, method, body: rawBody })
    if (url.includes('/manage/trash/restore')) return jsonResponse({ restored: 1, failed: [] })
    if (method === 'DELETE' && url.includes('/manage/trash')) return jsonResponse({ deleted: 1, failed: [] })
    if (method === 'GET' && url.includes('/manage/trash')) return jsonResponse({ files: [file], directories: [], totalCount: 1, directFileCount: 1, directFolderCount: 0, returnedCount: 1 })
    return jsonResponse({ files: [], directories: [], totalCount: 0, directFileCount: 0, directFolderCount: 0, returnedCount: 0 })
  }))
  return { calls }
}

async function clickAndFlush(element: HTMLElement): Promise<void> {
  await act(async () => {
    element.click()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

describe('imgbed trash page', () => {
  it('shows deleted files and calls the restore API after confirmation', async () => {
    const { calls } = mockTrashApi()
    rendered = renderElement(createElement(Fragment, null, createElement(TrashPage), createElement(ConfirmHost)))
    await flushLazyModules(() => rendered!.container.textContent?.includes('photo.png') ?? false)
    expect(rendered.container.textContent).toContain('Trash')
    const restore = [...rendered.container.querySelectorAll('button')].find((button) => button.textContent === 'Restore')!
    await clickAndFlush(restore)
    await flushLazyModules(() => document.querySelector('[role="dialog"]') !== null)
    const dialog = document.querySelector('[role="dialog"]')!
    expect(dialog).not.toBeNull()
    const confirm = [...dialog.querySelectorAll('button')].find((button) => button.textContent === 'Restore')!
    await clickAndFlush(confirm)
    expect(calls.some((call) => call.url.includes('/manage/trash/restore') && call.method === 'POST' && (call.body as { ids: string[] }).ids[0] === 'photo.png')).toBe(true)
  })

  it('requires confirmation before permanent deletion', async () => {
    const { calls } = mockTrashApi()
    rendered = renderElement(createElement(Fragment, null, createElement(TrashPage), createElement(ConfirmHost)))
    await flushLazyModules(() => rendered!.container.textContent?.includes('photo.png') ?? false)
    const purge = rendered.container.querySelector<HTMLButtonElement>('button[aria-label="Permanently delete photo.png"]')!
    await clickAndFlush(purge)
    await flushLazyModules(() => document.querySelector('[role="dialog"]') !== null)
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false)
    const dialog = document.querySelector('[role="dialog"]')!
    const confirm = [...dialog.querySelectorAll('button')].find((button) => button.textContent === 'Delete permanently')!
    await clickAndFlush(confirm)
    expect(calls.some((call) => call.url.includes('/manage/trash') && call.method === 'DELETE' && (call.body as { ids: string[] }).ids[0] === 'photo.png')).toBe(true)
  })

  it('renders a retry action when loading fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network failed') }))
    rendered = renderElement(createElement(Fragment, null, createElement(TrashPage), createElement(ConfirmHost)))
    await flushLazyModules(() => rendered?.container.textContent?.includes('network failed') ?? false)
    expect([...rendered.container.querySelectorAll('button')].some((button) => button.textContent === 'Retry')).toBe(true)
  })
})
