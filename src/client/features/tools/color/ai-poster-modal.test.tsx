// @vitest-environment jsdom
/**
 * The poster dialog draws a 1080x1440 bitmap and only then enables its two buttons.
 *
 * The image load had no `onerror`, so a picture the browser could not decode left the spinner running and
 * both buttons disabled forever. The effect also listed the colour arrays themselves, which the parent
 * rebuilds on every render — every unrelated parent render re-decoded the image and repainted the canvas.
 */
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderElement, type RenderedElement } from '../../../lib/test-render'
import { initI18n, t } from '../../../lib/i18n'
import { AiPosterModal } from './components/AiPosterModal'

let rendered: RenderedElement | null = null

class FakeImage {
  static fails = false
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  crossOrigin = ''
  width = 600
  height = 400

  set src(_value: string) {
    setTimeout(() => {
      if (FakeImage.fails) this.onerror?.()
      else this.onload?.()
    }, 0)
  }
}

const ctx = {
  fillStyle: '',
  strokeStyle: '',
  lineWidth: 0,
  font: '',
  textAlign: '',
  fillRect: vi.fn(),
  fill: vi.fn(),
  save: vi.fn(),
  beginPath: vi.fn(),
  roundRect: vi.fn(),
  clip: vi.fn(),
  drawImage: vi.fn(),
  restore: vi.fn(),
  fillText: vi.fn(),
  stroke: vi.fn(),
}

async function settle(): Promise<void> {
  for (let attempt = 0; attempt < 4; attempt++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2))
    })
  }
}

function poster(colors: string[]) {
  return createElement(AiPosterModal, {
    open: true,
    onClose: () => {},
    imageSrc: 'data:image/png;base64,AA==',
    colors,
    interpretations: [],
  })
}

beforeEach(async () => {
  FakeImage.fails = false
  for (const fn of Object.values(ctx)) if (typeof fn === 'function') fn.mockClear()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    ctx as unknown as CanvasRenderingContext2D,
  )
  vi.stubGlobal('Image', FakeImage)
  await initI18n()
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('AiPosterModal rendering', () => {
  it('shows a failure state instead of spinning forever when the image cannot be decoded', async () => {
    FakeImage.fails = true
    rendered = renderElement(poster(['#111111']))
    await settle()

    expect(document.body.textContent).toContain(t('tools.color.poster.render_failed'))
    const download = document.querySelector<HTMLButtonElement>(
      `button[aria-label="${t('tools.color.image.download')}"]`,
    )!
    expect(download.disabled).toBe(true)
  })

  it('redraws only when the colours actually change, not on every parent render', async () => {
    rendered = renderElement(poster(['#111111']))
    await settle()
    const first = ctx.fillRect.mock.calls.length
    expect(first).toBeGreaterThan(0)

    // A new array with the same contents is what a parent re-render hands over; it must not repaint.
    rendered.rerender(poster(['#111111']))
    await settle()
    expect(ctx.fillRect.mock.calls.length).toBe(first)

    rendered.rerender(poster(['#222222']))
    await settle()
    expect(ctx.fillRect.mock.calls.length).toBeGreaterThan(first)
  })
})