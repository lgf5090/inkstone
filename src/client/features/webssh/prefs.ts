/**
 * Terminal preferences live in localStorage beside the reader, like the editor's own font size: they
 * are a property of this browser, not of an account, and nothing here is secret.
 */
export type TerminalThemeId = 'follow' | 'dark' | 'light'

export interface TerminalSettings {
  theme: TerminalThemeId
  fontSize: number
  /** xterm's accessibility tree; kept on by default and switchable for high-rate TUI output. */
  screenReaderMode: boolean
}

export const TERMINAL_SETTINGS_STORAGE_KEY = 'inkstone.webssh.terminal'
export const SFTP_DIRECTORY_STORAGE_KEY = 'inkstone.webssh.sftp.directories'
export const TERMINAL_FONT_SIZE_MIN = 11
export const TERMINAL_FONT_SIZE_MAX = 22
export const TERMINAL_FONT_SIZE_DEFAULT = 14

export const DEFAULT_TERMINAL_SETTINGS: TerminalSettings = {
  theme: 'follow',
  fontSize: TERMINAL_FONT_SIZE_DEFAULT,
  screenReaderMode: true,
}

const THEME_IDS: readonly TerminalThemeId[] = ['follow', 'dark', 'light']

function clampFontSize(value: number): number {
  return Math.min(TERMINAL_FONT_SIZE_MAX, Math.max(TERMINAL_FONT_SIZE_MIN, Math.round(value)))
}

function parseTerminalSettingsValue(raw: string): TerminalSettings | null {
  try {
    const parsed = JSON.parse(raw) as { theme?: unknown; fontSize?: unknown; screenReaderMode?: unknown }
    const theme = THEME_IDS.includes(parsed.theme as TerminalThemeId)
      ? (parsed.theme as TerminalThemeId)
      : DEFAULT_TERMINAL_SETTINGS.theme
    const fontSize = typeof parsed.fontSize === 'number' && Number.isFinite(parsed.fontSize)
      ? clampFontSize(parsed.fontSize)
      : DEFAULT_TERMINAL_SETTINGS.fontSize
    const screenReaderMode = typeof parsed.screenReaderMode === 'boolean'
      ? parsed.screenReaderMode
      : DEFAULT_TERMINAL_SETTINGS.screenReaderMode
    return { theme, fontSize, screenReaderMode }
  } catch {
    return null
  }
}

/** Tolerates a missing, truncated or hand-edited value; every rejected field falls back on its own. */
export function parseTerminalSettings(raw: string | null | undefined): TerminalSettings {
  if (!raw) return { ...DEFAULT_TERMINAL_SETTINGS }
  return parseTerminalSettingsValue(raw) ?? { ...DEFAULT_TERMINAL_SETTINGS }
}

export interface TerminalSettingsLoad {
  settings: TerminalSettings
  canPersist: boolean
}

/** A failed read must not be followed by a write that replaces the reader's stored value with defaults. */
export function loadTerminalSettingsWithStatus(): TerminalSettingsLoad {
  if (typeof localStorage === 'undefined') {
    return { settings: { ...DEFAULT_TERMINAL_SETTINGS }, canPersist: false }
  }
  try {
    const raw = localStorage.getItem(TERMINAL_SETTINGS_STORAGE_KEY)
    if (raw === null) return { settings: { ...DEFAULT_TERMINAL_SETTINGS }, canPersist: true }
    const settings = parseTerminalSettingsValue(raw)
    return settings
      ? { settings, canPersist: true }
      : { settings: { ...DEFAULT_TERMINAL_SETTINGS }, canPersist: false }
  } catch (error) {
    console.warn('[inkstone] WebSSH terminal settings could not be read:', error)
    return { settings: { ...DEFAULT_TERMINAL_SETTINGS }, canPersist: false }
  }
}

export function loadTerminalSettings(): TerminalSettings {
  return loadTerminalSettingsWithStatus().settings
}

export function saveTerminalSettings(settings: TerminalSettings): boolean {
  if (typeof localStorage === 'undefined') return false
  try {
    localStorage.setItem(TERMINAL_SETTINGS_STORAGE_KEY, JSON.stringify(settings))
    return true
  } catch (error) {
    console.warn('[inkstone] WebSSH terminal settings could not be saved:', error)
    return false
  }
}

export function loadSftpDirectory(hostId: string): string | null {
  if (typeof localStorage === 'undefined') return null
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(SFTP_DIRECTORY_STORAGE_KEY) ?? '{}')
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const value = (parsed as Record<string, unknown>)[hostId]
    return typeof value === 'string' && value.startsWith('/') ? value : null
  } catch {
    return null
  }
}

export function saveSftpDirectory(hostId: string, path: string): void {
  if (typeof localStorage === 'undefined' || !path.startsWith('/')) return
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(SFTP_DIRECTORY_STORAGE_KEY) ?? '{}')
    const current = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {}
    localStorage.setItem(SFTP_DIRECTORY_STORAGE_KEY, JSON.stringify({ ...current, [hostId]: path }))
  } catch {
    localStorage.removeItem(SFTP_DIRECTORY_STORAGE_KEY)
  }
}
