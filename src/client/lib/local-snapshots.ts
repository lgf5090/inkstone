/** Device-local note snapshots stored in a dedicated IndexedDB store, never synced or available to another account. */
import { clear, createStore, del, set } from 'idb-keyval'
import {
  NOTE_LOCAL_SNAPSHOT_INTERVAL_MINUTES_MAX,
  NOTE_LOCAL_SNAPSHOT_INTERVAL_MINUTES_MIN,
  NOTE_LOCAL_SNAPSHOT_RETENTION_DAYS_MAX,
  NOTE_LOCAL_SNAPSHOT_RETENTION_DAYS_MIN,
} from '@shared/constants-notes'
import { dbState, entries, userScopedKey } from './db-storage'

const SNAPSHOT_DATABASE = 'inkstone-local-snapshots-v1'
const SNAPSHOT_STORE = 'snapshots'
const snapshotStore = createStore(SNAPSHOT_DATABASE, SNAPSHOT_STORE)
const DAY_MS = 86_400_000

export interface LocalNoteSnapshot {
  noteId: string
  userId: string
  title: string
  content: string
  timestamp: number
  hash: string
}

function snapshotPrefix(noteId: string, userId: string): string {
  return userScopedKey(`snap:${noteId}:`, userId)
}

function snapshotKey(noteId: string, timestamp: number, userId: string): string {
  return `${snapshotPrefix(noteId, userId)}${timestamp}`
}

function contentHash(content: string): string {
  let hash = 2166136261
  for (let index = 0; index < content.length; index++) {
    hash ^= content.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return `${(hash >>> 0).toString(36)}:${content.length}`
}

function clampSetting(value: number, min: number, max: number, fallback: number): number {
  const rounded = Math.trunc(value)
  return Number.isFinite(rounded) ? Math.min(max, Math.max(min, rounded)) : fallback
}

function isSnapshot(value: unknown, noteId: string, userId: string): value is LocalNoteSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const candidate = value as Partial<LocalNoteSnapshot>
  return candidate.noteId === noteId
    && candidate.userId === userId
    && typeof candidate.title === 'string'
    && typeof candidate.content === 'string'
    && typeof candidate.hash === 'string'
    && typeof candidate.timestamp === 'number'
    && Number.isFinite(candidate.timestamp)
}

async function readStore(): Promise<Array<[string, unknown]>> {
  if (!entries) return []
  try {
    const rows = await entries<IDBValidKey, unknown>(snapshotStore)
    return rows.filter((entry): entry is [string, unknown] => typeof entry[0] === 'string')
  } catch (error) {
    // A browser that refuses IndexedDB simply has no local recovery copies.
    console.warn('[inkstone] local snapshots could not be read:', error)
    return []
  }
}

async function snapshotsForNote(noteId: string, userId: string): Promise<LocalNoteSnapshot[]> {
  const prefix = snapshotPrefix(noteId, userId)
  const rows = await readStore()
  const snapshots: LocalNoteSnapshot[] = []
  for (const [key, value] of rows) {
    if (typeof key !== 'string' || !key.startsWith(prefix)) continue
    if (isSnapshot(value, noteId, userId)) snapshots.push(value)
  }
  return snapshots.sort((left, right) => right.timestamp - left.timestamp)
}

export async function listLocalSnapshots(
  noteId: string,
  retentionDays: number,
  now = Date.now(),
  userId = dbState.activeUserId,
): Promise<LocalNoteSnapshot[]> {
  if (!userId) return []
  const days = clampSetting(retentionDays, NOTE_LOCAL_SNAPSHOT_RETENTION_DAYS_MIN, NOTE_LOCAL_SNAPSHOT_RETENTION_DAYS_MAX, 7)
  const cutoff = now - days * DAY_MS
  return (await snapshotsForNote(noteId, userId)).filter((snapshot) => snapshot.timestamp >= cutoff)
}

export interface CaptureLocalSnapshotInput {
  noteId: string
  title: string
  content: string
  encrypted: boolean
  intervalMinutes: number
  retentionDays: number
  now?: number
  force?: boolean
  userId?: string | null
}

export async function captureLocalSnapshot(input: CaptureLocalSnapshotInput): Promise<boolean> {
  const userId = input.userId === undefined ? dbState.activeUserId : input.userId
  if (!userId || input.encrypted) return false
  const now = input.now ?? Date.now()
  const intervalMinutes = clampSetting(
    input.intervalMinutes,
    NOTE_LOCAL_SNAPSHOT_INTERVAL_MINUTES_MIN,
    NOTE_LOCAL_SNAPSHOT_INTERVAL_MINUTES_MAX,
    5,
  )
  const retentionDays = clampSetting(
    input.retentionDays,
    NOTE_LOCAL_SNAPSHOT_RETENTION_DAYS_MIN,
    NOTE_LOCAL_SNAPSHOT_RETENTION_DAYS_MAX,
    7,
  )
  try {
    const existing = await snapshotsForNote(input.noteId, userId)
    const cutoff = now - retentionDays * DAY_MS
    for (const snapshot of existing) {
      if (snapshot.timestamp < cutoff) {
        await del(snapshotKey(input.noteId, snapshot.timestamp, userId), snapshotStore)
      }
    }
    const latest = existing.find((snapshot) => snapshot.timestamp >= cutoff)
    const hash = contentHash(input.content)
    if (!input.force && latest && (latest.hash === hash || now - latest.timestamp < intervalMinutes * 60_000)) {
      return false
    }
    const timestamp = latest && now <= latest.timestamp ? latest.timestamp + 1 : now
    const snapshot: LocalNoteSnapshot = {
      noteId: input.noteId,
      userId,
      title: input.title,
      content: input.content,
      timestamp,
      hash,
    }
    await set(snapshotKey(input.noteId, timestamp, userId), snapshot, snapshotStore)
    return true
  } catch (error) {
    // Snapshots are a best-effort recovery aid; a storage failure must never block the edit itself.
    console.warn('[inkstone] local snapshot capture failed:', error)
    return false
  }
}

export async function deleteLocalSnapshots(noteId: string, userId = dbState.activeUserId): Promise<void> {
  if (!userId) return
  try {
    for (const snapshot of await snapshotsForNote(noteId, userId)) {
      await del(snapshotKey(noteId, snapshot.timestamp, userId), snapshotStore)
    }
  } catch (error) {
    // Deleting recovery copies is best-effort; retention still hides them once expired.
    console.warn('[inkstone] local snapshot deletion failed:', error)
  }
}

export async function clearLocalSnapshots(): Promise<void> {
  try {
    await clear(snapshotStore)
  } catch (error) {
    // Logout must complete even when the browser refuses to clear the snapshot store.
    console.warn('[inkstone] local snapshot clear failed:', error)
  }
}

export { contentHash as localSnapshotHash }