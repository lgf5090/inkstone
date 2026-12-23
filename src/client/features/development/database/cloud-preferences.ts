import { useEffect } from 'react'
import { MAX_DATABASE_PREFERENCES, MAX_DATABASE_PREFERENCES_BYTES, MAX_DATABASE_PREFERENCE_VALUE_BYTES } from '@shared/development/database/types'
import { getDatabasePreferences, saveDatabasePreferences } from './api'
import { PREFERENCE_CHANGE_EVENT, writeTextPreference } from './preferences'
import { useSession } from '../../../store/session'

const SYNC_KEY_PREFIX = 'inkstone.development.database.'
const SYNC_PREFIXES = [
  'inkstone.development.database.connection-metadata.v1',
  'inkstone.development.database.layout',
  'inkstone.development.database.table-view.',
  'inkstone.development.database.diagram.v1.',
  'inkstone.development.database.grid.',
  'inkstone.development.database.taskTemplates',
  'inkstone.development.database.task-templates',
  'inkstone.development.database.mask-rules',
]
const PUSH_DEBOUNCE_MS = 1_200
const textEncoder = new TextEncoder()

export const PREFERENCE_SYNC_APPLIED_EVENT = 'inkstone:development-database:preference-sync-applied'

let applyingRemote = false

function utf8Bytes(value: string): number {
  return textEncoder.encode(value).byteLength
}

export function isSyncablePreferenceKey(key: string): boolean {
  if (!key.startsWith(SYNC_KEY_PREFIX) || key.length > 200) return false
  return SYNC_PREFIXES.some((prefix) => key === prefix || key.startsWith(prefix))
}

export function collectLocalPreferences(): Record<string, string> {
  if (typeof localStorage === 'undefined') return {}
  const userId = useSession.getState().user?.id
  if (!userId) return {}
  const storagePrefix = `user:${userId}:`
  const preferences: Record<string, string> = {}
  let count = 0
  let totalBytes = 0
  for (let index = 0; index < localStorage.length; index += 1) {
    const storageKey = localStorage.key(index)
    if (!storageKey?.startsWith(storagePrefix)) continue
    const key = storageKey.slice(storagePrefix.length)
    if (!isSyncablePreferenceKey(key)) continue
    const value = localStorage.getItem(storageKey)
    if (value === null || value.length > MAX_DATABASE_PREFERENCE_VALUE_BYTES) continue
    if (utf8Bytes(value) > MAX_DATABASE_PREFERENCE_VALUE_BYTES) continue
    if (count >= MAX_DATABASE_PREFERENCES) break
    totalBytes += utf8Bytes(key) + utf8Bytes(value)
    if (totalBytes > MAX_DATABASE_PREFERENCES_BYTES) break
    preferences[key] = value
    count += 1
  }
  return preferences
}

export function applyServerPreferences(input: Record<string, string>): void {
  if (typeof localStorage === 'undefined') return
  const userId = useSession.getState().user?.id
  if (!userId) return
  const storagePrefix = `user:${userId}:`
  const next: Record<string, string> = {}
  for (const [key, value] of Object.entries(input)) {
    if (!isSyncablePreferenceKey(key) || typeof value !== 'string') continue
    if (utf8Bytes(value) > MAX_DATABASE_PREFERENCE_VALUE_BYTES) continue
    next[key] = value
  }
  const existing: string[] = []
  for (let index = 0; index < localStorage.length; index += 1) {
    const storageKey = localStorage.key(index)
    if (!storageKey?.startsWith(storagePrefix)) continue
    if (isSyncablePreferenceKey(storageKey.slice(storagePrefix.length))) existing.push(storageKey)
  }
  applyingRemote = true
  try {
    for (const storageKey of existing) localStorage.removeItem(storageKey)
    for (const [key, value] of Object.entries(next)) writeTextPreference(key, value)
  } finally {
    applyingRemote = false
  }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(PREFERENCE_SYNC_APPLIED_EVENT))
}

export function useCloudPreferencesSync(): void {
  const userId = useSession((state) => state.user?.id)

  useEffect(() => {
    if (!userId || typeof window === 'undefined') return
    let cancelled = false
    let timer: number | null = null
    let lastSaved = ''

    const push = async (): Promise<void> => {
      const preferences = collectLocalPreferences()
      const serialized = JSON.stringify(preferences)
      if (serialized === lastSaved) return
      try {
        const saved = await saveDatabasePreferences(preferences)
        if (!cancelled) lastSaved = serialized
        if (saved.revision <= 0) console.warn('[inkstone] Development database preferences were not persisted')
      } catch (error) {
        console.warn('[inkstone] Development database preferences could not be synced:', error)
      }
    }

    const schedulePush = (): void => {
      if (applyingRemote || cancelled) return
      if (timer !== null) window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        timer = null
        void push()
      }, PUSH_DEBOUNCE_MS)
    }

    const onStorage = (event: StorageEvent): void => {
      if (!event.key?.includes(SYNC_KEY_PREFIX) && event.key !== null) return
      schedulePush()
    }

    window.addEventListener(PREFERENCE_CHANGE_EVENT, schedulePush)
    window.addEventListener('storage', onStorage)

    const load = async (): Promise<void> => {
      try {
        const remote = await getDatabasePreferences()
        if (cancelled) return
        const entries = Object.entries(remote.preferences).filter(([key]) => isSyncablePreferenceKey(key))
        if (entries.length > 0) {
          applyServerPreferences(Object.fromEntries(entries))
          lastSaved = JSON.stringify(collectLocalPreferences())
          return
        }
        await push()
      } catch (error) {
        console.warn('[inkstone] Development database preferences could not be loaded:', error)
      }
    }
    void load()

    return () => {
      cancelled = true
      if (timer !== null) window.clearTimeout(timer)
      window.removeEventListener(PREFERENCE_CHANGE_EVENT, schedulePush)
      window.removeEventListener('storage', onStorage)
    }
  }, [userId])
}