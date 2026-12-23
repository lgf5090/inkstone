// @vitest-environment jsdom
import { act } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n, t } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement } from '../src/client/lib/test-render'
import { QrScannerView } from '../src/client/features/tools/qrcode/scanner/QrScannerView'

vi.mock('../src/client/features/tools/qrcode/scanner/CameraScanner', () => ({
  CameraScanner: ({ onScan }: { onScan: (result: { text: string; durationMs: number }) => void }) => (
    <div>
      <button
        type="button"
        onClick={() =>
          onScan({ text: 'WIFI:S:ShopNet;T:WPA;P:secret\\;pass;;', durationMs: 12 })
        }
      >
        emit-wifi
      </button>
      <button
        type="button"
        onClick={() => onScan({ text: 'https://example.com', durationMs: 8 })}
      >
        emit-url
      </button>
    </div>
  ),
}))

function click(el: Element | null | undefined) {
  act(() => {
    el?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

function buttonByText(root: HTMLElement, text: string): HTMLButtonElement | undefined {
  return Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
    (b.textContent ?? '').includes(text)
  )
}

describe('QR scanner camera mode results', () => {
  beforeEach(async () => {
    installTestGlobals()
    await initI18n()
  })

  it('shows structured camera results and supports rescanning', () => {
    const view = renderElement(<QrScannerView />)
    const cameraTab = Array.from(view.container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
      (b) => (b.textContent ?? '').includes(t('tools.qrcode.scanner.mode_camera'))
    )
    expect(cameraTab?.getAttribute('aria-selected')).toBe('false')
    click(cameraTab)
    expect(cameraTab?.getAttribute('aria-selected')).toBe('true')

    click(buttonByText(view.container, 'emit-wifi'))
    expect(view.container.textContent).toContain('WIFI:S:ShopNet')
    expect(view.container.textContent).toContain('ShopNet')
    expect(buttonByText(view.container, t('tools.qrcode.scanner.copy_wifi_password'))).toBeDefined()
    expect(buttonByText(view.container, t('tools.qrcode.scanner.rescan'))).toBeDefined()

    click(buttonByText(view.container, t('tools.qrcode.scanner.rescan')))
    expect(view.container.textContent).not.toContain('ShopNet')
    expect(view.container.textContent).toContain(t('tools.qrcode.scanner.no_result'))
    view.unmount()
  })

  it('offers an open-link action for URL results', () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    const view = renderElement(<QrScannerView />)
    const cameraTab = Array.from(view.container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
      (b) => (b.textContent ?? '').includes(t('tools.qrcode.scanner.mode_camera'))
    )
    click(cameraTab)
    click(buttonByText(view.container, 'emit-url'))

    const openLink = buttonByText(view.container, t('tools.qrcode.scanner.open_link'))
    expect(openLink).toBeDefined()
    click(openLink)
    expect(open).toHaveBeenCalledWith('https://example.com', '_blank', 'noopener,noreferrer')
    open.mockRestore()
    view.unmount()
  })
})