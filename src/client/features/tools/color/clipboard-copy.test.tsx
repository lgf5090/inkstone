// @vitest-environment jsdom
/**
 * Copy buttons must report what the clipboard actually did.
 *
 * The preset copy button used to fire `navigator.clipboard.writeText` without waiting for it and toast
 * success on the same tick, so a refused write looked like a copy.
 */
import { act, createElement } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderElement, type RenderedElement } from '../../../lib/test-render'
import { initI18n, t } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import { useColorStudioStore } from './store'
import { GradientStudioView } from './views/GradientStudioView'

let rendered: RenderedElement | null = null

function denyClipboard(): void {
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
    configurable: true,
  })
}

beforeEach(async () => {
  rendered?.unmount()
  rendered = null
  document.body.innerHTML = ''
  await initI18n()
  useUi.setState({ toasts: [] })
})

describe('clipboard copy feedback', () => {
  it('returns false and shows the failure toast when the write is refused', async () => {
    denyClipboard()
    const ok = await useColorStudioStore.getState().copyText('background: red;', 'CSS')
    expect(ok).toBe(false)
    expect(useUi.getState().toasts.map((toast) => toast.title)).toContain(t('tools.color.toast.copy_failed'))
  })

  it('a preset copy button shows the failure toast, never a success one', async () => {
    denyClipboard()
    rendered = renderElement(createElement(GradientStudioView))
    const presetCopy = Array.from(document.querySelectorAll('button[aria-label]')).find(
      (node) => node.getAttribute('aria-label') === t('tools.color.gradient.copy_css'),
    ) as HTMLButtonElement | undefined
    expect(presetCopy).toBeTruthy()

    await act(async () => {
      presetCopy!.click()
      await Promise.resolve()
      await Promise.resolve()
    })

    const toasts = useUi.getState().toasts
    expect(toasts.map((toast) => toast.title)).toContain(t('tools.color.toast.copy_failed'))
    expect(toasts.every((toast) => toast.tone !== 'success')).toBe(true)
  })
})