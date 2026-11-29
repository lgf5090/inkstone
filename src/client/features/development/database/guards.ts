import { readJsonPreference, writeJsonPreference } from './preferences'

export interface ConnectionGuard {
  readOnly: boolean
  production: boolean
}

export const DEFAULT_GUARD: ConnectionGuard = { readOnly: false, production: false }

const STORAGE_KEY = 'inkstone.development.database.guards'

export function loadGuards(): Record<string, ConnectionGuard> {
  const parsed = readJsonPreference<Record<string, Partial<ConnectionGuard>>>(STORAGE_KEY, {})
  const out: Record<string, ConnectionGuard> = {}
  for (const [key, value] of Object.entries(parsed)) {
    if (!value || typeof value !== 'object') continue
    if (typeof value.readOnly !== 'boolean' && typeof value.production !== 'boolean') continue
    out[key] = {
      readOnly: value.readOnly === true,
      production: value.production === true,
    }
  }
  return out
}

export function saveGuards(guards: Record<string, ConnectionGuard>): void {
  writeJsonPreference(STORAGE_KEY, guards)
}
