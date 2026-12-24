// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n, t } from '../src/client/lib/i18n'
import { renderElement, installTestGlobals } from '../src/client/lib/test-render'
import { ImageCompareView } from '../src/client/features/tools/compare/images/ImageCompareView'
import { useCompareStore, EMPTY_SIDE } from '../src/client/features/tools/compare/store'
import { useUi } from '../src/client/store/ui'
import { DEFAULT_TEXT_OPTIONS, IMAGE_LIMITS } from '../src/shared/tools/compare/types'

const dimensions = new WeakMap<Blob, { width: number, height: number }>()

function imageFile(name: string, width: number, height: number): File {
  const file = new File([new Uint8Array([1, 2, 3, 4])], name, { type: 'image/png' })
  dimensions.set(file, { width, height })
  return file
}

function pngHeader(width: number, height: number): File {
  const bytes = new Uint8Array(24)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
  bytes.set([0, 0, 0, 13], 8)
  bytes.set([0x49, 0x48, 0x44, 0x52], 12)
  const view = new DataView(bytes.buffer)
  view.setUint32(16, width)
  view.setUint32(20, height)
  return new File([bytes], 'huge.png', { type: 'image/png' })
}

function chooseFile(input: HTMLInputElement, file: File): void {
  Object.defineProperty(input, 'files', { configurable: true, value: [file] })
  act(() => {
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

function setInput(input: HTMLInputElement, value: string, eventName = 'input'): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event(eventName, { bubbles: true }))
}

function buttonByText(root: HTMLElement, text: string): HTMLButtonElement {
  const button = Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find((candidate) => candidate.textContent?.trim() === text)
  if (!button) throw new Error(`missing button ${text}`)
  return button
}

async function settle(ms = 20): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms))
  })
}

async function waitFor(check: () => boolean, timeout = 2500): Promise<void> {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > timeout) throw new Error('waitFor timed out')
    await settle(15)
  }
}

let leftPixels: Uint8ClampedArray
let rightPixels: Uint8ClampedArray

