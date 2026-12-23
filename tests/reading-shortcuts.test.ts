// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { ownsKey } from '../src/client/features/reading/reader/shortcuts'

function mount(html: string): HTMLElement {
  document.body.innerHTML = html
  return document.body
}

describe('ownsKey', () => {
  it('lets a focused button keep the keys that activate or navigate it', () => {
    const body = mount('<button id="b">Back</button>')
    const button = body.querySelector('#b')!
    for (const key of [' ', 'Enter', 'Home', 'End', 'PageUp', 'PageDown', 'ArrowLeft', 'ArrowRight']) {
      expect(ownsKey(button, key), key).toBe(true)
    }
    expect(ownsKey(button, '?')).toBe(false)
  })

  it('leaves the reader its page keys when nothing interactive has focus', () => {
    const body = mount('<div class="reader-doc"><p>text</p></div>')
    expect(ownsKey(body.querySelector('p'), ' ')).toBe(false)
    expect(ownsKey(body, 'ArrowRight')).toBe(false)
    expect(ownsKey(null, ' ')).toBe(false)
  })

  it('yields every key to a text field and to the focused ancestor of a nested control', () => {
    const body = mount('<input id="i"><button><span id="s">label</span></button>')
    expect(ownsKey(body.querySelector('#i'), 't')).toBe(true)
    expect(ownsKey(body.querySelector('#s'), ' ')).toBe(true)
  })
})