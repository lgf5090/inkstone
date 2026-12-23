/**
 * User-editable music shortcut bindings with validation and conflict detection.
 *
 * Bindings live in localStorage on this device; a malformed or conflicting stored value falls back to
 * the documented defaults instead of leaving the player without transport keys.
 */
export const MUSIC_SHORTCUT_DEFAULTS = {
  playPause: 'k',
  previous: 'shift+arrowleft',
  next: 'shift+arrowright',
  volumeUp: 'shift+arrowup',
  volumeDown: 'shift+arrowdown',
  seekBack: 'alt+arrowleft',
  seekForward: 'alt+arrowright',
  mute: 'm',
  favorite: 'f',
  lyrics: 'l',
  queue: 'q',
} as const

export type MusicShortcutId = keyof typeof MUSIC_SHORTCUT_DEFAULTS
export type MusicShortcutBindings = Record<MusicShortcutId, string>

export const MUSIC_SHORTCUT_IDS = Object.keys(MUSIC_SHORTCUT_DEFAULTS) as MusicShortcutId[]
const STORAGE_KEY = 'inkstone.music.shortcuts.v1'
const MODIFIERS = new Set(['ctrl', 'alt', 'shift', 'meta'])
const NAMED_KEYS = new Set([
  'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'space', 'enter', 'escape', 'tab', 'backspace',
  'delete', 'home', 'end', 'pageup', 'pagedown',
])

export function normalizeShortcutCombo(combo: string): string {
  const parts = combo.trim().toLowerCase().split('+').map((part) => part.trim()).filter(Boolean)
  if (parts.length === 0) return ''
  const modifiers = parts.slice(0, -1)
  if (!modifiers.every((part) => MODIFIERS.has(part))) return ''
  if (new Set(modifiers).size !== modifiers.length) return ''
  const key = parts[parts.length - 1]!
  if (NAMED_KEYS.has(key) || /^[a-z0-9]$/.test(key)) {
    const ordered = ['ctrl', 'alt', 'shift', 'meta'].filter((part) => modifiers.includes(part))
    return [...ordered, key].join('+')
  }
  return ''
}

export function findShortcutConflict(
  bindings: MusicShortcutBindings,
  id: MusicShortcutId,
  combo: string,
): MusicShortcutId | null {
  const normalized = normalizeShortcutCombo(combo)
  if (!normalized) return null
  return MUSIC_SHORTCUT_IDS.find((other) => other !== id && normalizeShortcutCombo(bindings[other]) === normalized) ?? null
}

export function setMusicShortcutBinding(
  bindings: MusicShortcutBindings,
  id: MusicShortcutId,
  combo: string,
): { ok: true; bindings: MusicShortcutBindings } | { ok: false; reason: 'empty' | 'invalid' | 'conflict'; conflictId?: MusicShortcutId } {
  if (!combo.trim()) return { ok: false, reason: 'empty' }
  const normalized = normalizeShortcutCombo(combo)
  if (!normalized) return { ok: false, reason: 'invalid' }
  const conflictId = findShortcutConflict(bindings, id, normalized)
  if (conflictId) return { ok: false, reason: 'conflict', conflictId }
  return { ok: true, bindings: { ...bindings, [id]: normalized } }
}

export function resetMusicShortcutBinding(bindings: MusicShortcutBindings, id: MusicShortcutId): MusicShortcutBindings {
  return { ...bindings, [id]: MUSIC_SHORTCUT_DEFAULTS[id] }
}

export function sanitizeMusicShortcutBindings(input: unknown): MusicShortcutBindings {
  const result: MusicShortcutBindings = { ...MUSIC_SHORTCUT_DEFAULTS }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return result
  const record = input as Record<string, unknown>
  for (const id of MUSIC_SHORTCUT_IDS) {
    const candidate = record[id]
    if (typeof candidate !== 'string') continue
    const normalized = normalizeShortcutCombo(candidate)
    if (!normalized) continue
    if (MUSIC_SHORTCUT_IDS.some((other) => other !== id && result[other] === normalized)) continue
    result[id] = normalized
  }
  return result
}

export function loadMusicShortcutBindings(storage: Pick<Storage, 'getItem'> | null = typeof localStorage === 'undefined' ? null : localStorage): MusicShortcutBindings {
  if (!storage) return { ...MUSIC_SHORTCUT_DEFAULTS }
  try {
    const raw = storage.getItem(STORAGE_KEY)
    if (!raw) return { ...MUSIC_SHORTCUT_DEFAULTS }
    return sanitizeMusicShortcutBindings(JSON.parse(raw))
  } catch {
    return { ...MUSIC_SHORTCUT_DEFAULTS }
  }
}

export function saveMusicShortcutBindings(bindings: MusicShortcutBindings, storage: Pick<Storage, 'setItem'> | null = typeof localStorage === 'undefined' ? null : localStorage): boolean {
  if (!storage) return false
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(sanitizeMusicShortcutBindings(bindings)))
    return true
  } catch {
    return false
  }
}