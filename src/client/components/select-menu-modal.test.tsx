// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../lib/i18n'
import { renderElement, type RenderedElement } from '../lib/test-render'
import { Modal } from './overlay'
import { Field } from './form'
import { SelectMenu } from './select-menu'

describe('SelectMenu inside a modal', () => {
  let rendered: RenderedElement | null = null

  beforeEach(async () => {
    await initI18n()
  })

  afterEach(() => {
    rendered?.unmount()
    rendered = null
    vi.unstubAllGlobals()
  })

  it('portals rows into the dialog and returns focus when Escape closes only the menu', () => {
    const onClose = vi.fn()
    rendered = renderElement(
      <Modal open onClose={onClose} title="Dialog">
        <SelectMenu
          label="Choice"
          value="a"
          options={[{ value: 'a', label: 'Alpha' }, { value: 'b', label: 'Beta' }]}
          onChange={() => undefined}
        />
      </Modal>,
    )
    const panel = document.querySelector<HTMLElement>('[role="dialog"]')
    const trigger = panel?.querySelector<HTMLButtonElement>('button[aria-label="Choice"]')
    expect(panel).toBeTruthy()
    expect(trigger).toBeTruthy()
    act(() => {
      trigger!.focus()
      trigger!.click()
    })
    const menu = document.querySelector<HTMLElement>('[role="menu"]')
    expect(menu).toBeTruthy()
    expect(panel!.contains(menu), 'the menu escaped the modal focus boundary').toBe(true)
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(document.querySelector('[role="menu"]')).toBeNull()
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
    expect(onClose).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(trigger)
  })

  it('carries Field label, hint and invalid associations onto the trigger', () => {
    rendered = renderElement(
      <Modal open onClose={() => undefined} title="Dialog">
        <Field label="Choice" hint="Pick one">
          <SelectMenu
            label="Choice"
            value="a"
            options={[{ value: 'a', label: 'Alpha' }]}
            onChange={() => undefined}
            aria-invalid
          />
        </Field>
      </Modal>,
    )
    const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="Choice"]')
    expect(trigger?.id).toBeTruthy()
    expect(document.querySelector(`label[for="${trigger!.id}"]`)?.textContent).toContain('Choice')
    const describedBy = trigger!.getAttribute('aria-describedby')?.split(' ') ?? []
    expect(describedBy.some((id) => document.getElementById(id)?.textContent === 'Pick one')).toBe(true)
    expect(trigger!.getAttribute('aria-invalid')).toBe('true')
  })
})
