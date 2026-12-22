/**
 * Slice planning for `POST /api/todos/import-json`: the write order, the offset and limit a request
 * asks for, and the resolved map a caller echoes back from an earlier slice.
 */

import { ApiError } from '../lib/errors'
import { isValidId } from '../lib/id'

/**
 * How many rows one request writes when the caller names no `limit`.
 *
 * A row costs several D1 statements (about eight for a task carrying tags, steps and a reminder), so a
 * whole document of the ceiling cannot finish inside one Worker invocation. The route validates the
 * document whole and writes only this many rows; the caller walks it in slices until `nextOffset` is
 * `null`, the same contract the CSV door uses.
 */
export const DEFAULT_TODO_JSON_IMPORT_SLICE = 50

/** The most rows one request may write, so a slice stays inside one invocation's statement budget. */
export const MAX_TODO_JSON_IMPORT_SLICE = 100

/** The part of a parsed row the write order needs: where it sits in the document and what it waits on. */
export interface OrderedRow {
  index: number
  sourceId: string
  input: { parentId?: string | null }
  dependsOn: readonly string[]
}

/**
 * The order the pending rows are written in: a parent before its children, and a task before everything
 * that waits on it. Sorting dependencies first as well as parents is what lets a slice hand a later slice
 * every id it will need through `resolved`: a row's document references always point at rows that are
 * either in the same slice or already written. Cycles were rejected before this runs, and the visit
 * state still guards the walk so a defect there can never recurse forever.
 */
export function creationOrder(rows: readonly OrderedRow[], pending: ReadonlySet<number>): number[] {
  const bySource = new Map(rows.map((row) => [row.sourceId, row]))
  const byIndex = new Map(rows.map((row) => [row.index, row]))
  const state = new Map<number, 0 | 1 | 2>()
  const order: number[] = []
  const visit = (index: number): void => {
    if (!pending.has(index) || state.get(index) !== undefined) return
    state.set(index, 1)
    const row = byIndex.get(index)!
    const first: number[] = []
    const parent = row.input.parentId ? bySource.get(row.input.parentId) : undefined
    if (parent && pending.has(parent.index)) first.push(parent.index)
    for (const id of row.dependsOn) {
      const dependency = bySource.get(id)
      if (dependency && pending.has(dependency.index) && !first.includes(dependency.index)) first.push(dependency.index)
    }
    for (const prerequisite of first) visit(prerequisite)
    state.set(index, 2)
    order.push(index)
  }
  for (const row of rows) visit(row.index)
  return order
}

/** Where this request starts in the creation order. The first slice names nothing and gets zero. */
export function sliceOffset(value: string | undefined): number {
  if (value === undefined || value === '') return 0
  const offset = Number(value)
  if (!Number.isInteger(offset) || offset < 0) {
    throw ApiError.badRequest('offset must be a non-negative integer')
  }
  return offset
}

/** How many rows this request writes. A larger ask is trimmed to the ceiling rather than refused. */
export function sliceLimit(value: string | undefined): number {
  if (value === undefined || value === '') return DEFAULT_TODO_JSON_IMPORT_SLICE
  const limit = Number(value)
  if (!Number.isInteger(limit) || limit < 1) {
    throw ApiError.badRequest('limit must be a positive integer')
  }
  return Math.min(limit, MAX_TODO_JSON_IMPORT_SLICE)
}

/**
 * The source-to-task map an earlier slice's answer carried, echoed back in the document's `resolved`
 * field. Only ids the document actually names are kept, so a caller cannot grow the map past the
 * document, and a malformed entry is a 400 rather than a silent drop. A target is never trusted on its
 * own: the store checks ownership and liveness of every parent and dependency it is handed.
 */
export function resolvedTargets(document: Record<string, unknown>, tasks: readonly unknown[]): Map<string, string | null> {
  const carried = new Map<string, string | null>()
  const raw = document.resolved
  if (raw === undefined || raw === null) return carried
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw ApiError.badRequest('resolved must map source ids to task ids or null')
  }
  const sources = new Set<string>()
  for (const task of tasks) {
    if (!task || typeof task !== 'object' || Array.isArray(task)) continue
    const id = (task as Record<string, unknown>).id
    if (isValidId(id)) sources.add(id)
  }
  for (const [sourceId, targetId] of Object.entries(raw as Record<string, unknown>)) {
    if (!isValidId(sourceId)) throw ApiError.badRequest('resolved must map source ids to task ids or null')
    if (!sources.has(sourceId)) continue
    if (targetId === null) {
      carried.set(sourceId, null)
      continue
    }
    if (!isValidId(targetId)) throw ApiError.badRequest('resolved must map source ids to task ids or null')
    carried.set(sourceId, targetId)
  }
  return carried
}