// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { installTestGlobals, renderElement } from '../src/client/lib/test-render'
import { useCalculatorKeyboard } from '../src/client/features/tools/calculator/lib/keyboard'
import { useCalculatorStore } from '../src/client/features/tools/calculator/store'
import { CMD } from '@shared/tools/calculator/contract'

function Harness({ view = 'standard' }: { view?: 'standard' | 'scientific' | 'programmer' }) {
  useCalculatorKeyboard(view)
  return (
    <div data-testid="calculator-app-root">
      <button type="button">action</button>
    </div>
  )
}

function pressKey(target: EventTarget, key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  act(() => { target.dispatchEvent(event) })
  return event
}

describe('calculator keyboard shortcuts', () => {
  beforeAll(() => {
    installTestGlobals()
  })

  afterEach(() => {
    document.querySelectorAll('[role="dialog"]').forEach((node) => node.remove())
  })

  it('leaves browser, dialog and editable-field shortcuts alone', () => {
    const view = renderElement(<Harness />)
    const root = view.container.querySelector('[data-testid="calculator-app-root"]')!
    const input = document.createElement('input')
    root.appendChild(input)
    document.body.appendChild(input)

    expect(pressKey(root, 'r', { ctrlKey: true }).defaultPrevented).toBe(false)
    expect(pressKey(root, 'r', { metaKey: true }).defaultPrevented).toBe(false)
    expect(pressKey(root, 'p', { ctrlKey: true }).defaultPrevented).toBe(false)
    expect(pressKey(root, 'q', { ctrlKey: true }).defaultPrevented).toBe(false)
    expect(pressKey(root, 'Enter').defaultPrevented).toBe(false)
    expect(pressKey(input, '5').defaultPrevented).toBe(false)
    expect(pressKey(root.querySelector('button')!, '5').defaultPrevented).toBe(false)

    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    document.body.appendChild(dialog)
    expect(pressKey(root, '5').defaultPrevented).toBe(false)
    view.unmount()
  })

  it('maps calculator keys only inside the calculator root and ignores repeats', () => {
    const view = renderElement(<Harness />)
    const root = view.container.querySelector('[data-testid="calculator-app-root"]')!
    const before = useCalculatorStore.getState().display.primary

    const digit = pressKey(root, '5')
    expect(digit.defaultPrevented).toBe(true)
    expect(useCalculatorStore.getState().display.primary).not.toBe(before)

    act(() => { useCalculatorStore.getState().send(CMD.clear) })
    const repeated = pressKey(root, '7', { repeat: true })
    expect(repeated.defaultPrevented).toBe(false)
    expect(useCalculatorStore.getState().display.primary).toBe('0')
    view.unmount()
  })

  it('ignores keys dispatched outside the calculator root', () => {
    const view = renderElement(<Harness />)
    const outside = document.createElement('div')
    document.body.appendChild(outside)
    expect(pressKey(outside, '5').defaultPrevented).toBe(false)
    outside.remove()
    view.unmount()
  })

  it('leaves programmer parentheses alone and maps < to logical left shift', () => {
    const view = renderElement(<Harness view="programmer" />)
    const root = view.container.querySelector('[data-testid="calculator-app-root"]')!
    act(() => { useCalculatorStore.getState().setView('programmer') })
    act(() => { useCalculatorStore.getState().send(CMD.clear) })
    act(() => { useCalculatorStore.getState().send(CMD.digit1) })
    expect(pressKey(root, '(').defaultPrevented).toBe(false)
    expect(pressKey(root, ')').defaultPrevented).toBe(false)
    const shift = pressKey(root, '<')
    expect(shift.defaultPrevented).toBe(true)
    expect(pressKey(root, '1').defaultPrevented).toBe(true)
    expect(pressKey(root, '=').defaultPrevented).toBe(true)
    expect(useCalculatorStore.getState().display.primary).toBe('2')
    act(() => { useCalculatorStore.getState().setView('standard') })
    view.unmount()
  })
})
