/** Pure normalizers and workspace-note helpers for the UI store. */
import { LIMITS } from '@shared/constants'
import { truncateText } from '@shared/text-utils'
import { tagKey } from '@shared/markdown-utils'
import { isDateKey } from '../lib/time'
import type { DateRangeFilter } from '@shared/types'
import type { UiState, WorkspacePane } from './ui-types'

export function validDateFilter(value: DateRangeFilter | null): DateRangeFilter | null {
  if (!value || !isDateKey(value.start) || !isDateKey(value.end))
    return null
  return value.start <= value.end ? { start: value.start, end: value.end } : { start: value.end, end: value.start }
}
export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

export function isRatioPoint(value: unknown): value is { x: number; y: number } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const point = value as Record<string, unknown>
  return isFiniteNumber(point.x) && isFiniteNumber(point.y)
}

export function tagFilter(value: readonly unknown[]): string[] {
  const names = value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => truncateText(item.trim(), LIMITS.tagNameMaxLength))
    .filter(Boolean)
  return uniqueStrings(names, LIMITS.tagFilterMax)
}

// Tag identity is tagKey-folded everywhere else (facets, subtree matching, the worker's
// `COLLATE NOCASE`), so a filter list has to compare names the same way: a width- or
// case-variant would otherwise occupy two slots that match exactly the same notes.
export function hasTag(list: readonly string[], name: string): boolean {
  const key = tagKey(name)
  return list.some((item) => tagKey(item) === key)
}

export function dropTag(list: readonly string[], name: string): string[] {
  const key = tagKey(name)
  return list.filter((item) => tagKey(item) !== key)
}

export function isChoice(value: unknown, choices: readonly string[]): value is string {
  return typeof value === 'string' && choices.includes(value)
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

export function uniqueStrings(value: unknown[], limit: number): string[] {
  return [...new Set(value.filter((item): item is string => typeof item === 'string'))]
    .slice(0, limit)
    .map((item) => item.slice(0, 128))
}

export function activatedNoteFields(state: UiState, id: string | null, pane: WorkspacePane, revealOnMobile = true): Partial<UiState> {
  return {
    activeNoteId: id,
    activeWorkspacePane: pane,
    selectedIds: id ? [id] : [],
    recentNoteIds: id
      ? [id, ...state.recentNoteIds.filter((recentId) => recentId !== id)].slice(0, 24)
      : state.recentNoteIds,
    mobilePane: id && revealOnMobile ? 'preview' : state.mobilePane,
  }
}
