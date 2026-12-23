import { useSession } from '../../../store/session'

export const PREFERENCE_CHANGE_EVENT = 'inkstone:development-database:preference-change'

function notifyPreferenceChange(key: string): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent<string>(PREFERENCE_CHANGE_EVENT, { detail: key }))
}

export function preferenceStorageKey(key: string): string {
  const userId = useSession.getState().user?.id
  return userId ? `user:${userId}:${key}` : key
}

export function readTextPreference(key: string): string | null {
  if (typeof localStorage === 'undefined') return null
  try {
    return localStorage.getItem(preferenceStorageKey(key))
  } catch (error) {
    console.warn('[inkstone] Development database preference could not be read:', key, error)
    return null
  }
}

export function writeTextPreference(key: string, value: string): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(preferenceStorageKey(key), value)
    notifyPreferenceChange(key)
  } catch (error) {
    console.warn('[inkstone] Development database preference could not be saved:', key, error)
  }
}

export function removePreference(key: string): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.removeItem(preferenceStorageKey(key))
    notifyPreferenceChange(key)
  } catch (error) {
    console.warn('[inkstone] Development database preference could not be removed:', key, error)
  }
}

export function readJsonPreference<T>(key: string, fallback: T): T {
  const raw = readTextPreference(key)
  if (!raw) return fallback
  try {
    return JSON.parse(raw) as T
  } catch (error) {
    console.warn('[inkstone] Development database preference is invalid:', key, error)
    return fallback
  }
}

export function writeJsonPreference(key: string, value: unknown): void {
  writeTextPreference(key, JSON.stringify(value))
}
