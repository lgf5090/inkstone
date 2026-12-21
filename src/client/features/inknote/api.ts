/** Typed calls to /api/inknote. The worker is the only source of truth for every shape here. */
import { request } from '../../lib/api'
import type {
  InknoteLibraryResponse,
  InknoteNoteResponse,
  InknoteNoteReplaceBody,
  InknoteNoteVersion,
  InknoteNoteLinksResponse,
  InknoteNoteLink,
  InknotePageBookmark,
  InknotePageSaveResponse,
  InknoteSearchResponse,
  InknoteSettingsResponse,
  InknoteSnapshotsResponse,
  InknoteTemplatesResponse,
  InknoteTimelineResponse,
  InknoteUsageResponse,
} from '@shared/inknote/api'
import type {
  InknoteAsset,
  InknoteNoteMeta,
  InknotePage,
  InknoteRecording,
  InknoteSettings,
  InknoteShare,
  InknoteStudyCard,
  InknoteStudyRating,
  InknoteSubject,
  InknoteNotebook,
  InknoteTemplate,
  InknoteSnapshotMeta,
} from '@shared/inknote/types'

const BASE = '/api/inknote'

export const inknoteApi = {
  library: (options?: { notesLimit?: number; notesCursor?: string }) => {
    const query = new URLSearchParams()
    if (options?.notesLimit !== undefined) query.set('limit', String(options.notesLimit))
    if (options?.notesCursor) query.set('cursor', options.notesCursor)
    const search = query.toString()
    return request<InknoteLibraryResponse>(`${BASE}/library${search ? `?${search}` : ''}`)
  },
  trash: () => request<{ notes: InknoteNoteMeta[] }>(`${BASE}/trash`),
  note: (id: string, content: 'all' | 'none' = 'all') => request<InknoteNoteResponse>(`${BASE}/notes/${id}?content=${content}`),

  createSubject: (input: { id?: string; name: string; position?: number }) =>
    request<InknoteSubject>(`${BASE}/subjects`, { method: 'POST', body: input }),
  updateSubject: (id: string, patch: { name?: string; position?: number }) =>
    request<InknoteSubject>(`${BASE}/subjects/${id}`, { method: 'PATCH', body: patch }),
  deleteSubject: (id: string) => request<{ trashed: number; removed: number }>(`${BASE}/subjects/${id}`, { method: 'DELETE' }),

  createNotebook: (input: { id?: string; subjectId: string; name: string; coverColor?: string; emoji?: string; position?: number }) =>
    request<InknoteNotebook>(`${BASE}/notebooks`, { method: 'POST', body: input }),
  updateNotebook: (id: string, patch: { name?: string; coverColor?: string; emoji?: string; position?: number }) =>
    request<InknoteNotebook>(`${BASE}/notebooks/${id}`, { method: 'PATCH', body: patch }),
  deleteNotebook: (id: string) => request<{ trashed: number; removed: number }>(`${BASE}/notebooks/${id}`, { method: 'DELETE' }),

  createNote: (input: { id?: string; notebookId: string; title?: string; paper?: unknown; pageWidth?: number; pageHeight?: number }) =>
    request<InknoteNoteResponse>(`${BASE}/notes`, { method: 'POST', body: input }),
  updateNote: (id: string, patch: { title?: string; notebookId?: string; paper?: unknown; pageWidth?: number; pageHeight?: number; colorTag?: string | null; pinned?: boolean; baseRev: number }) =>
    request<InknoteNoteMeta>(`${BASE}/notes/${id}`, { method: 'PATCH', body: patch }),
  replaceNote: (id: string, input: InknoteNoteReplaceBody) => request<InknoteNoteResponse>(`${BASE}/notes/${id}/replace`, { method: 'PUT', body: input }),
  deleteNote: (id: string) => request<{ deletedAt: number }>(`${BASE}/notes/${id}`, { method: 'DELETE' }),
  restoreNote: (id: string) => request<InknoteNoteMeta>(`${BASE}/notes/${id}/restore`, { method: 'POST' }),
  purgeNote: (id: string, rollback = false) => request<{ purged: true }>(`${BASE}/notes/${id}/purge${rollback ? '?rollback=1' : ''}`, { method: 'DELETE' }),
  duplicateNote: (id: string, title?: string) => request<InknoteNoteResponse>(`${BASE}/notes/${id}/duplicate`, { method: 'POST', body: { title } }),
  versions: (noteId: string) => request<{ versions: InknoteNoteVersion[] }>(`${BASE}/notes/${noteId}/versions`),
  createVersion: (noteId: string, label?: string) => request<InknoteNoteVersion>(`${BASE}/notes/${noteId}/versions`, { method: 'POST', body: label ? { label } : {} }),
  deleteVersion: (noteId: string, versionId: string) => request<{ deleted: true }>(`${BASE}/notes/${noteId}/versions/${versionId}`, { method: 'DELETE' }),
  restoreVersion: (noteId: string, versionId: string) => request<InknoteNoteResponse>(`${BASE}/notes/${noteId}/versions/${versionId}/restore`, { method: 'POST' }),
  links: (noteId: string) => request<InknoteNoteLinksResponse>(`${BASE}/notes/${noteId}/links`),
  createLink: (noteId: string, input: { targetNoteId: string; targetPageId?: string; label?: string }) => request<InknoteNoteLink>(`${BASE}/notes/${noteId}/links`, { method: 'POST', body: input }),
  deleteLink: (noteId: string, linkId: string) => request<{ deleted: true }>(`${BASE}/notes/${noteId}/links/${linkId}`, { method: 'DELETE' }),
  bookmarkPage: (noteId: string, pageId: string, label?: string) => request<InknotePageBookmark>(`${BASE}/notes/${noteId}/bookmarks`, { method: 'POST', body: { pageId, label } }),
  deleteBookmark: (noteId: string, pageId: string) => request<{ deleted: true }>(`${BASE}/notes/${noteId}/bookmarks/${pageId}`, { method: 'DELETE' }),
  setSourcePdf: (noteId: string, assetId: string, pageCount: number) => request<{ saved: true }>(`${BASE}/notes/${noteId}/source-pdf`, { method: 'POST', body: { assetId, pageCount } }),
  shares: (noteId: string) => request<{ shares: InknoteShare[] }>(`${BASE}/notes/${noteId}/shares`),
  createShare: (noteId: string, role: InknoteShare['role'], expiresAt?: number) => request<InknoteShare>(`${BASE}/notes/${noteId}/shares`, { method: 'POST', body: { role, ...(expiresAt === undefined ? {} : { expiresAt }) } }),
  revokeShare: (noteId: string, shareId: string) => request<{ revoked: true }>(`${BASE}/notes/${noteId}/shares/${shareId}`, { method: 'DELETE' }),
  lockNote: (noteId: string, payload: string, assetIds: string[], baseRev: number) => request<InknoteNoteResponse>(`${BASE}/notes/${noteId}/lock`, { method: 'POST', body: { payload, assetIds, baseRev } }),
  unlockNote: (noteId: string, title: string, pages: Array<{ id: string; content: string }>, baseRev: number) => request<InknoteNoteResponse>(`${BASE}/notes/${noteId}/unlock`, { method: 'POST', body: { title, pages, baseRev } }),
  studyCards: (noteId?: string) => request<{ cards: InknoteStudyCard[] }>(`${BASE}/study-cards${noteId ? `?noteId=${encodeURIComponent(noteId)}` : ''}`),
  createStudyCard: (noteId: string, pageId: string, front: string, back: string) => request<InknoteStudyCard>(`${BASE}/notes/${noteId}/study-cards`, { method: 'POST', body: { pageId, front, back } }),
  rateStudyCard: (cardId: string, rating: InknoteStudyRating) => request<InknoteStudyCard>(`${BASE}/study-cards/${cardId}`, { method: 'PATCH', body: { rating } }),
  deleteStudyCard: (cardId: string) => request<{ deleted: true }>(`${BASE}/study-cards/${cardId}`, { method: 'DELETE' }),

  createPage: (noteId: string, input: { id?: string; afterPageId?: string; content?: string } = {}) =>
    request<InknotePage>(`${BASE}/notes/${noteId}/pages`, { method: 'POST', body: input }),
  savePage: (noteId: string, pageId: string, content: string, baseRev: number) =>
    request<InknotePageSaveResponse & { searchText: string }>(`${BASE}/notes/${noteId}/pages/${pageId}`, { method: 'PUT', body: { content, baseRev } }),
  duplicatePage: (noteId: string, pageId: string) =>
    request<InknotePage>(`${BASE}/notes/${noteId}/pages/${pageId}/duplicate`, { method: 'POST' }),
  deletePage: (noteId: string, pageId: string) =>
    request<{ deleted: true }>(`${BASE}/notes/${noteId}/pages/${pageId}`, { method: 'DELETE' }),
  reorderPages: (noteId: string, pageIds: string[]) =>
    request<{ pageIds: string[] }>(`${BASE}/notes/${noteId}/pages/order`, { method: 'PATCH', body: { pageIds } }),
  copyPage: (targetNoteId: string, sourceNoteId: string, pageId: string) =>
    request<InknotePage>(`${BASE}/notes/${targetNoteId}/pages/copy`, { method: 'POST', body: { sourceNoteId, pageId } }),

  search: (q: string, options: { notebookId?: string; limit?: number } = {}) => {
    const params = new URLSearchParams({ q })
    if (options.notebookId) params.set('notebookId', options.notebookId)
    if (options.limit) params.set('limit', String(options.limit))
    return request<InknoteSearchResponse>(`${BASE}/search?${params.toString()}`)
  },

  settings: () => request<InknoteSettingsResponse>(`${BASE}/settings`),
  saveSettings: (config: InknoteSettings, baseUpdatedAt?: number) =>
    request<InknoteSettingsResponse>(`${BASE}/settings`, { method: 'PUT', body: { config, ...(baseUpdatedAt === undefined ? {} : { baseUpdatedAt }) } }),

  templates: () => request<InknoteTemplatesResponse>(`${BASE}/templates`),
  createTemplate: (input: { name: string; paper: unknown; bgAssetId?: string | null; texts?: unknown; title?: string; sub?: string }) =>
    request<InknoteTemplate>(`${BASE}/templates`, { method: 'POST', body: input }),
  renameTemplate: (id: string, name: string) => request<InknoteTemplate>(`${BASE}/templates/${id}`, { method: 'PATCH', body: { name } }),
  deleteTemplate: (id: string) => request<{ ok: true }>(`${BASE}/templates/${id}`, { method: 'DELETE' }),

  uploadAsset: async (file: File, kind: InknoteAsset['kind'], noteId?: string, pageId?: string): Promise<InknoteAsset> => {
    const form = new FormData()
    form.set('file', file)
    form.set('kind', kind)
    if (noteId) form.set('noteId', noteId)
    if (pageId) form.set('pageId', pageId)
    return await request<InknoteAsset>(`${BASE}/assets`, { method: 'POST', formData: form })
  },
  deleteAsset: (id: string) => request<{ ok: true }>(`${BASE}/assets/${id}`, { method: 'DELETE' }),
  assets: (noteId: string, kind?: InknoteAsset['kind']) =>
    request<{ assets: InknoteAsset[] }>(`${BASE}/assets?noteId=${encodeURIComponent(noteId)}${kind ? `&kind=${encodeURIComponent(kind)}` : ''}`),
  pruneAssets: () => request<{ removed: number; bytes: number }>(`${BASE}/assets/prune`, { method: 'POST' }),

  recordings: (noteId: string) => request<{ recordings: InknoteRecording[] }>(`${BASE}/recordings?noteId=${encodeURIComponent(noteId)}`),
  createRecording: (input: { noteId: string; title: string; durationMs: number; audioAssetId: string; timeline: unknown[]; peaks: number[] }) =>
    request<InknoteRecording>(`${BASE}/recordings`, { method: 'POST', body: input }),
  timeline: (id: string) => request<InknoteTimelineResponse>(`${BASE}/recordings/${id}/timeline`),
  deleteRecording: (id: string) => request<{ ok: true }>(`${BASE}/recordings/${id}`, { method: 'DELETE' }),

  snapshots: () => request<InknoteSnapshotsResponse>(`${BASE}/snapshots`),
  createSnapshot: (label?: string) => request<InknoteSnapshotMeta>(`${BASE}/snapshots`, { method: 'POST', body: label ? { label } : {} }),
  restoreSnapshot: (id: string) => request<{ restored: boolean; missingAssets: string[] }>(`${BASE}/snapshots/${id}/restore`, { method: 'POST' }),
  deleteSnapshot: (id: string) => request<{ ok: true }>(`${BASE}/snapshots/${id}`, { method: 'DELETE' }),
  usage: () => request<InknoteUsageResponse>(`${BASE}/usage`),
}
