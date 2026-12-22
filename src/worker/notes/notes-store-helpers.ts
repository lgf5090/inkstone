/** Shared helper functions and constants for NotesStore internals. */
import { LIMITS } from '@shared/constants'

export const SNAPSHOT_INTERVAL_MS = LIMITS.versionSnapshotIntervalMs

export function sameTagSet(left: string[], right: string[]): boolean {
  if (left.length !== right.length) return false
  const set = new Set(left)
  return right.every((name) => set.has(name))
}
