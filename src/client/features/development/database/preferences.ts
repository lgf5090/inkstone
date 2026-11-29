export function readTextPreference(key: string): string | null {
  if (typeof localStorage === 'undefined') return null
  try {
    return localStorage.getItem(key)
  } catch (error) {
    console.warn('[inkstone] Development database preference could not be read:', key, error)
    return null
  }
}

export function writeTextPreference(key: string, value: string): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(key, value)
  } catch (error) {
    console.warn('[inkstone] Development database preference could not be saved:', key, error)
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