beforeEach(async () => {
  installTestGlobals()
  await initI18n()
  useCompareStore.setState({
    left: { ...EMPTY_SIDE },
    right: { ...EMPTY_SIDE },
    options: DEFAULT_TEXT_OPTIONS,
    mode: 'side_by_side',
    collapseUnchanged: true,
    wrapLines: false,
    language: 'auto',
    pendingImages: null,
    kind: 'text',
  })
  useUi.setState({ toasts: [] })
  leftPixels = new Uint8ClampedArray(2 * 2 * 4)
  rightPixels = new Uint8ClampedArray(2 * 2 * 4)
  for (let index = 0; index < leftPixels.length; index++) leftPixels[index] = 100
  rightPixels.set(leftPixels)
  rightPixels[0] = 255

  const OriginalURL = globalThis.URL
  vi.stubGlobal('URL', Object.assign(class extends OriginalURL {}, {
    createObjectURL: vi.fn(() => `blob:test-${Math.random().toString(36).slice(2)}`),
    revokeObjectURL: vi.fn(),
  }))
  vi.stubGlobal('createImageBitmap', vi.fn(async (file: Blob) => {
    const size = dimensions.get(file) ?? { width: 2, height: 2 }
    return { width: size.width, height: size.height, close: vi.fn() }
  }))
  let offscreenIndex = 0
  class OffscreenCanvasStub {
    width: number
    height: number
    private readonly even: boolean
    constructor(width: number, height: number) {
      this.width = width
      this.height = height
      this.even = offscreenIndex++ % 2 === 0
    }
    getContext() {
      const even = this.even
      return {
        drawImage: vi.fn(),
        getImageData: (_x: number, _y: number, width: number, height: number) => ({
          data: even ? new Uint8ClampedArray(leftPixels) : new Uint8ClampedArray(rightPixels),
          width,
          height,
        }),
      }
    }
  }
  vi.stubGlobal('OffscreenCanvas', OffscreenCanvasStub)
  class ImageDataStub {
    data: Uint8ClampedArray
    width: number
    height: number
    constructor(data: Uint8ClampedArray, width: number, height: number) {
      this.data = data
      this.width = width
      this.height = height
    }
  }
  vi.stubGlobal('ImageData', ImageDataStub)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => ({
    drawImage: vi.fn(),
    putImageData: vi.fn(),
    getImageData: () => ({ data: new Uint8ClampedArray([1, 2, 3, 255]), width: 1, height: 1 }),
  })) as unknown as HTMLCanvasElement['getContext'])
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (callback: BlobCallback) {
    callback(new Blob(['png'], { type: 'image/png' }))
  })
  Element.prototype.setPointerCapture = vi.fn()
  Element.prototype.hasPointerCapture = vi.fn(() => true)
  Element.prototype.releasePointerCapture = vi.fn()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('ImageCompareView (T-31)', () => {
  it('rejects an image whose header exceeds the pixel or edge limit', async () => {
    const view = renderElement(<ImageCompareView />)
    chooseFile(view.container.querySelector<HTMLInputElement>(`input[type="file"][aria-label="${t('tools.compare.text.left')}"]`)!, pngHeader(IMAGE_LIMITS.maxEdge + 8, 10))
    await waitFor(() => Boolean(useUi.getState().toasts.at(-1)))
    expect(useUi.getState().toasts.at(-1)?.title).toBe(t('tools.compare.image.too_large_pixels'))
    expect(view.container.textContent).toContain(t('tools.compare.image.hint'))
    view.unmount()
  })

  it('replaces one side, re-computes tolerance, drags the seam and aligns mismatched sizes', async () => {
    const view = renderElement(<ImageCompareView />)
    chooseFile(view.container.querySelector<HTMLInputElement>(`input[type="file"][aria-label="${t('tools.compare.text.left')}"]`)!, imageFile('left.png', 2, 2))
    chooseFile(view.container.querySelector<HTMLInputElement>(`input[type="file"][aria-label="${t('tools.compare.text.right')}"]`)!, imageFile('right.png', 2, 2))
    await waitFor(() => Boolean(view.container.querySelector(`input[type="range"][aria-label="${t('tools.compare.image.tolerance')}"]`)))
    await waitFor(() => view.container.textContent?.includes(t('tools.compare.image.pixels', { percent: 25, differing: 1, total: 4 })) === true)
    expect(view.container.textContent).toContain('left.png')
    expect(view.container.textContent).toContain('right.png')

    const tolerance = view.container.querySelector<HTMLInputElement>(`input[type="range"][aria-label="${t('tools.compare.image.tolerance')}"]`)!
    act(() => {
      setInput(tolerance, '255')
      tolerance.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowRight', bubbles: true }))
    })
    await waitFor(() => view.container.textContent?.includes(t('tools.compare.image.pixels', { percent: 0, differing: 0, total: 4 })) === true)

    // Replace only the right side with a 3×2 image: the banner offers alignment modes.
    const replaceRight = view.container.querySelector<HTMLInputElement>(`input[type="file"][aria-label="${t('tools.compare.image.replace', { side: t('tools.compare.text.right') })}"]`)!
    chooseFile(replaceRight, imageFile('right-wide.png', 3, 2))
    await waitFor(() => Array.from(view.container.querySelectorAll('button')).some((button) => button.textContent?.trim() === t('tools.compare.image.align.topleft')))
    expect(view.container.textContent).toContain('right-wide.png')
    expect(view.container.textContent).toContain('left.png')
    expect(view.container.textContent).toContain(t('tools.compare.image.size_mismatch', { left: '2×2', right: '3×2' }))
    act(() => { buttonByText(view.container, t('tools.compare.image.align.center')).click() })
    expect(buttonByText(view.container, t('tools.compare.image.align.center')).getAttribute('aria-pressed')).toBe('true')
    act(() => { buttonByText(view.container, t('tools.compare.image.align.topleft')).click() })
    expect(buttonByText(view.container, t('tools.compare.image.align.topleft')).getAttribute('aria-pressed')).toBe('true')

    // Switch to the seam view and move it by keyboard and by pointer.
    act(() => { buttonByText(view.container, t('tools.compare.image.mode.slider')).click() })
    const separator = view.container.querySelector<HTMLElement>('[role="separator"]')!
    expect(separator.getAttribute('aria-valuenow')).toBe('50')
    act(() => { separator.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })) })
    expect(separator.getAttribute('aria-valuenow')).toBe('55')
    const box = separator.parentElement!
    vi.spyOn(box, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 200, bottom: 100, width: 200, height: 100, x: 0, y: 0, toJSON: () => ({}) } as DOMRect)
    act(() => {
      box.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 150, clientY: 10 }))
    })
    expect(separator.getAttribute('aria-valuenow')).toBe('75')
    view.unmount()
  })
})