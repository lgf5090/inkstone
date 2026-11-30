// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { calendarShortcutsBlocked } from './keyboard-scope'

function element(html: string): Element {
  const host = document.createElement('div')
  host.innerHTML = html
  return host.firstElementChild!
}

describe('calendar keyboard scope', () => {
  it('allows calendar shortcuts only on the calendar surface', () => {
    expect(calendarShortcutsBlocked(document.body, false)).toBe(false)
    expect(calendarShortcutsBlocked(element('<div class="df-event" role="button" tabindex="0"></div>'), false)).toBe(false)
  })

  it('blocks shortcuts while editing or activating ordinary controls', () => {
    expect(calendarShortcutsBlocked(element('<input />'), false)).toBe(true)
    expect(calendarShortcutsBlocked(element('<button>Save</button>'), false)).toBe(true)
    expect(calendarShortcutsBlocked(element('<div contenteditable="true"></div>'), false)).toBe(true)
  })

  it('blocks shortcuts whenever a dialog or menu is open', () => {
    expect(calendarShortcutsBlocked(document.body, true)).toBe(true)
    expect(calendarShortcutsBlocked(element('<div role="dialog"><button>Save</button></div>'), false)).toBe(true)
    expect(calendarShortcutsBlocked(element('<div role="menu"><button>Rename</button></div>'), false)).toBe(true)
  })
})
