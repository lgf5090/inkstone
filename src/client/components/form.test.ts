import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Checkbox, CommitNumberInput, Field, Input, Segmented, Slider, Switch, commitOnEnter } from './form'

const nextFrame = () => new Promise((resolve) => window.requestAnimationFrame(() => resolve(undefined)))

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function renderSlider(onChange: (value: number) => void, value = 13) {
  act(() => root.render(createElement(Slider, { label: 'Size', value, min: 8, max: 100, step: 1, onChange })))
  return host.querySelector<HTMLInputElement>('input[type="range"]')!
}

function drag(input: HTMLInputElement, next: number) {
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  setValue.call(input, String(next))
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

async function dragTo(input: HTMLInputElement, next: number) {
  await act(async () => {
    drag(input, next)
  })
}

async function release(input: HTMLInputElement) {
  await act(async () => {
    input.dispatchEvent(new Event('pointerup', { bubbles: true }))
  })
}

describe('Field', () => {
  it('associates an error with its control', () => {
    act(() => root.render(createElement(Field, { label: 'Name', required: true, error: 'Name is required', children: createElement(Input, { value: '', readOnly: true }) })))
    const input = host.querySelector('input')!
    const alert = host.querySelector('[role="alert"]')!
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(input.getAttribute('aria-required')).toBe('true')
    expect(input.getAttribute('aria-describedby')).toContain(alert.id)
    expect(alert.textContent).toBe('Name is required')
  })
})

describe('CommitNumberInput', () => {
  it('commits on blur instead of on every keystroke', async () => {
    const onCommit = vi.fn()
    act(() => root.render(createElement(CommitNumberInput, { value: 10, onCommit, min: 0 })))
    const input = host.querySelector<HTMLInputElement>('input')!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      setter.call(input, '14')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(onCommit).not.toHaveBeenCalled()
    await act(async () => { input.dispatchEvent(new FocusEvent('focusout', { bubbles: true })) })
    expect(onCommit).toHaveBeenCalledWith(14)
  })

  it('does not turn an emptied required number into zero', async () => {
    const onCommit = vi.fn()
    act(() => root.render(createElement(CommitNumberInput, { value: 10, onCommit, min: 1 })))
    const input = host.querySelector<HTMLInputElement>('input')!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      setter.call(input, '')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => { input.dispatchEvent(new FocusEvent('focusout', { bubbles: true })) })
    expect(onCommit).not.toHaveBeenCalled()
    expect(input.value).toBe('10')
  })
})

describe('Slider', () => {
  it('coalesces a drag into one write when the pointer is released', async () => {
    const onChange = vi.fn()
    const input = renderSlider(onChange)
    act(() => {
      drag(input, 20)
      drag(input, 30)
      drag(input, 40)
    })
    await act(() => nextFrame())
    expect(onChange).not.toHaveBeenCalled()
    await release(input)
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith(40)
  })

  it('keeps showing the dragged value while the owner has not caught up', async () => {
    const input = renderSlider(vi.fn())
    await dragTo(input, 77)
    await act(() => nextFrame())
    expect(input.value).toBe('77')
    expect(input.getAttribute('aria-valuetext')).toBe('77')
    expect(host.textContent).toContain('77')
  })

  it('commits the pending step on release without writing twice', async () => {
    const onChange = vi.fn()
    const input = renderSlider(onChange)
    await dragTo(input, 55)
    await release(input)
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenLastCalledWith(55)
    await act(() => nextFrame())
    expect(onChange).toHaveBeenCalledTimes(1)
  })

  it('commits on blur and ignores the later pointer release', async () => {
    const onChange = vi.fn()
    const input = renderSlider(onChange)
    await dragTo(input, 55)
    await act(async () => { input.dispatchEvent(new FocusEvent('focusout', { bubbles: true })) })
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenLastCalledWith(55)
    await release(input)
    expect(onChange).toHaveBeenCalledTimes(1)
  })

  it('keeps the draft after a refused save so it can be retried', async () => {
    const onChange = vi.fn()
    const input = renderSlider(onChange)
    await dragTo(input, 63)
    await release(input)
    expect(input.value).toBe('63')
    expect(input.getAttribute('aria-valuetext')).toBe('63')
  })

  it('writes again for the next drag after a release', async () => {
    const onChange = vi.fn()
    const input = renderSlider(onChange)
    await dragTo(input, 30)
    await release(input)
    await dragTo(input, 45)
    await release(input)
    expect(onChange.mock.calls.map((call) => call[0])).toEqual([30, 45])
  })

  it('drops a pending commit when unmounted mid-drag', async () => {
    const onChange = vi.fn()
    const input = renderSlider(onChange)
    act(() => {
      drag(input, 60)
    })
    act(() => root.unmount())
    await nextFrame()
    expect(onChange).not.toHaveBeenCalled()
  })
})

