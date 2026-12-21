/** Shared types and helpers for the navigation store. */
import { type NavCategoryKind } from '@shared/nav/model'
export interface NavCategoryInput {
  id?: string
  name: string
  icon: string
  parentId: string | null
  passwordHash: string | null
  useDefaultPassword: boolean
  sortOrder?: number
  kind?: NavCategoryKind
}

export interface NavLinkInput {
  id?: string
  title: string
  url: string
  icon: string | null
  description: string | null
  categoryId: string
  tags?: string[]
  pinned: boolean
}

export interface NavLinkPatch {
  title?: string
  url?: string
  icon?: string | null
  description?: string | null
  categoryId?: string
  tags?: string[]
  pinned?: boolean
}

/**
 * Statements per `db.batch()` call.
 *
 * D1 bounds how much one batch may carry, and this repo cannot see that bound from its tests: the
 * node:sqlite double happily accepts a batch of any size, so an unbounded `batch()` stays green here and
 * fails in the field. Every write path whose length follows the user's data chunks through this number —
 * including the ones that already look safe at a few dozen bookmarks.
 */
export const MAX_BATCH_STATEMENTS = 50

export function inChunks<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = []
  for (let index = 0; index < items.length; index += size) chunks.push(items.slice(index, index + size))
  return chunks
}

/** Two requests naming the same id is a conflict the reader can be told about, not a database fault. */
export function isConstraintFailure(error: unknown): boolean {
  return error instanceof Error && /UNIQUE constraint failed|SQLITE_CONSTRAINT/i.test(error.message)
}

export function sameSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  const set = new Set(a)
  return b.every((id) => set.has(id)) && new Set(b).size === b.length
}

export function safeJson(value: string, context: string): unknown {
  try {
    return JSON.parse(value)
  } catch {
    // Without this line a damaged row and an unset one look identical from the outside: the reader finds
    // their preferences quietly back at their defaults with no way to tell which happened.
    console.warn(`[inkstone] Navigation ${context} is not valid JSON; falling back to defaults`)
    return null
  }
}
