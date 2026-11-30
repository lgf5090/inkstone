// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Modal } from '../src/client/components/overlay'
import { SelectMenu } from '../src/client/components/select-menu'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[contenteditable="true"]',
  '[tabindex]:not([tabindex="-1"]):not([disabled])',
].join(',')

let rendered: RenderedElement | undefined

afterEach(() => {
  rendered?.unmount()
  rendered = undefined
})

function renderModal() {
  const onClose = vi.fn()
  rendered = renderElement(
    <>
      <button type="button">Background</button>
      <Modal open onClose={onClose} title="Focus contract">
        <SelectMenu
          label="Choice"
          value="alpha"
          options={[{ value: 'alpha', label: 'Alpha' }]}
          onChange={() => undefined}
        />
        <button type="button">After select</button>
      </Modal>
    </>,
  )
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
  const trigger = dialog.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!
  return { dialog, trigger, onClose }
}

function openSelect(trigger: HTMLButtonElement) {
  act(() => {
    trigger.focus({ preventScroll: true })
    trigger.click()
  })
  const menu = document.querySelector<HTMLElement>('[role="menu"]')!
  const item = menu.querySelector<HTMLButtonElement>('[role="menuitemcheckbox"]')!
  expect(document.activeElement).toBe(item)
  return { menu, item }
}

/** jsdom has no native Tab traversal; perform it only when the application did not cancel the key. */
function tabFrom(element: HTMLElement, shiftKey = false) {
  const event = new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true })
  act(() => element.dispatchEvent(event))
  if (!event.defaultPrevented) {
    const focusable = [...document.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)]
      .filter((candidate) => candidate.tabIndex >= 0 && !candidate.matches(':disabled') && !candidate.closest('[hidden], [aria-hidden="true"]'))
    const index = focusable.indexOf(element)
    const next = shiftKey
      ? focusable[index - 1]
      : focusable[index + 1]
    act(() => {
      if (next)
        next.focus({ preventScroll: true })
      else
        element.blur()
    })
  }
  return event
}

describe('Modal SelectMenu focus', () => {
  it('keeps both Tab directions inside the modal, including the portalled menu', () => {
    const { dialog, trigger } = renderModal()
    const { menu } = openSelect(trigger)

    const forward = tabFrom(document.activeElement as HTMLElement)
    expect(forward.defaultPrevented).toBe(true)
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(trigger)
    expect(dialog.contains(menu)).toBe(false)

    const first = dialog.querySelector<HTMLButtonElement>('button')!
    act(() => first.focus({ preventScroll: true }))
    const backward = tabFrom(first, true)
    expect(backward.defaultPrevented).toBe(true)
    expect(dialog.contains(document.activeElement)).toBe(true)
  })

  it('closes only the menu on Escape, then closes the modal on the next Escape', () => {
    const { trigger, onClose } = renderModal()
    openSelect(trigger)

    act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(trigger)
    expect(onClose).not.toHaveBeenCalled()

    act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('keeps backdrop dismissal working while the menu is open', () => {
    const { dialog, trigger, onClose } = renderModal()
    openSelect(trigger)
    const scrim = dialog.parentElement?.firstElementChild as HTMLElement

    act(() => scrim.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })))
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    act(() => scrim.click())
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('leaves a standalone SelectMenu portalled to the body', () => {
    rendered = renderElement(
      <SelectMenu
        label="Standalone choice"
        value="alpha"
        options={[{ value: 'alpha', label: 'Alpha' }]}
        onChange={() => undefined}
      />,
    )
    const trigger = rendered.container.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!
    const { menu } = openSelect(trigger)

    expect(menu.parentElement).toBe(document.body)
    act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
  })
})
