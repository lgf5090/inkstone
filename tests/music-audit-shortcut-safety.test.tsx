// @vitest-environment jsdom
import { act, createElement, useState, type ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicTrack } from '../src/shared/music/model'
import { Modal } from '../src/client/components/overlay-dialog'
import { handleKeyDown, register, type Hotkey } from '../src/client/lib/hotkeys'
import { renderElement } from '../src/client/lib/test-render'
import {
  MUSIC_SHORTCUT_DEFAULTS,
  findShortcutConflict,
  loadMusicShortcutBindings,
  normalizeShortcutCombo,
  saveMusicShortcutBindings,
  setMusicShortcutBinding,
  type MusicShortcutBindings,
} from '../src/client/features/music/player/shortcut-bindings'
import { musicHotkeys, registerMusicShortcuts } from '../src/client/features/music/shortcuts'
import { useMusicPlayer } from '../src/client/features/music/store/player'
import { useMusicUi } from '../src/client/features/music/store/ui'

function track(): MusicTrack {
  return {
    id: 'netease:1', provider: 'netease', providerId: '1', kind: 'song', title: 'Song 1',
    artists: [{ id: 'a', name: 'Artist' }], album: 'A', albumId: 'al', coverUrl: '', coverKey: '',
    durationMs: 180_000, format: 'mp3', bitrate: 128_000, size: 100, sha256: '', r2Key: '',
    source: 'netease', sourceQuality: 'exhigh', fee: 0, createdAt: 1, updatedAt: 1,
  } as MusicTrack
}

function memoryStorage(initial?: Record<string, string>) {
  const map = new Map<string, string>(Object.entries(initial ?? {}))
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value) },
  }
}

function pressKey(target: EventTarget, key: string): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  target.dispatchEvent(event)
  return event
}

function ModalHost({ onClose, children }: { onClose: () => void; children?: ReactElement }): ReactElement {
  const [open, setOpen] = useState(true)
  return createElement(Modal, {
    open,
    onClose: () => {
      onClose()
      setOpen(false)
    },
    title: 'Test dialog',
    children: children ?? createElement('button', { type: 'button' }, 'Inside button'),
  })
}

const cleanups: Array<() => void> = []

beforeEach(() => {
  localStorage.clear()
  useMusicPlayer.setState({
    queue: { tracks: [track()], index: 0, mode: 'order', original: null },
    positionMs: 5_000,
    status: 'playing',
  } as never)
})

afterEach(() => {
  cleanups.splice(0).forEach((dispose) => dispose())
  vi.restoreAllMocks()
  document.body.replaceChildren()
  localStorage.clear()
})

describe('P1-20 music shortcut reserved keys and legacy sanitization', () => {
  it('rejects Escape, Tab, Enter, Backspace, Delete even with modifiers and never persists them', () => {
    const reserved = ['escape', 'Escape', 'TAB', 'enter', 'backspace', 'delete', 'alt+escape', 'ctrl+tab', 'shift+enter']
    for (const combo of reserved) {
      expect(normalizeShortcutCombo(combo)).toBe('')
    }
    const bindings: MusicShortcutBindings = { ...MUSIC_SHORTCUT_DEFAULTS }
    for (const combo of ['escape', 'tab', 'enter', 'backspace', 'delete']) {
      const result = setMusicShortcutBinding(bindings, 'playPause', combo)
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.reason).toBe('reserved')
    }

    const store = memoryStorage()
    // Even if a caller tries to persist raw reserved combos directly, sanitization strips them.
    expect(saveMusicShortcutBindings({ ...bindings, playPause: 'escape', mute: 'tab' }, store)).toBe(true)
    const loaded = loadMusicShortcutBindings(store)
    expect(loaded.playPause).toBe(MUSIC_SHORTCUT_DEFAULTS.playPause)
    expect(loaded.mute).toBe(MUSIC_SHORTCUT_DEFAULTS.mute)
    expect(Object.values(loaded)).not.toContain('escape')
    expect(Object.values(loaded)).not.toContain('tab')
  })

  it('migrates legacy alt+arrow defaults and drops stored reserved keys on load', () => {
    const store = memoryStorage({
      'inkstone.music.shortcuts.v1': JSON.stringify({
        seekBack: 'alt+arrowleft',
        seekForward: 'Alt+ArrowRight',
        mute: 'escape',
        next: 'tab',
        playPause: 'Escape',
      }),
    })
    const loaded = loadMusicShortcutBindings(store)
    expect(loaded.seekBack).toBe(MUSIC_SHORTCUT_DEFAULTS.seekBack)
    expect(loaded.seekForward).toBe(MUSIC_SHORTCUT_DEFAULTS.seekForward)
    expect(loaded.seekBack).not.toBe('alt+arrowleft')
    expect(loaded.seekForward).not.toBe('alt+arrowright')
    expect(loaded.mute).toBe('m')
    expect(loaded.next).toBe('shift+arrowright')
    expect(loaded.playPause).toBe('k')
  })

  it('defaults seek keys away from browser Alt+arrow navigation and free of music collisions', () => {
    expect(MUSIC_SHORTCUT_DEFAULTS.seekBack).not.toBe('alt+arrowleft')
    expect(MUSIC_SHORTCUT_DEFAULTS.seekForward).not.toBe('alt+arrowright')
    const combos = Object.values(MUSIC_SHORTCUT_DEFAULTS)
    expect(new Set(combos).size).toBe(combos.length)
  })
})