describe('commitOnEnter', () => {
  const enter = (composing: boolean, calls: string[]): Parameters<typeof commitOnEnter>[0] =>
    ({
      key: 'Enter',
      keyCode: composing ? 229 : 0,
      nativeEvent: { isComposing: composing },
      preventDefault: () => calls.push('prevent'),
    }) as unknown as Parameters<typeof commitOnEnter>[0]

  it('cancels the Enter before committing so it cannot answer a dialog it just opened', () => {
    const calls: string[] = []
    expect(commitOnEnter(enter(false, calls), () => calls.push('commit'))).toBe(true)
    expect(calls).toEqual(['prevent', 'commit'])
  })

  it('leaves every other key to the field', () => {
    const calls: string[] = []
    const other = { key: 'a', keyCode: 0, nativeEvent: { isComposing: false }, preventDefault: () => calls.push('prevent') } as unknown as Parameters<typeof commitOnEnter>[0]
    expect(commitOnEnter(other, () => calls.push('commit'))).toBe(false)
    expect(calls).toEqual([])
  })

  it('leaves an Enter the input method owns to the input method', () => {
    // The two shapes one arrives in: the browser still reporting isComposing, and the accepting
    // keystroke that cleared the flag but reports the Process keyCode.
    const frames = [
      { isComposing: true, keyCode: 0 },
      { isComposing: false, keyCode: 229 },
    ]
    for (const frame of frames) {
      const calls: string[] = []
      const event = { key: 'Enter', ...frame, preventDefault: () => calls.push('prevent') } as unknown as Parameters<typeof commitOnEnter>[0]
      expect(commitOnEnter(event, () => calls.push('commit')), `isComposing=${frame.isComposing} keyCode=${frame.keyCode}`).toBe(false)
      expect(calls).toEqual([])
    }
  })
})

const MODE_OPTIONS = [
  { value: 'day', label: 'Day' },
  { value: 'week', label: 'Week' },
  { value: 'month', label: 'Month' },
]

/** The group's own radios, in visual order. */
function renderSegmented(value: string, onChange = vi.fn()): { radios: HTMLButtonElement[]; group: HTMLElement; onChange: ReturnType<typeof vi.fn> } {
  act(() => {
    root.render(createElement(Segmented, { value, options: MODE_OPTIONS, onChange, label: 'Mode' }))
  })
  return {
    radios: [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')],
    group: host.querySelector<HTMLElement>('[role="radiogroup"]')!,
    onChange,
  }
}

function press(element: Element, key: string): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  act(() => {
    element.dispatchEvent(event)
  })
  return event
}

