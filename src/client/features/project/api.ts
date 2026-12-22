/** The client half of `/api/project`: one typed function per route, no fetch calls elsewhere. */
import { CLIENT_HEADER } from '@shared/constants'
import type { SearchResponse } from '@shared/types'
import { ApiError, request as baseRequest, type RequestOptions } from '../../lib/api'
import { t } from '../../lib/i18n'
import { randomLocalId } from '../../lib/random-id'
import { enqueueProjectWrite } from './offline-outbox'
import type {
  ProjectActivityEntry,
  ProjectAttachment,
  ProjectBoard,
  ProjectBoardBundle,
  ProjectBoardPatch,
  ProjectBoardMember,
  ProjectBoardSummary,
  ProjectCard,
  ProjectCardLink,
  ProjectCardMarks,
  ProjectCardNoteLink,
  ProjectNoteCardLink,
  ProjectCalendarLink,
  ProjectIntegration,
  ProjectExternalLink,
  ProjectCardVersion,
  ProjectCardVersionDetail,
  ProjectGuestOpenResponse,
  ProjectMyTask,
  ProjectTimeEntry,
  ProjectCategory,
  ProjectCategoryBoard,
  ProjectComment,
  ProjectContent,
  ProjectPeople,
  ProjectProperty,
  ProjectIntakeConfig,
  ProjectRole,
  ProjectShare,
  ProjectSubscription,
  ProjectView,
  ProjectViewPatch,
  ProjectViewType,
  ProjectWorkloadReport,
} from '@shared/project/model'
import type { ProjectContentCreateInput, ProjectContentPatchInput, ProjectIntegrationCreateInput } from '@shared/project/validation'
import type { ProjectRelationOption } from '@shared/project/relation'
import type { ProjectAutomation, ProjectAutomationAction, ProjectAutomationCondition, ProjectAutomationTrigger } from '@shared/project/automation'
import type { ProjectSprint, ProjectSprintBurndown, ProjectSprintStatus } from '@shared/project/stats'
import type { ProjectBoardCreateInput, ProjectCardCreateInput } from '@shared/project/validation'

/**
 * Every request in this module passes through one door, so an edit made without a network is kept in
 * the outbox instead of being lost. Reads, uploads and the anonymous share reader are excluded: the
 * first two have nothing to replay, and the third is a POST that reads rather than writes.
 */
async function request<T>(path: string, options: RequestOptions & { idempotent?: boolean } = {}): Promise<T> {
  const { idempotent = true, ...requestOptions } = options
  const method = (requestOptions.method ?? 'GET').toUpperCase()
  const queueable = idempotent && method !== 'GET' && method !== 'HEAD' && requestOptions.formData === undefined
    && !path.includes('/public/')
  const writeId = queueable ? randomLocalId('pw') : undefined
  try {
    return await baseRequest<T>(path, writeId ? { ...requestOptions, idempotencyKey: writeId } : requestOptions)
  } catch (error) {
    if (queueable && error instanceof ApiError && (error.isOffline || error.status === 429 || error.status >= 500)) {
      let queued = false
      try {
        await enqueueProjectWrite(path, method, requestOptions.body, writeId)
        queued = true
      } catch (cause) {
        console.warn('[inkstone] project offline queue enqueue failed:', cause)
      }
      if (queued) throw new Error(t('project.offline.queued'))
    }
    throw error
  }
}

export async function fetchProjectBoards(signal?: AbortSignal): Promise<ProjectBoardSummary[]> {
  const body = await request<{ boards: ProjectBoardSummary[] }>('/api/project/boards', { signal })
  return body.boards
}

export async function fetchMyProjectTasks(signal?: AbortSignal): Promise<ProjectMyTask[]> {
  const body = await request<{ tasks: ProjectMyTask[] }>('/api/project/my-tasks', { signal })
  return body.tasks
}

export async function fetchProjectWorkload(from: number, to: number, signal?: AbortSignal): Promise<ProjectWorkloadReport> {
  return request<ProjectWorkloadReport>(`/api/project/workload?from=${from}&to=${to}`, { signal })
}

export async function fetchCardTime(cardId: string, signal?: AbortSignal): Promise<ProjectTimeEntry[]> {
  const body = await request<{ entries: ProjectTimeEntry[] }>(`/api/project/cards/${encodeURIComponent(cardId)}/time`, { signal })
  return body.entries
}

export async function startCardTimer(cardId: string): Promise<ProjectTimeEntry> {
  const body = await request<{ entry: ProjectTimeEntry }>(`/api/project/cards/${encodeURIComponent(cardId)}/time/start`, { method: 'POST', body: {} })
  return body.entry
}

export async function createCardTime(cardId: string, input: { note?: string, startedAt: number, endedAt: number }): Promise<ProjectTimeEntry> {
  const body = await request<{ entry: ProjectTimeEntry }>(`/api/project/cards/${encodeURIComponent(cardId)}/time`, { method: 'POST', body: input })
  return body.entry
}

