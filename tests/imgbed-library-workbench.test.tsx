// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ImgbedFile } from '../src/shared/imgbed/model'
import { initI18n, setLocale, t } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { LibraryPage } from '../src/client/features/imgbed/library/LibraryPage'

vi.mock('../src/client/components/overlay', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/client/components/overlay')>()
  return { ...actual, prompt: vi.fn(async () => 'My view') }
})

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

const baseFile: ImgbedFile = {
  id: 'travel/photo.png', objectKey: 'imgbed/travel/photo.png', thumbnailKey: 'imgbed/thumbnails/photo.webp',
  fileName: 'photo.png', fileType: 'image/png', sizeBytes: 2048, sha256: 'a'.repeat(64), width: 800, height: 600,
  uploadIp: null, uploadAddress: null, listType: 'None', label: 'None', directory: 'travel/', source: 's3',
  externalLink: null, channel: 'S3', channelName: 'R2_env', channelId: 'channel-1', isChunked: false, parts: null,
  uploaderId: null, favorite: true, pinned: true, deletedAt: null, viewCount: 3, bandwidthBytes: 4096,
  createdAt: 1_700_000_000_000, updatedAt: 1_700_000_100_000, tags: ['travel', 'summer'],
}
const richFile = {
  ...baseFile,
  galleryPublished: true,
  shareStatus: { activeCount: 1, hasPassword: false, expiresAt: null },
  publicGalleryStatus: { visible: true, published: true, reason: null },
  albumCount: 2,
}
const listResult = (file: ImgbedFile = richFile) => ({
  files: [file], directories: [], totalCount: 1, directFileCount: 1, directFolderCount: 0, returnedCount: 1,
})
const sidebar = {
  counts: { all: 1, favorite: 1, pinned: 1, images: 1, videos: 0, audios: 0, other: 0 },
  channels: [], tags: [{ tag: 'travel', count: 1 }], activity: [],
}

let rendered: RenderedElement | null = null
let clipboardDescriptor: PropertyDescriptor | undefined

beforeAll(async () => {
  await initI18n()
  await setLocale('en-US', false)
}, 30_000)
beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 501 })
  localStorage.clear()
  clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn(async () => undefined) } })
})
afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  if (clipboardDescriptor) Object.defineProperty(navigator, 'clipboard', clipboardDescriptor)
  else Reflect.deleteProperty(navigator, 'clipboard')
})

async function settle(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 60 && !predicate(); attempt += 1) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  }
  expect(predicate()).toBe(true)
}
async function click(element: HTMLElement): Promise<void> {
  await act(async () => { element.click() })
}
function mockLibrary(options: { file?: ImgbedFile; flags?: () => Promise<Response>; shares?: unknown[]; albums?: unknown[] } = {}) {
  const file = options.file ?? richFile
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    if (url.includes('/api/imgbed/manage/list')) return jsonResponse(listResult(file))
    if (url.includes('/api/imgbed/manage/sidebar')) return jsonResponse(sidebar)
    if (url.includes('/api/imgbed/ai/tags')) return jsonResponse({ enabled: false })
    if (url.includes('/api/imgbed/manage/files/flags')) return options.flags ? options.flags() : jsonResponse({ ok: true, updated: 1, results: [{ id: file.id, ok: true }] })
    if (url.includes('/api/imgbed/manage/files/access')) return jsonResponse({ results: [{ id: file.id, ok: true }] })
    if (url.includes('/api/imgbed/manage/files/publish')) return jsonResponse({ results: [{ id: file.id, ok: true }] })
    if (url.includes('/api/imgbed/manage/shares') && method === 'GET') return jsonResponse({ shares: options.shares ?? [] })
    if (url.includes('/api/imgbed/manage/shares') && method === 'POST') return jsonResponse({ share: { id: 'share-1' }, token: 'valid-token', url: '/imgbed/share/valid-token' }, 201)
    if (url.includes('/api/imgbed/manage/albums') && method === 'GET') return jsonResponse({ albums: options.albums ?? [{ id: 'album-1', name: 'Trips', description: '', coverFileId: null, fileCount: 3, hasPublicShare: false, shareHasPassword: false, shareExpiresAt: null, createdAt: 1, updatedAt: 1 }] })
    if (url.includes('/api/imgbed/manage/albums/album-1/cover')) return jsonResponse({ album: { id: 'album-1', coverFileId: file.id } })
    if (url.includes('/api/imgbed/manage/tags/colors')) return jsonResponse({ colors: {} })
    if (url.includes('/api/imgbed/manage/tags')) return jsonResponse({ results: [{ id: file.id, tags: file.tags, ok: true }] })
    return jsonResponse({})
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}
async function renderLibrary(options: Parameters<typeof mockLibrary>[0] = {}): Promise<ReturnType<typeof mockLibrary>> {
  const fetchMock = mockLibrary(options)
  rendered = renderElement(createElement(LibraryPage))
  await settle(() => Boolean(rendered!.container.querySelector('[data-file-id]')))
  return fetchMock
}
function card(): HTMLElement {
  return rendered!.container.querySelector<HTMLElement>('[data-file-id]')!
}
function dialog(): HTMLElement {
  return document.querySelector<HTMLElement>('[role="dialog"]')!
}