describe('Segmented keyboard and roles', () => {
  it('is one named radiogroup', () => {
    const { group, radios } = renderSegmented('week')
    expect(group.getAttribute('aria-label')).toBe('Mode')
    expect(radios).toHaveLength(3)
    expect(radios.map((radio) => radio.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false'])
    for (const radio of radios) expect(radio.textContent?.trim()).not.toBe('')
  })

  it('keeps only the selected radio in the tab order', () => {
    const { radios } = renderSegmented('week')
    expect(radios.map((radio) => radio.tabIndex)).toEqual([-1, 0, -1])
  })

  it('falls back to the first radio as the tab stop when nothing is selected', () => {
    const { radios } = renderSegmented('quarter')
    expect(radios.map((radio) => radio.tabIndex)).toEqual([0, -1, -1])
  })

  it('steps the selection with the arrows, wraps at the ends, and moves the focus with it', () => {
    const { radios, onChange } = renderSegmented('week')
    radios[1]!.focus()
    expect(press(document.activeElement!, 'ArrowRight').defaultPrevented).toBe(true)
    expect(onChange).toHaveBeenLastCalledWith('month')
    expect(document.activeElement).toBe(radios[2])
    press(document.activeElement!, 'ArrowRight')
    expect(onChange).toHaveBeenLastCalledWith('day')
    expect(document.activeElement).toBe(radios[0])
    press(document.activeElement!, 'ArrowLeft')
    expect(onChange).toHaveBeenLastCalledWith('month')
    expect(document.activeElement).toBe(radios[2])
  })

  it('jumps to the ends with Home and End', () => {
    const { radios, onChange } = renderSegmented('week')
    radios[1]!.focus()
    press(document.activeElement!, 'Home')
    expect(onChange).toHaveBeenLastCalledWith('day')
    expect(document.activeElement).toBe(radios[0])
    press(document.activeElement!, 'End')
    expect(onChange).toHaveBeenLastCalledWith('month')
    expect(document.activeElement).toBe(radios[2])
  })

  it('leaves a key the group does not answer to alone', () => {
    const { radios, onChange } = renderSegmented('week')
    radios[1]!.focus()
    const event = press(document.activeElement!, 'ArrowRight')
    expect(event.defaultPrevented).toBe(true)
    const letter = press(document.activeElement!, 'a')
    expect(letter.defaultPrevented).toBe(false)
    expect(onChange).toHaveBeenCalledTimes(1)
  })
})

describe('the switch reaches the pointer floor', () => {
  function renderSwitch() {
    act(() => root.render(createElement(Switch, { checked: true, onChange: () => {} })))
    return host.querySelector<HTMLButtonElement>('button[role="switch"]')!
  }

  it('pads the drawn desktop track instead of repainting it bigger', () => {
    const track = renderSwitch()
    expect(`${track.className} `).toMatch(/(?:^|\s)ink-tap-pad\s/)
    // The pad is an absolutely positioned child, so the control has to own its containing block, and the
    // drawn 20px track stays drawn at 20px — the row it sits in is dense on purpose. The sheet the class
    // lives in is proved in `tests/touch-target-utility.test.ts`.
    expect(`${track.className} `).toMatch(/(?:^|\s)relative\s/)
    expect(track.className).toContain('md:h-[20px]')
  })
})

describe('the checkbox row reaches the pointer floor', () => {
  function renderCheckbox() {
    act(() => root.render(createElement(Checkbox, { checked: false, onChange: () => {}, label: 'From completion' })))
    return host.querySelector<HTMLButtonElement>('button[role="checkbox"]')!
  }

  it('pads the drawn row instead of standing every label up to 24 pixels', () => {
    const row = renderCheckbox()
    expect(`${row.className} `).toMatch(/(?:^|\s)ink-tap-pad\s/)
    // A measured row paints 19 pixels tall on the desktop frame, and the 30-pixel pitch between two steps
    // leaves 11 to spare, so the pad can reach the floor without covering its neighbour. The hit-test that
    // proves both halves of that sentence ran in a real browser; what is pinned here is that the row is
    // still the dense one, so the pad — not a repaint — is what carries the floor.
    expect(`${row.className} `).toMatch(/(?:^|\s)relative\s/)
    expect(row.className).toContain('md:min-h-0')
  })
})