export async function updateCardTime(cardId: string, entryId: string, input: { note?: string, startedAt?: number, endedAt?: number }): Promise<ProjectTimeEntry> {
  const body = await request<{ entry: ProjectTimeEntry }>(`/api/project/cards/${encodeURIComponent(cardId)}/time/${encodeURIComponent(entryId)}`, { method: 'PATCH', body: input })
  return body.entry
}

export async function stopCardTimer(cardId: string): Promise<ProjectTimeEntry | null> {
  const body = await request<{ entry: ProjectTimeEntry | null }>(`/api/project/cards/${encodeURIComponent(cardId)}/time/stop`, { method: 'POST', body: {} })
  return body.entry
}

export async function deleteCardTime(cardId: string, entryId: string): Promise<void> {
  await request(`/api/project/cards/${encodeURIComponent(cardId)}/time/${encodeURIComponent(entryId)}`, { method: 'DELETE' })
}

export async function createProjectBoard(input: Partial<ProjectBoardCreateInput>): Promise<ProjectBoardSummary> {
  const body = await request<{ board: ProjectBoardSummary }>('/api/project/boards', { method: 'POST', body: input })
  return body.board
}

export async function deleteProjectBoard(id: string): Promise<void> {
  await request<{ ok: true }>(`/api/project/boards/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export async function duplicateProjectBoard(id: string): Promise<ProjectBoardSummary> {
  const body = await request<{ board: ProjectBoardSummary }>(`/api/project/boards/${encodeURIComponent(id)}/duplicate`, { method: 'POST', body: {} })
  return body.board
}

export async function renameProjectBoard(id: string, title: string): Promise<ProjectBoard> {
  const body = await request<{ board: ProjectBoard }>(`/api/project/boards/${encodeURIComponent(id)}`, { method: 'PATCH', body: { title } })
  return body.board
}

export async function fetchProjectCardMarks(boardId: string, signal?: AbortSignal): Promise<ProjectCardMarks> {
  const body = await request<{ marks: ProjectCardMarks }>(`/api/project/boards/${encodeURIComponent(boardId)}/card-marks`, { signal })
  return body.marks
}

export async function saveProjectCardMarks(boardId: string, marks: ProjectCardMarks): Promise<ProjectCardMarks> {
  const body = await request<{ marks: ProjectCardMarks }>(`/api/project/boards/${encodeURIComponent(boardId)}/card-marks`, { method: 'PUT', body: marks })
  return body.marks
}

export async function fetchBoardDefaultView(boardId: string, signal?: AbortSignal): Promise<string | null> {
  const body = await request<{ viewId: string | null }>(`/api/project/boards/${encodeURIComponent(boardId)}/default-view`, { signal })
  return body.viewId
}

export async function saveBoardDefaultView(boardId: string, viewId: string | null): Promise<void> {
  await request<{ viewId: string | null }>(`/api/project/boards/${encodeURIComponent(boardId)}/default-view`, { method: 'PUT', body: { viewId } })
}

export async function fetchProjectBoardBundle(id: string, signal?: AbortSignal): Promise<ProjectBoardBundle> {
  return request<ProjectBoardBundle>(`/api/project/boards/${encodeURIComponent(id)}/bundle`, { signal })
}

export async function fetchProjectBoardCards(id: string, cursor: string, signal?: AbortSignal): Promise<ProjectBoardBundle> {
  const query = new URLSearchParams({ cursor })
  return request<ProjectBoardBundle>(`/api/project/boards/${encodeURIComponent(id)}/cards?${query}`, { signal })
}

export async function fetchProjectCard(boardId: string, cardId: string, signal?: AbortSignal): Promise<ProjectCard> {
  const body = await request<{ card: ProjectCard }>(`/api/project/boards/${encodeURIComponent(boardId)}/cards/${encodeURIComponent(cardId)}`, { signal })
  return body.card
}

/** The staleness question a poller asks before paying for the whole bundle. */
export async function fetchBoardCursor(boardId: string, signal?: AbortSignal): Promise<number> {
  const body = await request<{ cursor: number }>(`/api/project/boards/${encodeURIComponent(boardId)}/cursor`, { signal })
  return body.cursor
}

export async function heartbeatProjectBoardPresence(boardId: string, signal?: AbortSignal): Promise<string[]> {
  const body = await baseRequest<{ users: string[] }>(`/api/project/boards/${encodeURIComponent(boardId)}/presence`, {
    method: 'POST',
    body: {},
    signal,
  })
  return body.users
}

export async function createProjectCard(boardId: string, input: Partial<ProjectCardCreateInput>): Promise<ProjectCard> {
  const body = await request<{ card: ProjectCard }>(`/api/project/boards/${encodeURIComponent(boardId)}/cards`, { method: 'POST', body: input })
  return body.card
}

export async function deleteProjectCard(id: string): Promise<void> {
  await request<{ ok: true }>(`/api/project/cards/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export async function undeleteProjectCard(id: string): Promise<void> {
  await request<{ ok: true }>(`/api/project/cards/${encodeURIComponent(id)}/undelete`, { method: 'POST', body: {} })
}

export async function batchPatchProjectBoard(boardId: string, input: {
  cards?: { id: string, patch: Record<string, unknown> }[]
  contents?: { id: string, patch: Record<string, unknown> }[]
  views?: { id: string, patch: Record<string, unknown> }[]
}): Promise<void> {
  await request<{ ok: true }>(`/api/project/boards/${encodeURIComponent(boardId)}/batch`, { method: 'PATCH', body: input })
}

export async function batchDeleteProjectBoard(boardId: string, input: { cardIds?: string[] }): Promise<void> {
  await request<{ ok: true }>(`/api/project/boards/${encodeURIComponent(boardId)}/batch-delete`, { method: 'POST', body: input })
}

export async function reorderProjectCategories(categoryIds: string[]): Promise<void> {
  await request<{ ok: true }>('/api/project/categories/order', { method: 'PUT', body: { categoryIds } })
}

export async function reorderCategoryBoards(categoryId: string, boardIds: string[]): Promise<void> {
  await request<{ ok: true }>(`/api/project/categories/${encodeURIComponent(categoryId)}/boards/order`, { method: 'PUT', body: { boardIds } })
}

export async function patchProjectCard(id: string, patch: Record<string, unknown>): Promise<ProjectCard> {
  const body = await request<{ card: ProjectCard }>(`/api/project/cards/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch })
  return body.card
}

export async function duplicateProjectCard(id: string): Promise<ProjectCard> {
  const body = await request<{ card: ProjectCard }>(`/api/project/cards/${encodeURIComponent(id)}/duplicate`, { method: 'POST', body: {} })
  return body.card
}

export async function fetchArchivedBoards(signal?: AbortSignal): Promise<ProjectBoardSummary[]> {
  const body = await request<{ boards: ProjectBoardSummary[] }>('/api/project/archived', { signal })
  return body.boards
}

export async function moveProjectCard(id: string, targetBoardId: string): Promise<ProjectCard> {
  const body = await request<{ card: ProjectCard }>(`/api/project/cards/${encodeURIComponent(id)}/move`, { method: 'POST', body: { targetBoardId } })
  return body.card
}

export async function createProjectView(boardId: string, viewType: ProjectViewType, title = ''): Promise<ProjectView> {
  const body = await request<{ view: ProjectView }>(`/api/project/boards/${encodeURIComponent(boardId)}/views`, { method: 'POST', body: { viewType, title } })
  return body.view
}

export async function patchProjectBoard(id: string, patch: ProjectBoardPatch): Promise<{ board: ProjectBoard, properties: ProjectBoardBundle['properties'], propertyRevision: number }> {
  return request<{ board: ProjectBoard, properties: ProjectBoardBundle['properties'], propertyRevision: number }>(`/api/project/boards/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch })
}

export async function patchProjectView(id: string, patch: ProjectViewPatch): Promise<ProjectView> {
  const body = await request<{ view: ProjectView }>(`/api/project/views/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch })
  return body.view
}

export async function deleteProjectView(id: string): Promise<void> {
  await request<{ ok: true }>(`/api/project/views/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export async function undeleteProjectView(id: string): Promise<void> {
  await request<{ ok: true }>(`/api/project/views/${encodeURIComponent(id)}/undelete`, { method: 'POST', body: {} })
}

export async function duplicateProjectView(id: string): Promise<ProjectView> {
  const body = await request<{ view: ProjectView }>(`/api/project/views/${encodeURIComponent(id)}/duplicate`, { method: 'POST', body: {} })
  return body.view
}

export async function fetchBoardProperties(id: string, signal?: AbortSignal): Promise<ProjectProperty[]> {
  const body = await request<{ properties: ProjectProperty[] }>(`/api/project/boards/${encodeURIComponent(id)}/properties`, { signal })
  return body.properties
}

export function projectBoardExportUrl(id: string, kind: 'csv' | 'archive' | 'markdown'): string {
  return `/api/project/boards/${encodeURIComponent(id)}/${kind}`
}

export async function fetchCardDetail(cardId: string, signal?: AbortSignal): Promise<{ contents: ProjectContent[], comments: ProjectComment[] }> {
  return request<{ contents: ProjectContent[], comments: ProjectComment[] }>(`/api/project/cards/${encodeURIComponent(cardId)}/detail`, { signal })
}

export async function fetchCardNotes(cardId: string, signal?: AbortSignal): Promise<ProjectCardNoteLink[]> {
  const body = await request<{ notes: ProjectCardNoteLink[] }>(`/api/project/cards/${encodeURIComponent(cardId)}/notes`, { signal })
  return body.notes
}

export async function linkCardNote(cardId: string, noteId: string): Promise<ProjectCardNoteLink> {
  const body = await request<{ note: ProjectCardNoteLink }>(`/api/project/cards/${encodeURIComponent(cardId)}/notes`, { method: 'POST', body: { noteId } })
  return body.note
}

export async function unlinkCardNote(cardId: string, noteId: string): Promise<void> {
  await request<{ ok: true }>(`/api/project/cards/${encodeURIComponent(cardId)}/notes/${encodeURIComponent(noteId)}`, { method: 'DELETE' })
}

export async function fetchNoteProjectCards(noteId: string, signal?: AbortSignal): Promise<ProjectNoteCardLink[]> {
  const body = await request<{ cards: ProjectNoteCardLink[] }>(`/api/project/notes/${encodeURIComponent(noteId)}/cards`, { signal })
  return body.cards
}

export async function searchLinkableNotes(query: string, signal?: AbortSignal): Promise<SearchResponse> {
  return request<SearchResponse>(`/api/search?q=${encodeURIComponent(query)}&limit=20`, { signal })
}

export async function fetchProjectCalendarLinks(cardId: string, signal?: AbortSignal): Promise<ProjectCalendarLink[]> {
  const body = await request<{ links: ProjectCalendarLink[] }>(`/api/project/cards/${encodeURIComponent(cardId)}/calendar-links`, { signal })
  return body.links
}

export async function linkProjectCalendar(cardId: string, input: { calendarId: string, eventId: string, propertyId: string }): Promise<ProjectCalendarLink> {
  const body = await request<{ link: ProjectCalendarLink }>(`/api/project/cards/${encodeURIComponent(cardId)}/calendar-links`, { method: 'POST', body: input })
  return body.link
}

export async function unlinkProjectCalendar(cardId: string, linkId: string): Promise<void> {
  await request<{ ok: true }>(`/api/project/cards/${encodeURIComponent(cardId)}/calendar-links/${encodeURIComponent(linkId)}`, { method: 'DELETE' })
}

export async function fetchCardComments(cardId: string, signal?: AbortSignal): Promise<ProjectComment[]> {
  const body = await request<{ comments: ProjectComment[] }>(`/api/project/cards/${encodeURIComponent(cardId)}/comments`, { signal })
  return body.comments
}

export async function fetchProjectCardVersions(cardId: string, signal?: AbortSignal): Promise<ProjectCardVersion[]> {
  const body = await request<{ versions: ProjectCardVersion[] }>(`/api/project/cards/${encodeURIComponent(cardId)}/versions`, { signal })
  return body.versions
}

export async function fetchProjectCardVersion(cardId: string, versionId: string, signal?: AbortSignal): Promise<ProjectCardVersionDetail> {
  const body = await request<{ version: ProjectCardVersionDetail }>(`/api/project/cards/${encodeURIComponent(cardId)}/versions/${encodeURIComponent(versionId)}`, { signal })
  return body.version
}

export async function restoreProjectCardVersion(cardId: string, versionId: string, expectedUpdateAt: number): Promise<ProjectCard> {
  const body = await request<{ card: ProjectCard }>(`/api/project/cards/${encodeURIComponent(cardId)}/versions/${encodeURIComponent(versionId)}/restore`, {
    method: 'POST',
    body: { expectedUpdateAt },
  })
  return body.card
}

export async function createCardComment(cardId: string, body: string): Promise<ProjectComment> {
  const result = await request<{ comment: ProjectComment }>(`/api/project/cards/${encodeURIComponent(cardId)}/comments`, { method: 'POST', body: { body } })
  return result.comment
}

export async function patchCardComment(id: string, body: string): Promise<ProjectComment> {
  const result = await request<{ comment: ProjectComment }>(`/api/project/comments/${encodeURIComponent(id)}`, { method: 'PATCH', body: { body } })
  return result.comment
}

export async function deleteCardComment(id: string): Promise<void> {
  await request<{ ok: true }>(`/api/project/comments/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export async function createCardContent(cardId: string, input: Partial<ProjectContentCreateInput>): Promise<ProjectContent> {
  const result = await request<{ content: ProjectContent }>(`/api/project/cards/${encodeURIComponent(cardId)}/contents`, { method: 'POST', body: input })
  return result.content
}

export async function patchCardContent(id: string, patch: ProjectContentPatchInput): Promise<ProjectContent> {
  const result = await request<{ content: ProjectContent }>(`/api/project/contents/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch })
  return result.content
}

export async function moveCardContent(id: string, targetId: string, where: 'before' | 'after'): Promise<ProjectContent> {
  const result = await request<{ content: ProjectContent }>(`/api/project/contents/${encodeURIComponent(id)}/move`, { method: 'POST', body: { targetId, where } })
  return result.content
}

export async function deleteCardContent(id: string): Promise<void> {
  await request<{ ok: true }>(`/api/project/contents/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export async function undeleteCardContent(id: string): Promise<void> {
  await request<{ ok: true }>(`/api/project/contents/${encodeURIComponent(id)}/undelete`, { method: 'POST', body: {} })
}

export interface ProjectTemplateSummary {
  id: string
  title: string
  icon: string
  description: string
  isBuiltIn: boolean
}

export async function fetchProjectTemplates(signal?: AbortSignal, locale = ''): Promise<ProjectTemplateSummary[]> {
  const body = await request<{ templates: ProjectTemplateSummary[] }>(`/api/project/templates?locale=${encodeURIComponent(locale)}`, { signal })
  return body.templates
}

export async function createBoardFromTemplate(templateId: string, locale = ''): Promise<ProjectBoardSummary> {
  const body = await request<{ board: ProjectBoardSummary }>('/api/project/boards/from-template', { method: 'POST', body: { templateId, locale } })
  return body.board
}

export async function saveBoardAsTemplate(id: string): Promise<ProjectBoardSummary> {
  const body = await request<{ template: ProjectBoardSummary }>(`/api/project/boards/${encodeURIComponent(id)}/save-as-template`, { method: 'POST', body: {} })
  return body.template
}

export async function fetchProjectCategories(signal?: AbortSignal): Promise<{ categories: ProjectCategory[], categoryBoards: ProjectCategoryBoard[] }> {
  return request<{ categories: ProjectCategory[], categoryBoards: ProjectCategoryBoard[] }>('/api/project/categories', { signal })
}

export async function createProjectCategory(name: string): Promise<ProjectCategory> {
  const body = await request<{ category: ProjectCategory }>('/api/project/categories', { method: 'POST', body: { name } })
  return body.category
}

export async function patchProjectCategory(id: string, patch: { name?: string, collapsed?: boolean }): Promise<ProjectCategory> {
  const body = await request<{ category: ProjectCategory }>(`/api/project/categories/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch })
  return body.category
}

export async function deleteProjectCategory(id: string): Promise<void> {
  await request<{ ok: true }>(`/api/project/categories/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export async function addBoardToCategory(categoryId: string, boardId: string): Promise<ProjectCategoryBoard> {
  const body = await request<{ categoryBoard: ProjectCategoryBoard }>(`/api/project/categories/${encodeURIComponent(categoryId)}/boards/${encodeURIComponent(boardId)}`, { method: 'POST', body: {} })
  return body.categoryBoard
}

export async function setCategoryBoardHidden(categoryId: string, boardId: string, hidden: boolean): Promise<ProjectCategoryBoard> {
  const body = await request<{ categoryBoard: ProjectCategoryBoard }>(`/api/project/categories/${encodeURIComponent(categoryId)}/boards/${encodeURIComponent(boardId)}/hidden`, { method: 'PUT', body: { hidden } })
  return body.categoryBoard
}

export interface ProjectSearchResult {
  boards: { id: string, title: string, icon: string }[]
  cards: { id: string, boardId: string, title: string }[]
}

export async function searchProject(query: string, signal?: AbortSignal): Promise<ProjectSearchResult> {
  return request<ProjectSearchResult>(`/api/project/search?q=${encodeURIComponent(query)}`, { signal })
}

export async function getProjectShare(boardId: string): Promise<ProjectShare | null> {
  const body = await request<{ share: ProjectShare | null }>(`/api/project/boards/${encodeURIComponent(boardId)}/share`)
  return body.share
}

export async function putProjectShare(boardId: string, input: { password?: string | null, expiresAt?: number | null, showComments?: boolean, intake?: ProjectIntakeConfig }): Promise<ProjectShare> {
  const body = await request<{ share: ProjectShare }>(`/api/project/boards/${encodeURIComponent(boardId)}/share`, { method: 'PUT', body: input })
  return body.share
}

export async function deleteProjectShare(boardId: string): Promise<void> {
  await request<{ ok: true }>(`/api/project/boards/${encodeURIComponent(boardId)}/share`, { method: 'DELETE' })
}

/** The stranger's read: no session, the slug and passcode are the whole capability. */
export async function readPublicProjectBoard(slug: string, password?: string): Promise<ProjectBoardBundle> {
  return request<ProjectBoardBundle>(`/api/project/public/${encodeURIComponent(slug)}`, { method: 'POST', body: password ? { password } : {} })
}

export async function submitPublicProjectIntake(slug: string, input: { title: string, values: Record<string, string>, password?: string }, idempotencyKey: string): Promise<{ ok: true, cardId: string, editable: boolean, editToken?: string }> {
  return request<{ ok: true, cardId: string, editable: boolean, editToken?: string }>(`/api/project/public/${encodeURIComponent(slug)}/intake`, {
    method: 'POST',
    body: input,
    idempotencyKey,
  })
}

export async function openPublicGuestEdit(slug: string, cardId: string, token: string, password?: string): Promise<ProjectGuestOpenResponse> {
  return request<ProjectGuestOpenResponse>(`/api/project/public/${encodeURIComponent(slug)}/guest/open`, {
    method: 'POST',
    body: { cardId, token, ...(password ? { password } : {}) },
  })
}

export async function patchPublicGuestEdit(slug: string, input: { cardId: string, token: string, password?: string, expectedUpdateAt: number, title?: string, values?: Record<string, string> }, idempotencyKey: string): Promise<{ ok: true, cardId: string, updateAt: number }> {
  return request<{ ok: true, cardId: string, updateAt: number }>(`/api/project/public/${encodeURIComponent(slug)}/guest`, {
    method: 'POST',
    body: input,
    idempotencyKey,
  })
}

export async function importProjectArchive(bytes: Uint8Array): Promise<ProjectBoardSummary> {
  const response = await fetch('/api/project/boards/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/zip', [CLIENT_HEADER]: '1' },
    body: bytes as BodyInit,
    credentials: 'same-origin',
  })
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: { message?: string } } | null
    throw new Error(body?.error?.message ?? `Import failed (${response.status})`)
  }
  const body = await response.json() as { board: ProjectBoardSummary }
  return body.board
}

export async function importProjectAccountArchive(bytes: Uint8Array): Promise<ProjectBoardSummary[]> {
  const response = await fetch('/api/project/boards/import-account', {
    method: 'POST',
    headers: { 'Content-Type': 'application/zip', [CLIENT_HEADER]: '1' },
    body: bytes as BodyInit,
    credentials: 'same-origin',
  })
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: { message?: string } } | null
    throw new Error(body?.error?.message ?? `Import failed (${response.status})`)
  }
  const body = await response.json() as { boards: ProjectBoardSummary[] }
  return body.boards
}

export async function fetchCardLinks(cardId: string): Promise<ProjectCardLink[]> {
  const body = await request<{ links: ProjectCardLink[] }>(`/api/project/cards/${encodeURIComponent(cardId)}/links`)
  return body.links
}

export async function fetchBoardLinks(boardId: string, signal?: AbortSignal): Promise<ProjectCardLink[]> {
  const body = await request<{ links: ProjectCardLink[] }>(`/api/project/boards/${encodeURIComponent(boardId)}/links`, { signal })
  return body.links
}

export async function addCardLink(cardId: string, toCardId: string, kind: ProjectCardLink['kind']): Promise<void> {
  await request<{ ok: true }>(`/api/project/cards/${encodeURIComponent(cardId)}/links`, { method: 'POST', body: { toCardId, kind } })
}

export async function removeCardLink(cardId: string, toCardId: string, kind: ProjectCardLink['kind']): Promise<void> {
  await request<{ ok: true }>(`/api/project/cards/${encodeURIComponent(cardId)}/links/${encodeURIComponent(toCardId)}?kind=${kind}`, { method: 'DELETE' })
}

export async function fetchBoardActivity(boardId: string, signal?: AbortSignal): Promise<ProjectActivityEntry[]> {
  const body = await request<{ activity: ProjectActivityEntry[] }>(`/api/project/boards/${encodeURIComponent(boardId)}/activity`, { signal })
  return body.activity
}

export async function saveCardAsTemplate(cardId: string): Promise<void> {
  await request<{ ok: true }>(`/api/project/cards/${encodeURIComponent(cardId)}/save-as-template`, { method: 'POST', body: {} })
}

export async function createCardFromTemplate(boardId: string, templateId: string): Promise<ProjectCard> {
  const body = await request<{ card: ProjectCard }>(`/api/project/boards/${encodeURIComponent(boardId)}/cards/from-template`, { method: 'POST', body: { templateId } })
  return body.card
}

export async function listBoardFiles(boardId: string, cardId?: string): Promise<ProjectAttachment[]> {
  const query = cardId ? `?cardId=${encodeURIComponent(cardId)}` : ''
  const body = await request<{ files: ProjectAttachment[] }>(`/api/project/boards/${encodeURIComponent(boardId)}/files${query}`)
  return body.files
}

export async function uploadBoardFile(boardId: string, file: File, cardId?: string): Promise<ProjectAttachment> {
  const form = new FormData()
  form.append('file', file)
  if (cardId) form.append('cardId', cardId)
  const body = await request<{ file: ProjectAttachment }>(`/api/project/boards/${encodeURIComponent(boardId)}/files`, { method: 'POST', formData: form })
  return body.file
}

export async function deleteProjectFile(id: string): Promise<void> {
  await request<{ ok: true }>(`/api/project/files/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export function projectFileUrl(id: string): string {
  return `/api/project/files/${encodeURIComponent(id)}`
}
export async function fetchBoardMembers(boardId: string, signal?: AbortSignal): Promise<{ members: ProjectBoardMember[], people: ProjectPeople }> {
  return request<{ members: ProjectBoardMember[], people: ProjectPeople }>(`/api/project/boards/${encodeURIComponent(boardId)}/members`, { signal })
}

export async function addBoardMember(boardId: string, username: string, role: ProjectRole): Promise<ProjectBoardMember> {
  const body = await request<{ member: ProjectBoardMember }>(`/api/project/boards/${encodeURIComponent(boardId)}/members`, { method: 'POST', body: { username, role } })
  return body.member
}

export async function setBoardMemberRole(boardId: string, userId: string, role: ProjectRole): Promise<ProjectBoardMember> {
  const body = await request<{ member: ProjectBoardMember }>(`/api/project/boards/${encodeURIComponent(boardId)}/members/${encodeURIComponent(userId)}`, { method: 'PATCH', body: { role } })
  return body.member
}

export async function removeBoardMember(boardId: string, userId: string): Promise<void> {
  await request<{ ok: true }>(`/api/project/boards/${encodeURIComponent(boardId)}/members/${encodeURIComponent(userId)}`, { method: 'DELETE' })
}

export async function fetchProjectSubscriptions(signal?: AbortSignal): Promise<ProjectSubscription[]> {
  const body = await request<{ subscriptions: ProjectSubscription[] }>('/api/project/subscriptions', { signal })
  return body.subscriptions
}

export async function watchProjectBlock(blockType: ProjectSubscription['blockType'], blockId: string): Promise<void> {
  await request<{ subscription: ProjectSubscription }>('/api/project/subscriptions', { method: 'POST', body: { blockType, blockId } })
}

export async function unwatchProjectBlock(blockId: string): Promise<void> {
  await request<{ ok: true }>(`/api/project/subscriptions/${encodeURIComponent(blockId)}`, { method: 'DELETE' })
}

export interface DeletedProjectCard { id: string, title: string, deleteAt: number }

export async function fetchProjectTrash(signal?: AbortSignal): Promise<ProjectBoardSummary[]> {
  const body = await request<{ boards: ProjectBoardSummary[] }>('/api/project/trash', { signal })
  return body.boards
}

export async function fetchBoardTrash(boardId: string, signal?: AbortSignal): Promise<DeletedProjectCard[]> {
  const body = await request<{ cards: DeletedProjectCard[] }>(`/api/project/boards/${encodeURIComponent(boardId)}/trash`, { signal })
  return body.cards
}

export async function restoreProjectBoard(boardId: string): Promise<void> {
  await request<{ ok: true }>(`/api/project/boards/${encodeURIComponent(boardId)}/undelete`, { method: 'POST', body: {} })
}

export async function fetchRelationCards(targetBoardId: string, signal?: AbortSignal): Promise<ProjectRelationOption[] | null> {
  const body = await request<{ cards: ProjectRelationOption[] | null }>(`/api/project/boards/${encodeURIComponent(targetBoardId)}/relation-cards`, { signal })
  return body.cards
}

export interface ProjectAutomationInput {
  trigger: ProjectAutomationTrigger
  condition: ProjectAutomationCondition | null
  action: ProjectAutomationAction
  enabled?: boolean
}

export async function fetchProjectAutomations(boardId: string, signal?: AbortSignal): Promise<ProjectAutomation[]> {
  const body = await request<{ automations: ProjectAutomation[] }>(`/api/project/boards/${encodeURIComponent(boardId)}/automations`, { signal })
  return body.automations
}

export async function createProjectAutomation(boardId: string, input: ProjectAutomationInput): Promise<ProjectAutomation> {
  const body = await request<{ automation: ProjectAutomation }>(`/api/project/boards/${encodeURIComponent(boardId)}/automations`, { method: 'POST', body: input })
  return body.automation
}

export async function patchProjectAutomation(boardId: string, id: string, patch: Partial<ProjectAutomationInput>): Promise<ProjectAutomation> {
  const body = await request<{ automation: ProjectAutomation }>(`/api/project/boards/${encodeURIComponent(boardId)}/automations/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch })
  return body.automation
}

export async function deleteProjectAutomation(boardId: string, id: string): Promise<void> {
  await request<{ ok: true }>(`/api/project/boards/${encodeURIComponent(boardId)}/automations/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export interface ProjectApiTokenSummary {
  id: string
  name: string
  scope: 'read' | 'write'
  boardId: string
  expiresAt: number | null
  createdAt: number
  revokedAt: number | null
}

export interface ProjectWebhookSummary {
  id: string
  url: string
  events: string[]
  enabled: boolean
  createdAt: number
  pending: number
  lastError: string
}

export async function fetchProjectApiTokens(signal?: AbortSignal): Promise<ProjectApiTokenSummary[]> {
  const body = await request<{ tokens: ProjectApiTokenSummary[] }>('/api/project/tokens', { signal })
  return body.tokens
}

export async function createProjectApiToken(input: {
  name: string, scope: 'read' | 'write', boardId?: string, expiresAt?: number | null,
}): Promise<{ token: ProjectApiTokenSummary, secret: string }> {
  return request<{ token: ProjectApiTokenSummary, secret: string }>('/api/project/tokens', { method: 'POST', body: input, idempotent: false })
}

export async function revokeProjectApiToken(id: string): Promise<void> {
  await request<{ ok: true }>(`/api/project/tokens/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export async function fetchProjectWebhooks(boardId: string, signal?: AbortSignal): Promise<ProjectWebhookSummary[]> {
  const body = await request<{ webhooks: ProjectWebhookSummary[] }>(`/api/project/boards/${encodeURIComponent(boardId)}/webhooks`, { signal })
  return body.webhooks
}

export async function createProjectWebhook(boardId: string, input: {
  url: string, events?: string[], enabled?: boolean,
}): Promise<{ webhook: ProjectWebhookSummary, secret: string }> {
  return request<{ webhook: ProjectWebhookSummary, secret: string }>(
    `/api/project/boards/${encodeURIComponent(boardId)}/webhooks`, { method: 'POST', body: input, idempotent: false },
  )
}

export async function patchProjectWebhook(boardId: string, id: string, patch: { enabled?: boolean }): Promise<ProjectWebhookSummary> {
  const body = await request<{ webhook: ProjectWebhookSummary }>(
    `/api/project/boards/${encodeURIComponent(boardId)}/webhooks/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch },
  )
  return body.webhook
}

export async function deleteProjectWebhook(boardId: string, id: string): Promise<void> {
  await request<{ ok: true }>(`/api/project/boards/${encodeURIComponent(boardId)}/webhooks/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export async function fetchProjectIntegrations(boardId: string, signal?: AbortSignal): Promise<ProjectIntegration[]> {
  const body = await request<{ integrations: ProjectIntegration[] }>(`/api/project/boards/${encodeURIComponent(boardId)}/integrations`, { signal })
  return body.integrations
}

export async function saveProjectIntegration(boardId: string, input: ProjectIntegrationCreateInput): Promise<ProjectIntegration> {
  const body = await baseRequest<{ integration: ProjectIntegration }>(`/api/project/boards/${encodeURIComponent(boardId)}/integrations`, { method: 'POST', body: input })
  return body.integration
}

export async function patchProjectIntegration(boardId: string, id: string, enabled: boolean): Promise<ProjectIntegration> {
  const body = await baseRequest<{ integration: ProjectIntegration }>(`/api/project/boards/${encodeURIComponent(boardId)}/integrations/${encodeURIComponent(id)}`, { method: 'PATCH', body: { enabled } })
  return body.integration
}

export async function deleteProjectIntegration(boardId: string, id: string): Promise<void> {
  await baseRequest<{ ok: true }>(`/api/project/boards/${encodeURIComponent(boardId)}/integrations/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export async function fetchProjectExternalLinks(cardId: string, signal?: AbortSignal): Promise<ProjectExternalLink[]> {
  const body = await request<{ links: ProjectExternalLink[] }>(`/api/project/cards/${encodeURIComponent(cardId)}/external-links`, { signal })
  return body.links
}

export async function createProjectExternalIssue(cardId: string, provider: 'github' | 'jira'): Promise<ProjectExternalLink> {
  const body = await baseRequest<{ link: ProjectExternalLink }>(`/api/project/cards/${encodeURIComponent(cardId)}/external-links/${provider}`, { method: 'POST', body: {} })
  return body.link
}

export interface ProjectSprintInput {
  name: string
  goal?: string
  startAt: number
  endAt: number
  status?: ProjectSprintStatus
}

export async function fetchProjectSprints(boardId: string, signal?: AbortSignal): Promise<ProjectSprint[]> {
  const body = await request<{ sprints: ProjectSprint[] }>(`/api/project/boards/${encodeURIComponent(boardId)}/sprints`, { signal })
  return body.sprints
}

export async function createProjectSprint(boardId: string, input: ProjectSprintInput): Promise<ProjectSprint> {
  const body = await request<{ sprint: ProjectSprint }>(`/api/project/boards/${encodeURIComponent(boardId)}/sprints`, { method: 'POST', body: input })
  return body.sprint
}

export async function patchProjectSprint(boardId: string, id: string, patch: Partial<ProjectSprintInput>): Promise<ProjectSprint> {
  const body = await request<{ sprint: ProjectSprint }>(`/api/project/boards/${encodeURIComponent(boardId)}/sprints/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch })
  return body.sprint
}

export async function deleteProjectSprint(boardId: string, id: string): Promise<void> {
  await request<{ ok: true }>(`/api/project/boards/${encodeURIComponent(boardId)}/sprints/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export interface ProjectSprintDetail {
  sprint: ProjectSprint
  cards: ProjectCard[]
  burndown: ProjectSprintBurndown
}

export async function fetchProjectSprintDetail(boardId: string, sprintId: string, signal?: AbortSignal): Promise<ProjectSprintDetail> {
  return request<ProjectSprintDetail>(`/api/project/boards/${encodeURIComponent(boardId)}/sprints/${encodeURIComponent(sprintId)}`, { signal })
}

export async function assignCardToSprint(boardId: string, sprintId: string, cardId: string): Promise<void> {
  await request<{ ok: true }>(`/api/project/boards/${encodeURIComponent(boardId)}/sprints/${encodeURIComponent(sprintId)}/cards/${encodeURIComponent(cardId)}`, { method: 'PUT' })
}

export async function removeCardFromSprint(boardId: string, sprintId: string, cardId: string): Promise<void> {
  await request<{ ok: true }>(`/api/project/boards/${encodeURIComponent(boardId)}/sprints/${encodeURIComponent(sprintId)}/cards/${encodeURIComponent(cardId)}`, { method: 'DELETE' })
}
