import { readJsonPreference, writeJsonPreference } from './preferences'

const STORAGE_KEY = 'inkstone.development.database.mask-sensitive'

const SENSITIVE_NAME = /password|passwd|pwd|secret|token|api_?key|access_?key|private_?key|credential|card_?number|cvv|ssn/i

export const MASK_TEXT = '••••'

/** Column-name heuristic shared by the grid, exports and screenshots. */
export function isSensitiveColumn(name: string): boolean {
  return SENSITIVE_NAME.test(name)
}

export function maskValue(value: unknown): unknown {
  if (value === null || value === undefined) return value
  return MASK_TEXT
}

export function maskRows(columns: string[], rows: unknown[][]): unknown[][] {
  const sensitive = columns.map((column) => isSensitiveColumn(column))
  if (!sensitive.some(Boolean)) return rows
  return rows.map((row) => row.map((value, index) => (sensitive[index] ? maskValue(value) : value)))
}

export function readMaskPreference(): boolean {
  return readJsonPreference<boolean>(STORAGE_KEY, false)
}

export function writeMaskPreference(enabled: boolean): void {
  writeJsonPreference(STORAGE_KEY, enabled)
}
