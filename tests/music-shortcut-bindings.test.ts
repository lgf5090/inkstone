import { describe, expect, it } from 'vitest'
import {
  MUSIC_SHORTCUT_DEFAULTS,
  findShortcutConflict,
  loadMusicShortcutBindings,
  normalizeShortcutCombo,
  resetMusicShortcutBinding,
  saveMusicShortcutBindings,
  setMusicShortcutBinding,
  type MusicShortcutBindings,
} from '../src/client/features/music/player/shortcut-bindings'

describe('music shortcut bindings', () => {
  it('normalizes modifier order and rejects unknown keys', () => {
    expect(normalizeShortcutCombo('Shift + Alt + ArrowLeft')).toBe('alt+shift+arrowleft')
    expect(normalizeShortcutCombo('ctrl+ctrl+k')).toBe('')
    expect(normalizeShortcutCombo('hyper+k')).toBe('')
    expect(normalizeShortcutCombo('')).toBe('')
  })

  it('detects conflicts and accepts free combinations', () => {
    const bindings: MusicShortcutBindings = { ...MUSIC_SHORTCUT_DEFAULTS }
    expect(findShortcutConflict(bindings, 'mute', 'shift+arrowleft')).toBe('previous')
    const conflict = setMusicShortcutBinding(bindings, 'mute', 'shift+arrowleft')
    expect(conflict).toMatchObject({ ok: false, reason: 'conflict', conflictId: 'previous' })
    const accepted = setMusicShortcutBinding(bindings, 'mute', 'Shift + M')
    expect(accepted.ok).toBe(true)
    if (accepted.ok) expect(accepted.bindings.mute).toBe('shift+m')
  })

  it('resets one binding without disturbing others', () => {
    const bindings: MusicShortcutBindings = { ...MUSIC_SHORTCUT_DEFAULTS, mute: 'shift+m' }
    expect(resetMusicShortcutBinding(bindings, 'mute').mute).toBe('m')
  })

  it('sanitizes stored bindings and survives bad storage', () => {
    const sanitized = sanitize({ playPause: 'Shift + M', mute: 'shift+m', next: 'bad+key' })
    expect(sanitized.playPause).toBe('shift+m')
    expect(sanitized.mute).toBe('m')
    expect(sanitized.next).toBe('shift+arrowright')
    const store = memoryStorage()
    expect(saveMusicShortcutBindings({ ...MUSIC_SHORTCUT_DEFAULTS, mute: 'shift+m' }, store)).toBe(true)
    expect(loadMusicShortcutBindings(store).mute).toBe('shift+m')
    store.setItem('inkstone.music.shortcuts.v1', '{broken')
    expect(loadMusicShortcutBindings(store)).toEqual(MUSIC_SHORTCUT_DEFAULTS)
  })
})

function sanitize(input: unknown): MusicShortcutBindings {
  const store = memoryStorage()
  store.setItem('inkstone.music.shortcuts.v1', JSON.stringify(input))
  return loadMusicShortcutBindings(store)
}

function memoryStorage() {
  const map = new Map<string, string>()
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value) },
  }
}