/**
 * User-editable music shortcut bindings with validation and conflict detection.
 *
 * Bindings live in localStorage on this device; a malformed, reserved or conflicting stored value
 * falls back to the documented defaults instead of leaving the player without transport keys.
 * Reserved browser/accessibility keys (Escape, Tab, Enter, Backspace, Delete) can never be bound.
 */
import { IS_MAC, listRegisteredHotkeys } from '../../../lib/hotkeys'

export const MUSIC_SHORTCUT_DEFAULTS = {
  playPause: 'k',
  previous: 'shift+arrowleft',
  next: 'shift+arrowright',
  volumeUp: 'shift+arrowup',
  volumeDown: 'shift+arrowdown',
  seekBack: '[',
  seekForward: ']',
  mute: 'm',
  favorite: 'f',
  lyrics: 'l',
  queue: 'q',
} as const

export type MusicShortcutId = keyof typeof MUSIC_SHORTCUT_DEFAULTS
export type MusicShortcutBindings = Record<MusicShortcutId, string>
export type MusicShortcutErrorReason = 'empty' | 'invalid' | 'reserved' | 'conflict' | 'global_conflict'
export type MusicShortcutUpdateResult =
  | { ok: true; bindings: MusicShortcutBindings }
  | { ok: false; reason: MusicShortcutErrorReason; conflictId?: MusicShortcutId }

export const MUSIC_SHORTCUT_IDS = Object.keys(MUSIC_SHORTCUT_DEFAULTS) as MusicShortcutId[]
const STORAGE_KEY = 'inkstone.music.shortcuts.v1'
const MODIFIERS = new Set(['ctrl', 'alt', 'shift', 'meta'])
const MODIFIER_ORDER = ['ctrl', 'alt', 'shift', 'meta'] as const
const NAMED_KEYS = new Set([
  'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'space', 'home', 'end', 'pageup', 'pagedown',
])
const SAFE_PUNCTUATION_KEYS = new Set(['[', ']', '-', '=', ',', '.'])
export const RESERVED_SHORTCUT_KEYS: ReadonlySet<string> = new Set(['escape', 'tab', 'enter', 'backspace', 'delete'])
const LEGACY_NAVIGATION_DEFAULTS: Partial<Record<MusicShortcutId, string>> = {
  seekBack: 'alt+arrowleft',
  seekForward: 'alt+arrowright',
}

function keyAllowed(key: string): boolean {
  return NAMED_KEYS.has(key)
    || /^[a-z0-9]$/.test(key)
    || /^f(?:[1-9]|1[0-2])$/.test(key)
    || SAFE_PUNCTUATION_KEYS.has(key)
}

export function normalizeShortcutCombo(combo: string): string {
  const parts = combo.trim().toLowerCase().split('+').map((part) => part.trim()).filter(Boolean)
  if (parts.length === 0) return ''
  const modifiers = parts.slice(0, -1)
  if (!modifiers.every((part) => MODIFIERS.has(part))) return ''
  if (new Set(modifiers).size !== modifiers.length) return ''
  const key = parts[parts.length - 1]!
  if (!keyAllowed(key)) return ''
  const ordered = MODIFIER_ORDER.filter((part) => modifiers.includes(part))
  return [...ordered, key].join('+')
}

/** Canonical form of a global registry combo (`mod` resolved per platform) for chord comparison. */
function canonicalGlobalCombo(combo: string): string {
  const parts = combo.trim().toLowerCase().split('+').map((part) => {
    const trimmed = part.trim()
    if (trimmed === 'mod') return IS_MAC ? 'meta' : 'ctrl'
    if (trimmed === 'cmd') return 'meta'
    if (trimmed === 'esc') return 'escape'
    if (trimmed === ' ') return 'space'
    return trimmed
  }).filter(Boolean)
  if (parts.length === 0) return ''
  const modifiers = parts.slice(0, -1)
  if (!modifiers.every((part) => MODIFIERS.has(part)) || new Set(modifiers).size !== modifiers.length) return ''
  const key = parts[parts.length - 1]!
  return [...MODIFIER_ORDER.filter((part) => modifiers.includes(part)), key].join('+')
}

/** Find a non-music global hotkey occupying the given combo (hidden entries included). */
export function findGlobalShortcutConflict(combo: string, ignoreIds?: ReadonlySet<string>): string | null {
  const normalized = normalizeShortcutCombo(combo)
  if (!normalized) return null
  for (const entry of listRegisteredHotkeys()) {
    if (ignoreIds?.has(entry.id)) continue
    // Music's own registered hotkeys are checked against the music bindings map, never as external clashes.
    if (entry.id.startsWith('music-')) continue
    if (canonicalGlobalCombo(entry.combo) === normalized) return entry.id
  }
  return null
}

export function findShortcutConflict(
  bindings: MusicShortcutBindings,
  id: MusicShortcutId,
  combo: string,
  options?: { ignoreGlobalIds?: ReadonlySet<string> },
): string | null {
  const normalized = normalizeShortcutCombo(combo)
  if (!normalized) return null
  const musicConflict = MUSIC_SHORTCUT_IDS.find(
    (other) => other !== id && normalizeShortcutCombo(bindings[other]) === normalized,
  )
  if (musicConflict) return musicConflict
  return findGlobalShortcutConflict(normalized, options?.ignoreGlobalIds)
}

export function setMusicShortcutBinding(
  bindings: MusicShortcutBindings,
  id: MusicShortcutId,
  combo: string,
  options?: { ignoreGlobalIds?: ReadonlySet<string> },
): MusicShortcutUpdateResult {
  if (!combo.trim()) return { ok: false, reason: 'empty' }
  const rawKey = combo.trim().toLowerCase().split('+').map((part) => part.trim()).filter(Boolean).pop() ?? ''
  if (RESERVED_SHORTCUT_KEYS.has(rawKey)) return { ok: false, reason: 'reserved' }
  const normalized = normalizeShortcutCombo(combo)
  if (!normalized) return { ok: false, reason: 'invalid' }
  const conflict = findShortcutConflict(bindings, id, normalized, options)
  if (conflict) {
    if (MUSIC_SHORTCUT_IDS.includes(conflict as MusicShortcutId)) {
      return { ok: false, reason: 'conflict', conflictId: conflict as MusicShortcutId }
    }
    return { ok: false, reason: 'global_conflict' }
  }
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
    // Stored legacy Alt+Arrow navigation defaults and now-reserved keys fall back to safe defaults.
    if (candidate.trim().toLowerCase() === LEGACY_NAVIGATION_DEFAULTS[id]) continue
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
    // Unreadable or corrupted localStorage JSON falls back to defaults without breaking player startup.
    return { ...MUSIC_SHORTCUT_DEFAULTS }
  }
}

export function saveMusicShortcutBindings(bindings: MusicShortcutBindings, storage: Pick<Storage, 'setItem'> | null = typeof localStorage === 'undefined' ? null : localStorage): boolean {
  if (!storage) return false
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(sanitizeMusicShortcutBindings(bindings)))
    return true
  } catch {
    // Quota or privacy-mode write failures report false so the UI can show its save-failed message.
    return false
  }
}