describe('P1-20 global hotkey conflict detection', () => {
  it('finds conflicts with registered global hotkeys while ignoring music own hotkeys', () => {
    const globalHandler = vi.fn()
    cleanups.push(register({
      id: 'test-global-chord-9',
      combo: 'ctrl+shift+9',
      description: 'Global test shortcut',
      group: 'Test',
      handler: globalHandler,
    }))

    const bindings: MusicShortcutBindings = { ...MUSIC_SHORTCUT_DEFAULTS }
    expect(findShortcutConflict(bindings, 'mute', 'ctrl+shift+9')).not.toBeNull()
    const rejected = setMusicShortcutBinding(bindings, 'mute', 'Ctrl + Shift + 9')
    expect(rejected.ok).toBe(false)
    if (!rejected.ok) expect(rejected.reason).toBe('global_conflict')

    // Music's own registered hotkeys must not be reported as external global conflicts.
    cleanups.push(registerMusicShortcuts())
    const selfConflict = setMusicShortcutBinding(bindings, 'mute', bindings.playPause)
    expect(selfConflict.ok).toBe(false)
    if (!selfConflict.ok) {
      expect(selfConflict.reason).toBe('conflict')
      expect(selfConflict.conflictId).toBe('playPause')
    }
    // Unrelated free combo is still accepted.
    const free = setMusicShortcutBinding(bindings, 'mute', 'shift+m')
    expect(free.ok).toBe(true)
  })
})

describe('P1-20 overlay gating and global Escape/Tab hard protection', () => {
  it('sets allowInOverlay=false on non-transport actions and does not fire them inside a dialog', () => {
    const hotkeys = musicHotkeys()
    const byId = (id: string): Hotkey => {
      const found = hotkeys.find((h) => h.id === id)
      expect(found).toBeDefined()
      return found!
    }
    for (const id of ['music-favorite', 'music-lyrics', 'music-queue']) {
      expect(byId(id).allowInOverlay).toBe(false)
    }
    for (const id of ['music-play-pause', 'music-previous', 'music-next']) {
      expect(byId(id).allowInOverlay).toBe(true)
    }

    const toggleQueueSpy = vi.spyOn(useMusicUi.getState(), 'toggleQueue').mockImplementation(() => undefined)
    cleanups.push(registerMusicShortcuts())

    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    document.body.appendChild(dialog)
    expect(pressKey(dialog, 'q').defaultPrevented).toBe(false)
    expect(toggleQueueSpy).not.toHaveBeenCalled()

    dialog.remove()
    expect(pressKey(window, 'q').defaultPrevented).toBe(true)
    expect(toggleQueueSpy).toHaveBeenCalledTimes(1)
  })

  it('never swallows Escape or Tab in hotkeys.ts even with allowInOverlay and lets a real Modal close on Escape', () => {
    const escHandler = vi.fn()
    const tabHandler = vi.fn()
    // Register before mounting Modal so the shared window capture listener runs before Modal's ESC listener.
    cleanups.push(register({
      id: 'rogue-overlay-escape',
      combo: 'escape',
      description: 'Rogue escape',
      group: 'Test',
      allowInOverlay: true,
      handler: escHandler,
    }))
    cleanups.push(register({
      id: 'rogue-overlay-tab',
      combo: 'tab',
      description: 'Rogue tab',
      group: 'Test',
      allowInOverlay: true,
      handler: tabHandler,
    }))

    // Direct boundary check: neither Escape nor Tab is preventDefaulted or handled.
    const directEsc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    handleKeyDown(directEsc)
    expect(directEsc.defaultPrevented).toBe(false)
    const directTab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    handleKeyDown(directTab)
    expect(directTab.defaultPrevented).toBe(false)
    expect(escHandler).not.toHaveBeenCalled()
    expect(tabHandler).not.toHaveBeenCalled()

    const onClose = vi.fn()
    const rendered = renderElement(createElement(ModalHost, { onClose }))
    try {
      const dialog = document.querySelector<HTMLElement>('[role="dialog"]')
      expect(dialog).not.toBeNull()
      let tabEvent: KeyboardEvent | undefined
      act(() => { tabEvent = pressKey(dialog!, 'Tab') })
      expect(tabEvent!.defaultPrevented).toBe(false)
      expect(tabHandler).not.toHaveBeenCalled()

      act(() => { pressKey(dialog!, 'Escape') })
      expect(escHandler).not.toHaveBeenCalled()
      expect(onClose).toHaveBeenCalledTimes(1)
      expect(document.querySelector('[role="dialog"]')).toBeNull()
    } finally {
      act(() => rendered.unmount())
    }
  })

  it('does not trigger music seek shortcut while typing into a focused input', () => {
    const seekBySpy = vi.spyOn(useMusicPlayer.getState(), 'seekBy').mockImplementation(() => undefined)
    cleanups.push(registerMusicShortcuts())

    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()
    const event = pressKey(input, MUSIC_SHORTCUT_DEFAULTS.seekBack)
    expect(event.defaultPrevented).toBe(false)
    expect(seekBySpy).not.toHaveBeenCalled()
  })
})
