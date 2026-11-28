// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { SharedAlbumPage, SharedFilePage } from '../src/client/features/imgbed/public/SharedApp'

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
}

function setInput(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  if (!setter) throw new Error('missing input value setter')
  setter.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

let rendered: RenderedElement | null = null

beforeAll(async () => { await initI18n() })
beforeEach(() => {
  installTestGlobals()
  window.history.replaceState({}, '', '/imgbed/share/imgsh_example')
})
afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.unstubAllGlobals()
})

describe('public imgbed shares', () => {
  it('posts the password as JSON and keeps it out of the page and media URLs', async () => {
    const token = 'imgsh_example'
    const password = 'correct horse battery staple'
    const calls: { url: string; body: unknown }[] = []
    let unlocked = false
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) as unknown : null })
      if (url.endsWith('/unlock')) {
        unlocked = true
        return jsonResponse({ ok: true })
      }
      if (!unlocked) return jsonResponse({ passwordRequired: true, expiresAt: null })
      return jsonResponse({
        passwordRequired: false,
        expiresAt: null,
        file: { name: 'photo.png', metadata: { FileType: 'image/png', TimeStamp: 1 } },
      })
    }))
    rendered = renderElement(createElement(SharedFilePage, { token }))
    for (let attempt = 0; attempt < 20 && !rendered.container.querySelector('input[type=password]'); attempt += 1) {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    }
    const input = rendered.container.querySelector<HTMLInputElement>('input[type=password]')
    expect(input).not.toBeNull()
    act(() => { setInput(input!, password) })
    await act(async () => {
      rendered!.container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    for (let attempt = 0; attempt < 20 && !rendered.container.querySelector('img'); attempt += 1) {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    }
    const unlock = calls.find((call) => call.url.endsWith('/unlock'))
    expect(unlock?.url).not.toContain(password)
    expect(unlock?.body).toEqual({ token, password })
    expect(window.location.search).toBe('')
    expect(rendered.container.querySelector('img')?.getAttribute('src')).toContain(`share=${token}`)
    expect(rendered.container.querySelector('img')?.getAttribute('src')).not.toContain(password)
  })

  it('renders a public album with capability-bearing file links', async () => {
    const token = 'imgsh_album'
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({
      passwordRequired: false,
      expiresAt: null,
      album: { id: 'album1', name: 'Travel', description: 'Trips', fileCount: 1 },
      files: [{ name: 'one.png', metadata: { FileType: 'image/png', TimeStamp: 1 } }],
    })))
    rendered = renderElement(createElement(SharedAlbumPage, { token }))
    for (let attempt = 0; attempt < 20 && !rendered.container.querySelector('a[href*="album="]'); attempt += 1) {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    }
    expect(rendered.container.textContent).toContain('Travel')
    expect(rendered.container.querySelector('a[href*="album="]')?.getAttribute('href')).toContain(`album=${token}`)
  })
})
