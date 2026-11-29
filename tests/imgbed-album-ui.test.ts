// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { AlbumsPage } from '../src/client/features/imgbed/albums/AlbumsPage'

let rendered: RenderedElement | null = null
const album = { id: 'album1', name: 'Trip', description: '', coverFileId: 'one.png', fileCount: 2, hasPublicShare: false, shareHasPassword: false, shareExpiresAt: null, createdAt: 1, updatedAt: 2 }
const files = [
  { id: 'one.png', fileName: 'one.png', fileType: 'image/png', sizeBytes: 1, createdAt: 1, updatedAt: 1 },
  { id: 'two.png', fileName: 'two.png', fileType: 'image/png', sizeBytes: 1, createdAt: 1, updatedAt: 1 },
]

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
}

beforeAll(async () => { await initI18n() })
beforeEach(() => { installTestGlobals(); Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 }) })
afterEach(() => { rendered?.unmount(); rendered = null; vi.unstubAllGlobals() })

async function settle(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 40 && !predicate(); attempt += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  expect(predicate()).toBe(true)
}

async function click(element: HTMLElement): Promise<void> {
  await act(async () => { element.click() })
}

describe('imgbed album ordering UI', () => {
  it('keeps cover and ordering controls reachable on mobile and persists keyboard actions', async () => {
    const orderBodies: string[] = []
    const coverBodies: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.endsWith('/api/imgbed/manage/albums')) return jsonResponse({ albums: [album] })
      if (url.endsWith('/api/imgbed/manage/albums/album1')) return jsonResponse({ album, files })
      if (url.endsWith('/files/order')) {
        orderBodies.push(String(options?.body))
        return jsonResponse({ album, files: [...files].reverse() })
      }
      if (url.endsWith('/cover')) {
        coverBodies.push(String(options?.body))
        return jsonResponse({ album: { ...album, coverFileId: 'two.png' } })
      }
      return jsonResponse({})
    }))
    rendered = renderElement(createElement(AlbumsPage))
    await settle(() => rendered!.container.textContent?.includes('Trip') ?? false)
    await click([...rendered.container.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.includes('Trip'))!)
    await settle(() => Boolean(document.querySelector('button[aria-label="Move down"]')))
    const moveDown = document.querySelector<HTMLButtonElement>('button[aria-label="Move down"]')!
    expect(moveDown.closest('.opacity-50')).toBeNull()
    expect(getComputedStyle(moveDown).display).not.toBe('none')
    await click(moveDown)
    await settle(() => orderBodies.length === 1)
    expect(JSON.parse(orderBodies[0]!)).toEqual({ ids: ['two.png', 'one.png'] })

    const setCover = [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Set cover')!
    await click(setCover)
    await settle(() => coverBodies.length === 1)
    expect(JSON.parse(coverBodies[0]!)).toEqual({ fileId: 'two.png' })
  })
})
