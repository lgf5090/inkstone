import { readJsonPreference, writeJsonPreference } from './preferences'
import type { StudioTabKind } from './types'

const STORAGE_PREFIX = 'inkstone.development.database.session.'
const MAX_TABS = 20
const MAX_TABLE_CHARS = 512
const MAX_SQL_CHARS = 20_000

const TAB_KINDS: readonly StudioTabKind[] = ['query', 'data', 'schema', 'tools', 'erd']

export interface StoredStudioTab {
  kind: StudioTabKind
  table?: string
  sql?: string
}

export interface StoredStudioSession {
  tabs: StoredStudioTab[]
  activeIndex: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Restores the tab strip of a connection; an unreadable or invalid entry simply means no session. */
export function loadStudioSession(key: string): StoredStudioSession | null {
  const parsed = readJsonPreference<unknown>(`${STORAGE_PREFIX}${key}`, null)
  if (!isRecord(parsed) || !Array.isArray(parsed.tabs)) return null
  const tabs: StoredStudioTab[] = []
  for (const entry of parsed.tabs.slice(0, MAX_TABS)) {
    if (!isRecord(entry)) continue
    const kind = TAB_KINDS.find((candidate) => candidate === entry.kind)
    if (!kind) continue
    const table = typeof entry.table === 'string' && entry.table.length <= MAX_TABLE_CHARS ? entry.table : undefined
    const sql = typeof entry.sql === 'string' ? entry.sql.slice(0, MAX_SQL_CHARS) : undefined
    if ((kind === 'data' || kind === 'schema') && !table) continue
    tabs.push({ kind, ...(table ? { table } : {}), ...(sql ? { sql } : {}) })
  }
  if (tabs.length === 0) return null
  const activeIndex = typeof parsed.activeIndex === 'number' && Number.isFinite(parsed.activeIndex)
    ? Math.min(Math.max(0, Math.trunc(parsed.activeIndex)), tabs.length - 1)
    : 0
  return { tabs, activeIndex }
}

export function saveStudioSession(key: string, session: StoredStudioSession): void {
  writeJsonPreference(`${STORAGE_PREFIX}${key}`, {
    tabs: session.tabs.slice(0, MAX_TABS),
    activeIndex: session.activeIndex,
  })
}

export function clearStudioSession(key: string): void {
  try {
    localStorage.removeItem(`${STORAGE_PREFIX}${key}`)
  } catch (error) {
    console.warn('[inkstone] Development database session could not be removed', key, error)
  }
}
