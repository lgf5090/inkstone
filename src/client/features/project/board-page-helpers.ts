

import type { ProjectCard, ProjectView, ProjectViewPatch } from '@shared/project/model'

import { t } from '../../lib/i18n'

import { ApiError } from '../../lib/api'

export type Status = 'loading' | 'ready' | 'error' | 'notfound'

export function isOfflineReadFailure(reason: unknown): boolean {
  if (reason instanceof ApiError && (reason.status === 401 || reason.status === 403 || reason.status === 404)) return false
  return (typeof navigator !== 'undefined' && !navigator.onLine)
    || (reason instanceof ApiError && (reason.isOffline || reason.status === 429 || reason.status >= 500))
}

export function formatActivityValue(value: unknown): string {
  if (value === undefined) return '—'
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return text.length > 120 ? `${text.slice(0, 120)}…` : text
}

export const ACTIVITY_VERB: Record<string, Parameters<typeof t>[0]> = {
  post: 'project.dashboard.act_created',
  patch: 'project.dashboard.act_updated',
  delete: 'project.dashboard.act_deleted',
  reminder: 'project.dashboard.act_reminder',
}

export function viewPatchSnapshot(view: ProjectView): ProjectViewPatch {
  return { title: view.title, viewType: view.viewType, fields: view.fields, position: view.position }
}

export function cardPatchSnapshot(card: ProjectCard, valuePatch?: Record<string, unknown>): Record<string, unknown> {
  const values: Record<string, string | null> = { ...card.values }
  const touched = valuePatch?.values
  if (touched && typeof touched === 'object') {
    for (const propertyId of Object.keys(touched)) if (!(propertyId in values)) values[propertyId] = null
  }
  return {
    title: card.title,
    values,
    icon: card.icon,
    parentId: card.parentId,
    contentOrder: card.contentOrder,
    recurrence: card.recurrence ?? null,
  }
}