describe('imgbed library workbench', () => {
  it('keeps active flags and aggregate badges visible without hover and opens their managers', async () => {
    const fetchMock = await renderLibrary()
    expect(card().querySelector('[data-card-status="favorite"]')?.getAttribute('aria-label')).toBe(t('imgbed.library.unfavorite'))
    expect(card().querySelector('[data-card-status="pinned"]')?.getAttribute('aria-label')).toBe(t('imgbed.library.unpin'))
    expect(card().querySelector('[data-card-status="share"]')?.getAttribute('aria-label')).toContain('1')
    expect(card().querySelector('[data-card-status="gallery"]')?.getAttribute('aria-label')).toContain('Gallery visible')
    expect(card().querySelector('[data-card-status="album"]')?.getAttribute('aria-label')).toContain('2')
    expect(card().querySelector('[data-card-status="share"]')?.textContent).toBe('')
    expect(card().querySelector('[data-card-status="share"]')?.closest('[data-tooltip-button]')).not.toBeNull()
    expect(card().querySelector('[data-card-actions]')?.className).not.toContain('opacity-0')
    for (const action of ['favorite', 'pinned', 'share', 'gallery', 'album', 'copy', 'tags', 'more']) {
      expect(card().querySelector(`[data-card-action="${action}"]`)).not.toBeNull()
    }
    await click(card().querySelector<HTMLElement>('[data-card-status="share"]')!)
    await settle(() => dialog().textContent?.includes(t('imgbed.share.create')) ?? false)
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/manage/shares'))).toBe(true)
  })

  it('supports card selection, favorite and share shortcuts without intercepting form input', async () => {
    const fetchMock = await renderLibrary()
    const preview = card().querySelector<HTMLButtonElement>('[data-card-preview]')!
    act(() => { preview.focus() })
    await act(async () => { preview.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true, cancelable: true })) })
    await settle(() => fetchMock.mock.calls.some(([url]) => String(url).includes('/files/flags')))
    await act(async () => { preview.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })) })
    expect(card().querySelector('[role="checkbox"]')?.getAttribute('aria-checked')).toBe('true')
    await act(async () => { preview.dispatchEvent(new KeyboardEvent('keydown', { key: 's', bubbles: true, cancelable: true })) })
    await settle(() => document.querySelector('[role="dialog"]')?.textContent?.includes(t('imgbed.share.create')) ?? false)
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    const input = document.createElement('input')
    document.body.appendChild(input)
    act(() => { input.focus(); input.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true, cancelable: true })) })
    expect(open).not.toHaveBeenCalled()
    input.remove()
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    await settle(() => !document.querySelector('[role="dialog"]'))
    act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true, cancelable: true })) })
    expect(open).toHaveBeenCalledWith('/imgbed/help/keyboard-shortcuts', '_blank', 'noopener,noreferrer')
  })

  it('hides aggregate badges when X-01 fields are absent', async () => {
    await renderLibrary({ file: baseFile })
    expect(card().querySelector('[data-card-status="share"]')).toBeNull()
    expect(card().querySelector('[data-card-status="gallery"]')).toBeNull()
    expect(card().querySelector('[data-card-status="album"]')).toBeNull()
  })

  it('rolls back a failed favorite update and blocks duplicate submissions while busy', async () => {
    let rejectFlags: ((reason: Error) => void) | undefined
    const fetchMock = await renderLibrary({ flags: () => new Promise<Response>((_resolve, reject) => { rejectFlags = reject }) })
    const favorite = card().querySelector<HTMLButtonElement>('[data-card-action="favorite"]')!
    await click(favorite)
    expect(favorite.getAttribute('aria-pressed')).toBe('false')
    expect(favorite.disabled).toBe(true)
    expect(card().querySelector('[data-card-status="favorite"]')).toBeNull()
    await click(favorite)
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('/files/flags'))).toHaveLength(1)
    await act(async () => { rejectFlags!(new Error('offline')) })
    await settle(() => !favorite.disabled)
    expect(favorite.getAttribute('aria-pressed')).toBe('true')
    expect(card().querySelector('[data-card-status="favorite"]')?.getAttribute('aria-label')).toBe(t('imgbed.library.unfavorite'))
  })

  it('uses the same Menu rows for More, right-click and keyboard context menu', async () => {
    await renderLibrary()
    const more = card().querySelector<HTMLButtonElement>('[data-card-action="more"]')!
    act(() => { more.focus() })
    await click(more)
    await settle(() => Boolean(document.querySelector('[role="menu"]')))
    const labels = () => [...document.querySelectorAll<HTMLElement>('[role="menu"] [role^="menuitem"]')].map((row) => row.textContent)
    const fromMore = labels()
    for (const label of ['Copy HTML', 'Copy BBCode', 'Copy file ID', 'Copy object path', 'Download thumbnail', 'Share QR code', 'Add to album', 'Set as album cover', 'Remove from gallery', 'Whitelist', 'Blocked']) {
      expect(fromMore.some((text) => text?.includes(label)), `${label}: ${fromMore.join(' | ')}`).toBe(true)
    }
    expect([...document.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]')].find((row) => row.textContent?.includes('Set as album cover'))?.disabled).toBe(false)
    expect([...document.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]')].find((row) => row.textContent?.includes('Remove from gallery'))?.disabled).toBe(false)
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
    await settle(() => document.activeElement === more)

    await act(async () => { card().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 24, clientY: 30 })) })
    await settle(() => Boolean(document.querySelector('[role="menu"]')))
    expect(labels()).toEqual(fromMore)
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })

    const preview = card().querySelector<HTMLButtonElement>('[data-card-preview]')!
    act(() => { preview.focus() })
    await act(async () => { preview.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true })) })
    await settle(() => Boolean(document.querySelector('[role="menu"]')))
    expect(labels()).toEqual(fromMore)
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
    await settle(() => document.activeElement === preview)
  })

  it('opens the card menu on a touch long press without opening details on release', async () => {
    await renderLibrary()
    const preview = card().querySelector<HTMLButtonElement>('[data-card-preview]')!
    const down = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 })
    Object.defineProperty(down, 'pointerType', { value: 'touch' })
    await act(async () => { preview.dispatchEvent(down); await new Promise((resolve) => setTimeout(resolve, 600)) })
    expect(document.querySelector('[role="menu"]')).not.toBeNull()
    const up = new MouseEvent('pointerup', { bubbles: true })
    Object.defineProperty(up, 'pointerType', { value: 'touch' })
    await act(async () => { preview.dispatchEvent(up); preview.click() })
    expect(document.querySelector('[role="menu"]')).not.toBeNull()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })

  it('adds a file to an existing album through the shared dialog', async () => {
    const fetchMock = await renderLibrary()
    await click(card().querySelector<HTMLElement>('[data-card-action="album"]')!)
    await settle(() => dialog().textContent?.includes('Trips') ?? false)
    await click([...dialog().querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.includes('Trips'))!)
    await settle(() => fetchMock.mock.calls.some(([url, init]) => String(url).includes('/manage/albums/album-1/files') && init?.method === 'POST'))
    const call = fetchMock.mock.calls.find(([url, init]) => String(url).includes('/manage/albums/album-1/files') && init?.method === 'POST')!
    expect(JSON.parse(String(call[1]?.body))).toEqual({ ids: [baseFile.id] })
  })

  it('offers a close action instead of a useless retry when no albums exist', async () => {
    await renderLibrary({ albums: [] })
    await click(card().querySelector<HTMLElement>('[data-card-action="album"]')!)
    await settle(() => dialog().textContent?.includes('No albums yet') ?? false)
    expect([...dialog().querySelectorAll<HTMLButtonElement>('button')].some((button) => button.textContent === 'Retry')).toBe(false)
    expect([...dialog().querySelectorAll<HTMLButtonElement>('button')].some((button) => button.textContent === 'Close')).toBe(true)
  })

  it('applies smart filters and restores a saved view after reload', async () => {
    const fetchMock = await renderLibrary()
    await click([...rendered!.container.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Smart filters')!)
    await settle(() => dialog().textContent?.includes('Smart filters') ?? false)
    await click(dialog().querySelector<HTMLButtonElement>('button[role="switch"][aria-label="Shared"]')!)
    const published = dialog().querySelector<HTMLElement>('select[aria-label="Gallery publication"]') as unknown as HTMLSelectElement
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
    await act(async () => { setter!.call(published, 'no'); published.dispatchEvent(new Event('change', { bubbles: true })) })
    await click([...dialog().querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Apply filters')!)
    await settle(() => fetchMock.mock.calls.some(([url]) => String(url).includes('/manage/list') && String(url).includes('shared=true') && String(url).includes('published=false')))
  })

  it('hydrates the active saved view from local storage', async () => {
    const view = {
      id: 'view-1', name: 'Shared drafts', dir: '', search: 'photo', sort: 'size', access: 'blocked',
      filters: { quick: 'favorite', type: 'image', channelName: '', tag: 'travel', shared: true, published: 'no', untagged: true, duplicate: false, minSizeMB: '2', albumId: 'album-1' },
    }
    localStorage.setItem('inkstone.imgbed.savedViews', JSON.stringify([view]))
    localStorage.setItem('inkstone.imgbed.activeView', view.id)
    const fetchMock = await renderLibrary()
    await settle(() => fetchMock.mock.calls.some(([url]) => String(url).includes('/manage/list') && String(url).includes('albumId=album-1')))
    const url = String(fetchMock.mock.calls.find(([input]) => String(input).includes('/manage/list'))![0])
    expect(url).toContain('favorite=true')
    expect(url).toContain('published=false')
    expect(url).toContain('minSizeBytes=2097152')
    expect((rendered!.container.querySelector<HTMLElement>('select[aria-label="Saved views"]') as unknown as HTMLSelectElement).value).toBe(view.id)
  })

  it('persists and immediately applies a newly saved view', async () => {
    await renderLibrary()
    await click([...rendered!.container.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Save view')!)
    await settle(() => Boolean(localStorage.getItem('inkstone.imgbed.activeView')))
    expect((rendered!.container.querySelector<HTMLElement>('select[aria-label="Saved views"]') as unknown as HTMLSelectElement).value)
      .toBe(localStorage.getItem('inkstone.imgbed.activeView'))
  })

  it('runs bulk favorite and album actions in one request each', async () => {
    const fetchMock = await renderLibrary()
    await click(card().querySelector<HTMLButtonElement>('[role="checkbox"]')!)
    await settle(() => Boolean(document.querySelector('[data-bulk-action="favorite"]')))
    await click(document.querySelector<HTMLButtonElement>('[data-bulk-action="favorite"]')!)
    await settle(() => fetchMock.mock.calls.some(([url, init]) => String(url).includes('/files/flags') && init?.method === 'POST'))
    const flags = fetchMock.mock.calls.find(([url, init]) => String(url).includes('/files/flags') && init?.method === 'POST')!
    expect(JSON.parse(String(flags[1]?.body))).toEqual({ ids: [baseFile.id], favorite: true })

    await click(document.querySelector<HTMLButtonElement>('[data-bulk-action="album"]')!)
    await settle(() => dialog().textContent?.includes('Trips') ?? false)
    await click([...dialog().querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.includes('Trips'))!)
    await settle(() => fetchMock.mock.calls.some(([url, init]) => String(url).includes('/albums/album-1/files') && init?.method === 'POST'))
  })

  it('saves a custom tag color and applies it to card capsules', async () => {
    const fetchMock = await renderLibrary()
    await click([...rendered!.container.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Tag colors')!)
    await settle(() => document.querySelector('[role="dialog"]')?.textContent?.includes('Tag colors') ?? false)
    const select = dialog().querySelector<HTMLElement>('select[aria-label="Color for travel"]') as unknown as HTMLSelectElement
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
    await act(async () => { setter!.call(select, '#2563eb'); select.dispatchEvent(new Event('change', { bubbles: true })) })
    await settle(() => fetchMock.mock.calls.some(([url, init]) => String(url).includes('/manage/tags/colors') && init?.method === 'PATCH'))
    const call = fetchMock.mock.calls.find(([url, init]) => String(url).includes('/manage/tags/colors') && init?.method === 'PATCH')!
    expect(JSON.parse(String(call[1]?.body))).toEqual({ name: 'travel', color: '#2563eb' })
    expect(card().querySelector('button[aria-label="travel"]')?.getAttribute('style')).toContain('--tag-color: #2563eb')
  })

  it('publishes or removes a file from the gallery through the real API', async () => {
    const fetchMock = await renderLibrary()
    const gallery = card().querySelector<HTMLButtonElement>('[data-card-action="gallery"]')!
    expect(gallery.getAttribute('aria-label')).toContain('Remove from gallery')
    await click(gallery)
    await settle(() => fetchMock.mock.calls.some(([url, init]) => String(url).includes('/files/publish') && init?.method === 'POST'))
    const call = fetchMock.mock.calls.find(([url, init]) => String(url).includes('/files/publish') && init?.method === 'POST')!
    expect(JSON.parse(String(call[1]?.body))).toEqual({ ids: [baseFile.id], published: false })
  })

  it('lists failed bulk items and selects them for retry', async () => {
    await renderLibrary({ flags: async () => jsonResponse({ ok: false, updated: 0, results: [{ id: baseFile.id, ok: false }] }, 207) })
    await click(card().querySelector<HTMLButtonElement>('[role="checkbox"]')!)
    await settle(() => Boolean(document.querySelector('[data-bulk-action="favorite"]')))
    await click(document.querySelector<HTMLButtonElement>('[data-bulk-action="favorite"]')!)
    await settle(() => document.querySelector('[role="dialog"]')?.textContent?.includes('Files that need retry') ?? false)
    expect(dialog().textContent).toContain(baseFile.id)
    await click([...dialog().querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Select failed files')!)
    expect(card().querySelector('[role="checkbox"]')?.getAttribute('aria-checked')).toBe('true')
  })

  it('sets an album cover through the album picker', async () => {
    const fetchMock = await renderLibrary()
    await click(card().querySelector<HTMLElement>('[data-card-action="more"]')!)
    await settle(() => Boolean(document.querySelector('[role="menu"]')))
    await click([...document.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]')].find((row) => row.textContent === 'Set as album cover')!)
    await settle(() => dialog().textContent?.includes('Trips') ?? false)
    expect(dialog().textContent).toContain('Set as album cover')
    await click([...dialog().querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.includes('Trips'))!)
    await settle(() => fetchMock.mock.calls.some(([url, init]) => String(url).includes('/albums/album-1/cover') && init?.method === 'PUT'))
    const call = fetchMock.mock.calls.find(([url, init]) => String(url).includes('/albums/album-1/cover') && init?.method === 'PUT')!
    expect(JSON.parse(String(call[1]?.body))).toEqual({ fileId: baseFile.id })

    await click(card().querySelector<HTMLElement>('[data-card-status="album"]')!)
    await settle(() => dialog().textContent?.includes('Add to album') ?? false)
    expect(dialog().textContent).not.toContain('Set as album cover')
  })

  it('edits detail tags, changes access and switches preview modes', async () => {
    const fetchMock = await renderLibrary()
    await click(card().querySelector<HTMLElement>('[data-card-preview]')!)
    await settle(() => Boolean(document.querySelector('[role="dialog"]')))
    expect(dialog().textContent).toContain('a'.repeat(64))
    const image = dialog().querySelector<HTMLImageElement>(`img[alt="${baseFile.fileName}"]`)!
    await click([...dialog().querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Original size')!)
    expect(image.classList.contains('max-w-none')).toBe(true)
    await click(dialog().querySelector<HTMLButtonElement>('button[aria-label="Fullscreen"]')!)
    expect(dialog().className).toContain('h-[100dvh]')

    await click(dialog().querySelector<HTMLButtonElement>('button[aria-label="Remove tag travel"]')!)
    await settle(() => fetchMock.mock.calls.some(([url, init]) => String(url).includes('/manage/tags') && init?.method === 'POST' && String(init.body).includes('"action":"remove"')))
    const input = dialog().querySelector<HTMLInputElement>('input[placeholder="Add tags, comma separated"]')!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    await act(async () => { setter!.call(input, 'autumn'); input.dispatchEvent(new Event('input', { bubbles: true })) })
    await click([...dialog().querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Add')!)
    await settle(() => fetchMock.mock.calls.some(([url, init]) => String(url).includes('/manage/tags') && String(init?.body).includes('"action":"add"')))

    const access = dialog().querySelector<HTMLElement>('select[aria-label="Access status"]')!
    const selectSetter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(access), 'value')?.set
    await act(async () => {
      selectSetter!.call(access, 'White')
      access.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await settle(() => fetchMock.mock.calls.some(([url, init]) => String(url).includes('/files/access') && String(init?.body).includes('"listType":"White"')))
  })

  it('copies escaped HTML and BBCode from the context menu', async () => {
    const fetchMock = await renderLibrary({ file: { ...richFile, fileName: 'a"<b>.png' } })
    await click(card().querySelector<HTMLElement>('[data-card-action="more"]')!)
    await settle(() => Boolean(document.querySelector('[role="menu"]')))
    await click([...document.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]')].find((row) => row.textContent === 'Copy HTML')!)
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(expect.stringContaining('alt="a&quot;&lt;b&gt;.png"'))
    await click(card().querySelector<HTMLElement>('[data-card-action="more"]')!)
    await settle(() => Boolean(document.querySelector('[role="menu"]')))
    await click([...document.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]')].find((row) => row.textContent === 'Copy BBCode')!)
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(expect.stringMatching(/^\[img\]http:\/\/localhost(?::\d+)?\/imgbed\/file\/travel\/photo\.png(?:\?v=[^\[]*)?\[\/img\]$/))
    expect(fetchMock).toHaveBeenCalled()
  })

  it('creates a valid share link before rendering its QR code', async () => {
    const fetchMock = await renderLibrary()
    await click(card().querySelector<HTMLElement>('[data-card-action="more"]')!)
    await settle(() => Boolean(document.querySelector('[role="menu"]')))
    await click([...document.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]')].find((row) => row.textContent === 'Share QR code')!)
    await settle(() => dialog().textContent?.includes('Create share QR code') ?? false)
    await click([...dialog().querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Create share QR code')!)
    await settle(() => Boolean(dialog().querySelector('svg title')))
    expect(dialog().querySelector('svg title')?.textContent).toBe('QR code')
    expect(dialog().textContent).toContain('/imgbed/share/valid-token')
    expect(fetchMock.mock.calls.some(([url, init]) => String(url).includes('/manage/shares') && init?.method === 'POST')).toBe(true)
  })
})
