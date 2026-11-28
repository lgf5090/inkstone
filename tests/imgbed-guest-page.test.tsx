// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { GuestUploadPage } from '../src/client/features/imgbed/public/GuestUploadPage'

let rendered: RenderedElement | null = null

beforeAll(async () => { await initI18n() })
beforeEach(() => { installTestGlobals(); window.history.replaceState({}, '', '/imgbed/guest') })
afterEach(() => { rendered?.unmount(); rendered = null; vi.unstubAllGlobals() })

describe('imgbed guest upload page', () => {
  it('loads the public upload policy and exposes a semantic file picker', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      enabled: true, folder: 'guest', maxFileSizeMB: 10, chunkThresholdMB: 5,
      allowedFileTypes: ['png', 'txt'], watermark: { enabled: false, text: '', position: 'bottom-right', opacity: 0.65, size: 32 },
      channel: 'cfr2', nameType: 'default',
    }), { status: 200, headers: { 'content-type': 'application/json' } })))
    rendered = renderElement(createElement(GuestUploadPage))
    for (let attempt = 0; attempt < 20 && !rendered.container.querySelector('input[type=file]'); attempt += 1) {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    }
    expect(rendered.container.querySelector('input[type=file]')?.getAttribute('accept')).toBe('.png,.txt')
    expect(rendered.container.textContent).toContain('Guest upload')
  })

  it('shows a disabled state without rendering upload controls', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ enabled: false }), { status: 200, headers: { 'content-type': 'application/json' } })))
    rendered = renderElement(createElement(GuestUploadPage))
    for (let attempt = 0; attempt < 20 && !rendered.container.textContent?.includes('Guest uploads are disabled'); attempt += 1) {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    }
    expect(rendered.container.querySelector('input[type=file]')).toBeNull()
  })
})
