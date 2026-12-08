// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../../../lib/i18n'
import { renderElement, type RenderedElement } from '../../../lib/test-render'
import { RowDetailPanel } from './RowDetailPanel'

let view: RenderedElement | null = null

beforeAll(async () => {
  await initI18n()
})

afterEach(() => {
  view?.unmount()
  view = null
  document.body.innerHTML = ''
})

describe('RowDetailPanel keyboard and semantics', () => {
  it('is a labeled complementary region that takes focus on open', () => {
    view = renderElement(
      <RowDetailPanel columns={['id']} row={[1]} title="Row 1" onClose={() => undefined} />,
    )
    const panel = document.querySelector<HTMLElement>('[data-row-detail]')
    expect(panel).not.toBeNull()
    expect(panel?.getAttribute('role')).toBe('complementary')
    expect(panel?.getAttribute('aria-label')).toBe('Row 1')
    expect(panel?.tabIndex).toBe(-1)
    expect(document.activeElement).toBe(panel)
  })

  it('closes on Escape and returns focus to the element that opened it', () => {
    const trigger = document.createElement('button')
    document.body.appendChild(trigger)
    trigger.focus()
    const onClose = vi.fn()
    view = renderElement(
      <RowDetailPanel columns={['id']} row={[1]} title="Row 1" onClose={onClose} />,
    )
    const panel = document.querySelector<HTMLElement>('[data-row-detail]')!
    act(() => {
      panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(onClose).toHaveBeenCalledTimes(1)

    view.unmount()
    view = null
    expect(document.activeElement).toBe(trigger)
  })
})
