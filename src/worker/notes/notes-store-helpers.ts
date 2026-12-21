/** NotesStore 内部共享的辅助函数与常量。 */
import { LIMITS } from '@shared/constants'

export const SNAPSHOT_INTERVAL_MS = LIMITS.versionSnapshotIntervalMs

export function sameTagSet(left: string[], right: string[]): boolean {
  if (left.length !== right.length) return false
  const set = new Set(left)
  return right.every((name) => set.has(name))
}
