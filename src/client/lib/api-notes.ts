/** Notes, folders, tags, search, graph, sync and files API methods. */
import { request, toQuery } from './api-core'
import type { Attachment, AttachmentWithUsage, Backlink, ExtractNoteBody, ExtractNoteResponse, Folder, GraphResponse, ListNotesResponse, Note, NoteAttachmentEncryption, NoteBookmark, NoteSummary, NoteVersion, NoteVersionMeta, PatchNoteBody, SearchDocumentsResponse, SearchResponse, SyncResponse, Tag } from '@shared/types'

export const BOOKMARKS_CHANGED_EVENT = 'inkstone:bookmarks-changed'

export const notesApi = {
  notes: {
    clipUrl: (url: string) =>
      request<{ title: string; url: string; html: string }>('/api/notes/clip', { method: 'POST', body: { url }, timeoutMs: 20_000 }),
    list: (params: Record<string, string | number | undefined>) =>
      request<ListNotesResponse>(`/api/notes${toQuery(params)}`),
    propertyTable: (params: { cursor?: string; limit?: number; q?: string; sort?: string; dir?: 'asc' | 'desc' } = {}) =>
      request<import('@shared/types').NotePropertyTablePage>(`/api/notes/property-table${toQuery(params)}`),
    views: {
      list: () => request<{ views: import('@shared/types').NoteView[] }>('/api/notes/views'),
      create: (body: { name: string; config: import('@shared/types').NoteViewConfig }) =>
        request<{ view: import('@shared/types').NoteView }>('/api/notes/views', { method: 'POST', body }),
      update: (id: string, body: { name?: string; config?: import('@shared/types').NoteViewConfig }) =>
        request<{ view: import('@shared/types').NoteView }>(`/api/notes/views/${id}`, { method: 'PATCH', body }),
      remove: (id: string) => request<{ ok: true }>(`/api/notes/views/${id}`, { method: 'DELETE' }),
      rows: (id: string, params: { cursor?: string; limit?: number } = {}) =>
        request<import('@shared/types').NotePropertyTablePage>(`/api/notes/views/${id}/rows${toQuery(params)}`),
    },
    propertyKeys: {
      list: () => request<{ keys: import('@shared/types').NotePropertyKeyInfo[] }>('/api/notes/property-keys'),
      update: (body: { key: string; hidden?: boolean; alias?: string; orderKey?: string }) =>
        request<{ pref: { key: string; keyKey: string; hidden: boolean; alias: string; orderKey: string } }>('/api/notes/property-keys', { method: 'PATCH', body }),
      rename: (from: string, to: string) =>
        request<{ queued: true }>('/api/notes/property-keys/rename', { method: 'POST', body: { from, to } }),
      remove: (key: string) =>
        request<{ queued: true }>('/api/notes/property-keys/delete', { method: 'POST', body: { key } }),
    },
    webhooks: {
      list: () => request<{ webhooks: import('@shared/types').NoteWebhook[] }>('/api/notes/webhooks'),
      create: (body: { title: string; url: string; events?: string[]; enabled?: boolean }) =>
        request<import('@shared/types').NoteWebhookCreateResult>('/api/notes/webhooks', { method: 'POST', body }),
      update: (id: string, body: { title?: string; url?: string; events?: string[]; enabled?: boolean }) =>
        request<{ webhook: import('@shared/types').NoteWebhook }>(`/api/notes/webhooks/${id}`, { method: 'PATCH', body }),
      remove: (id: string) => request<{ ok: true }>(`/api/notes/webhooks/${id}`, { method: 'DELETE' }),
      regenerateSecret: (id: string) =>
        request<import('@shared/types').NoteWebhookCreateResult>(`/api/notes/webhooks/${id}/secret`, { method: 'POST' }),
    },
    bookmarks: {
      list: (signal?: AbortSignal) => request<{ bookmarks: NoteBookmark[] }>('/api/notes/bookmarks', { signal }),
      create: (body: { kind: import('@shared/types').BookmarkKind; ref: string; title: string; groupName?: string; orderKey?: string }) =>
        request<{ bookmark: NoteBookmark }>('/api/notes/bookmarks', { method: 'POST', body }),
      update: (id: string, body: { title?: string; groupName?: string; orderKey?: string }) =>
        request<{ bookmark: NoteBookmark }>(`/api/notes/bookmarks/${id}`, { method: 'PATCH', body }),
      reorder: (ids: readonly string[]) =>
        request<{ ok: true; updated: number }>('/api/notes/bookmarks/reorder', { method: 'PATCH', body: { ids: [...ids] } }),
      remove: (id: string) => request<{ ok: true }>(`/api/notes/bookmarks/${id}`, { method: 'DELETE' }),
    },
    get: (id: string) => request<Note>(`/api/notes/${id}`),
    create: (body: { id?: string; content?: string; title?: string; folderId?: string | null; isStarred?: boolean; isPinned?: boolean }) =>
      request<Note>('/api/notes', { method: 'POST', body, timeoutMs: 30_000 }),
    // Metadata-only patches answer with a summary (no body); patches carrying title/content still
    // answer with the full note. Callers adopt either shape through `adoptNote`.
    patch: (id: string, body: PatchNoteBody, options?: { conflictBody?: 'summary' }) =>
      request<Note | NoteSummary>(`/api/notes/${id}${options?.conflictBody === 'summary' ? '?conflictBody=summary' : ''}`, { method: 'PATCH', body, timeoutMs: 30_000 }),
    remove: (id: string) => request<Note>(`/api/notes/${id}`, { method: 'DELETE' }),
    restore: (id: string) => request<Note>(`/api/notes/${id}/restore`, { method: 'POST' }),
    purge: (id: string) => request<{ ok: true; cursor: number }>(`/api/notes/${id}/purge`, { method: 'DELETE' }),
    rebuildDerived: (cursor: string | null) =>
      request<{ ok: true; updated: number; nextCursor: string | null }>('/api/notes/rebuild-derived', {
        method: 'POST',
        body: { cursor },
        timeoutMs: 30_000,
      }),
    duplicate: (id: string, body: { id?: string } = {}) =>
      request<Note>(`/api/notes/${id}/duplicate`, { method: 'POST', body }),
    merge: (id: string, body: import('@shared/types').MergeNotesBody) =>
      request<{ note: Note; merged: number; keptSources?: boolean }>(`/api/notes/${id}/merge`, { method: 'POST', body }),
    extract: (body: ExtractNoteBody) =>
      request<ExtractNoteResponse>('/api/notes/extract', { method: 'POST', body, timeoutMs: 30_000 }),
    emptyTrash: (body: { maxBatches?: number; cutoff?: number; cursor?: string } = {}) =>
      request<{ purged: number; purgedIds?: string[]; hasMore: boolean; cursor: string | null; cutoff?: number; remaining?: number }>('/api/notes/trash/empty', { method: 'POST', body }),
    versions: (id: string, signal?: AbortSignal) =>
      request<{ versions: NoteVersionMeta[] }>(`/api/notes/${id}/versions`, { signal }),
    version: (id: string, versionId: string, signal?: AbortSignal) =>
      request<NoteVersion>(`/api/notes/${id}/versions/${versionId}`, { signal }),
    deleteVersion: (id: string, versionId: string) =>
      request<{ ok: true }>(`/api/notes/${id}/versions/${versionId}`, { method: 'DELETE' }),
    restoreVersion: (id: string, versionId: string) =>
      request<Note>(`/api/notes/${id}/versions/${versionId}/restore`, { method: 'POST' }),
    backlinks: (id: string, signal?: AbortSignal) =>
      request<{ backlinks: Backlink[]; unlinked: Backlink[] }>(`/api/notes/${id}/backlinks`, { signal }),
    linkMention: (id: string, sourceNoteId: string) =>
      request<{ status: 'linked'; note: Note } | { status: 'no-mention' }>(`/api/notes/${id}/link-mention`, {
        method: 'POST',
        body: { sourceNoteId },
      }),
  },

  folders: {
    list: () => request<{ folders: Folder[] }>('/api/folders'),
    create: (body: { id?: string; name?: string; parentId?: string | null; icon?: string | null; color?: string | null }) =>
      request<Folder>('/api/folders', { method: 'POST', body }),
    patch: (id: string, body: {
      name?: string
      parentId?: string | null
      beforeId?: string | null
      icon?: string | null
      color?: string | null
    }) =>
      request<Folder>(`/api/folders/${id}`, { method: 'PATCH', body }),
    remove: (id: string, strategy: 'move-up' | 'delete' = 'move-up') =>
      request<{ ok: true }>(`/api/folders/${id}?strategy=${strategy}`, { method: 'DELETE' }),
  },

  tags: {
    list: () => request<{ tags: Tag[] }>('/api/tags'),
    create: (body: { id?: string; name: string; color?: string | null }) =>
      request<Tag>('/api/tags', { method: 'POST', body }),
    patch: (id: string, body: { name?: string; color?: string | null; isPinned?: boolean }) =>
      request<Tag | { ok: true; renamed: number }>(`/api/tags/${id}`, { method: 'PATCH', body }),
    remove: (id: string) =>
      request<{ ok: true; affected: number }>(`/api/tags/${id}`, { method: 'DELETE' }),
    move: (id: string, parent: string | null) =>
      request<{ ok: true; moved: number }>(`/api/tags/${id}/move`, { method: 'POST', body: { parent } }),
  },

  search: (q: string, limit = 50, signal?: AbortSignal) =>
    request<SearchResponse>(`/api/search?q=${encodeURIComponent(q)}&limit=${limit}`, { signal }),
  reindex: () => request<{ ok: true; queued: number }>('/api/search/reindex', { method: 'POST' }),
  /**
   * Bodies for the local search index. Ids travel in the body, not the query string, so a page of 40
   * note ids cannot outgrow the URL or land in an access log.
   */
  searchDocuments: (ids: readonly string[]) =>
    request<SearchDocumentsResponse>('/api/search/documents', {
      method: 'POST',
      body: { ids: [...ids] },
    }),
  graph: (params: import('@shared/types').GraphQuery = {}, signal?: AbortSignal) =>
    request<GraphResponse>(`/api/graph${toQuery({
      mode: params.mode,
      center: params.center,
      depth: params.depth,
      q: params.q,
      folderId: params.folderId,
      tag: params.tag,
      tags: params.tags?.length ? params.tags.join(',') : undefined,
      tagsMatch: params.tags?.length ? params.tagsMatch : undefined,
      includeOrphans: params.includeOrphans === undefined ? undefined : params.includeOrphans ? 1 : 0,
      includeUnresolved: params.includeUnresolved === undefined ? undefined : params.includeUnresolved ? 1 : 0,
      tagNodes: params.showTagNodes === undefined ? undefined : params.showTagNodes ? 1 : 0,
      excluded: params.excluded?.length ? params.excluded.join(',') : undefined,
      direction: params.mode === 'local' ? params.direction : undefined,
      limit: params.limit,
    })}`, { signal }),

  sync: (since: number, options: { after?: string; snapshot?: number } = {}) =>
    request<SyncResponse>(
      `/api/sync${toQuery({ since, after: options.after, snapshot: options.snapshot })}`,
      { timeoutMs: 30_000 },
    ),

  files: {
    list: (cursor?: string, signal?: AbortSignal) => request<{ files: AttachmentWithUsage[]; nextCursor?: string | null }>(
      `/api/files${toQuery({ cursor })}`,
      { signal },
    ),
    byName: (name: string, signal?: AbortSignal) =>
      request<{ files: Attachment[] }>(`/api/files${toQuery({ name })}`, { signal }),
    upload: async (file: File, noteId?: string, options: {
      encryption?: NoteAttachmentEncryption
      attachmentId?: string
      plaintextSize?: number
    } = {}) => {
      const form = new FormData()
      form.append('file', file)
      if (noteId) form.append('noteId', noteId)
      if (options.encryption) form.append('encryption', options.encryption)
      if (options.attachmentId) form.append('attachmentId', options.attachmentId)
      if (options.plaintextSize !== undefined) form.append('plaintextSize', String(options.plaintextSize))
      const attachment = await request<Attachment>('/api/files', { method: 'POST', formData: form })
      window.dispatchEvent(new CustomEvent('inkstone:files-changed'))
      return attachment
    },
    replace: async (id: string, file: File, options: {
      encryption: NoteAttachmentEncryption
      plaintextSize?: number
      expectedSha256?: string
    }) => {
      const form = new FormData()
      form.append('file', file)
      form.append('encryption', options.encryption)
      if (options.plaintextSize !== undefined) form.append('plaintextSize', String(options.plaintextSize))
      if (options.expectedSha256) form.append('expectedSha256', options.expectedSha256)
      const attachment = await request<Attachment>(`/api/files/${id}`, { method: 'PUT', formData: form })
      window.dispatchEvent(new CustomEvent('inkstone:files-changed'))
      return attachment
    },
    remove: async (id: string) => {
      const result = await request<{ ok: true }>(`/api/files/${id}`, { method: 'DELETE' })
      window.dispatchEvent(new CustomEvent('inkstone:files-changed'))
      return result
    },
    prune: async () => {
      const result = await request<{ removed: number; freedBytes: number }>('/api/files/prune', { method: 'POST' })
      window.dispatchEvent(new CustomEvent('inkstone:files-changed'))
      return result
    },
  },
}
