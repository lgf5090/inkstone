import { DEFAULT_TEXTCALC_SETTINGS, type TextCalcSettings } from './engine'
import { textCalcStorageKey } from '../lib/local-cache'

const LEGACY_KEYS = ['document', 'settings', 'history'] as const

function read(name: 'document' | 'settings' | 'history'): string | null {
  try {
    return localStorage.getItem(textCalcStorageKey(name))
  } catch {
    // A private window can refuse storage; the in-memory document still works for this visit.
    return null
  }
}

function write(name: 'document' | 'settings' | 'history', value: string): void {
  try {
    localStorage.setItem(textCalcStorageKey(name), value)
  } catch {
    // Best effort persistence; the current document stays authoritative.
  }
}

export function removeLegacyTextCalcKeys(): void {
  try {
    for (const name of LEGACY_KEYS) localStorage.removeItem(`inkstone.tools.textcalc.${name}`)
  } catch { /* Removing legacy textcalc keys is best-effort; unavailable storage is ignored. */ }
}

export const TEXTCALC_HISTORY_LIMIT = 30

export interface TextCalcHistoryEntry {
  id: string
  at: number
  text: string
  summary: string
  lines: number
}

export function loadDocument(): string {
  return read('document') ?? ''
}

export function saveDocument(text: string): void {
  write('document', text)
}

export function loadSettings(): TextCalcSettings {
  const raw = read('settings')
  if (!raw) return { ...DEFAULT_TEXTCALC_SETTINGS }
  try {
    const parsed = JSON.parse(raw) as Partial<TextCalcSettings>
    return {
      angleMode: parsed.angleMode === 'deg' ? 'deg' : 'rad',
      precision: typeof parsed.precision === 'number' && parsed.precision >= 2 && parsed.precision <= 14
        ? Math.round(parsed.precision)
        : DEFAULT_TEXTCALC_SETTINGS.precision,
      thousands: parsed.thousands !== false,
      bases: parsed.bases !== false,
    }
  } catch {
    return { ...DEFAULT_TEXTCALC_SETTINGS }
  }
}

export function saveSettings(settings: TextCalcSettings): void {
  write('settings', JSON.stringify(settings))
}

export function loadHistory(): TextCalcHistoryEntry[] {
  const raw = read('history')
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as TextCalcHistoryEntry[]
    if (!Array.isArray(parsed)) return []
    return parsed.filter((entry) => (
      typeof entry?.id === 'string' &&
      typeof entry?.at === 'number' &&
      typeof entry?.text === 'string' &&
      typeof entry?.summary === 'string' &&
      typeof entry?.lines === 'number'
    )).slice(0, TEXTCALC_HISTORY_LIMIT)
  } catch {
    return []
  }
}

export function saveHistory(history: TextCalcHistoryEntry[]): void {
  write('history', JSON.stringify(history.slice(0, TEXTCALC_HISTORY_LIMIT)))
}

export function newHistoryEntry(text: string, summary: string): TextCalcHistoryEntry {
  const lines = text.length === 0 ? 0 : text.split(/\r?\n/).length
  return {
    id: `tc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    at: Date.now(),
    text,
    summary,
    lines,
  }
}