// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { AlbumsPage } from '../src/client/features/imgbed/albums/AlbumsPage'

let rendered: RenderedElement | null = null
const album = { id: 'album1', name: 'Trip', description: '', coverFileId: 'one.png', fileCount: 1, hasPublicShare: false, shareHasPassword: false, shareExpiresAt: null, createdAt: 1, updatedAt: 2 }
const existing = { id: 'one.png', fileName: 'one.png', fileType: 'image/png', sizeBytes: 1, createdAt: 1, updatedAt: 1 }
const allFiles = [existing, ...Array.from({ length: 50 }, (_, index) => ({
  id: `f${index}.png`, fileName: `f${index}.png`, fileType: 'image/png', sizeBytes: 1, createdAt: 1, updatedAt: 1,
}))]

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
}

beforeAll(async () => { await initI18n() })
beforeEach(() => { installTestGlobals(); Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1200 }) })
afterEach(() => { rendered?.unmount(); rendered = null; vi.unstubAllGlobals() })

async function settle(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 60 && !predicate(); attempt += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  expect(predicate()).toBe(true)
}

async function click(element: HTMLElement): Promise<void> {
  await act(async () => { element.click() })
}

describe('imgbed album add files UI', () => {
  it('paginates, filters by directory, shows thumbnails and disables files already in the album', async () => {
    const listRequests: URL[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.endsWith('/api/imgbed/manage/albums')) return jsonResponse({ albums: [album] })
      if (url.endsWith('/api/imgbed/manage/albums/album1')) return jsonResponse({ album, files: [existing] })
      if (url.endsWith('/api/imgbed/directory-tree')) return jsonResponse({ tree: { path: '', children: [{ path: '/photos', children: [] }] } })
      if (url.includes('/api/imgbed/manage/list')) {
        const parsed = new URL(url, 'https://example.com')
        listRequests.push(parsed)
        const dir = parsed.searchParams.get('dir') ?? ''
        if (dir === '/photos') return jsonResponse({ files: [{ ...existing, id: 'photos/a.png', fileName: 'a.png' }], directories: [], totalCount: 1, returnedCount: 1 })
        const start = Number(parsed.searchParams.get('start') ?? 0)
        const files = allFiles.slice(start, start + 50)
        return jsonResponse({ files, directories: [], totalCount: allFiles.length, returnedCount: files.length })
      }
      return jsonResponse({})
    }))
    rendered = renderElement(createElement(AlbumsPage))
    await settle(() => rendered!.container.textContent?.includes('Trip') ?? false)
    await click([...rendered.container.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.includes('Trip'))!)
    await settle(() => Boolean(document.querySelector('button')))
    const addFiles = [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.includes('Add files'))!
    await click(addFiles)
    await settle(() => Boolean(document.querySelector('img[src*="thumbnail=1"]')))
    const existingCheckbox = document.querySelector<HTMLButtonElement>('[role="checkbox"][aria-label="one.png"]')!
    expect(existingCheckbox.disabled).toBe(true)
    const loadMore = [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.includes('Load more'))!
    expect(loadMore).toBeTruthy()
    await click(loadMore)
    await settle(() => document.body.textContent?.includes('f49.png') ?? false)
    expect(listRequests.some((request) => request.searchParams.get('start') === '50')).toBe(true)

    const select = document.querySelector('select') as unknown as HTMLSelectElement
    await act(async () => {
      select.value = '/photos'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await settle(() => listRequests.some((request) => request.searchParams.get('dir') === '/photos'))
    await settle(() => document.body.textContent?.includes('photos/a.png') ?? false)
    expect(document.querySelector('img[src*="thumbnail=1"]')?.getAttribute('src')).toContain('from=admin')
  })
})