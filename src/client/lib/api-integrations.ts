/** RSS, MCP, updates, sharing, presence, transfer and library API methods. */
import { ApiError, fetchDownload, request, saveDownload, toQuery } from './api-core'
import type { PresenceStatus } from './api-core'
import type { PublicConversation } from '@shared/assistant'
import type { MarkdownBackupManifest } from '@shared/backup-format'
import type { RssEntry, RssFetchResult } from '@shared/rss/model'
import type { PublicSharePresence, SharePresencePosition, SharePresenceSession } from '@shared/share-presence'
import type { ImportResult, McpAiSearchStatus, McpApiKey, McpSettingsInfo, PublicNote, ReaderUsage, ShareInfo, ShareListItem, UpdateCheckResponse } from '@shared/types'
import type { LibraryData, TombstonePayload } from "@/features/reading/sync-merge"

export const integrationsApi = {
  rss: {
    load: () => request<{ savedAt: number; library: unknown }>('/api/rss/library'),
    save: (library: string, keepalive = false) =>
      request<{ savedAt: number }>('/api/rss/library', { method: 'PUT', body: { library }, keepalive }),
    /** One device's changes, folded into the account's rows by the Worker. */
    patch: (patch: unknown, keepalive = false) =>
      request<{ savedAt: number; rows: number }>('/api/rss/patch', { method: 'POST', body: { patch }, keepalive }),
    fetch: (requests: Array<{ url: string; etag?: string; lastModified?: string }>, signal?: AbortSignal) =>
      request<{ results: RssFetchResult[] }>('/api/rss/fetch', { method: 'POST', body: { requests }, signal }),
    discover: (url: string, signal?: AbortSignal) =>
      request<{ url: string; title: string; feeds: string[] }>(`/api/rss/discover?url=${encodeURIComponent(url)}`, { signal }),
    articles: (feedId: string) =>
      request<{ feedId: string, articles: RssEntry[] }>(`/api/rss/articles?feedId=${encodeURIComponent(feedId)}`),
    search: (query: string, feedId = '', options: { field?: string, author?: string, after?: string, before?: string, is?: string } = {}) =>
      request<{ articles: RssEntry[], total: number }>(`/api/rss/search${toQuery({ q: query, feedId, ...options })}`),
    rules: () => request<{ rules: Array<{ id: string, feedId: string, keyword: string, enabled: boolean, createdAt: number }> }>('/api/rss/rules'),
    addRule: (keyword: string, feedId = '') =>
      request<{ rule: { id: string, feedId: string, keyword: string, enabled: boolean, createdAt: number } }>('/api/rss/rules', { method: 'POST', body: { keyword, feedId } }),
    updateRule: (id: string, enabled: boolean) =>
      request<{ rule: { id: string, feedId: string, keyword: string, enabled: boolean, createdAt: number } }>(`/api/rss/rules/${encodeURIComponent(id)}`, { method: 'PATCH', body: { enabled } }),
    deleteRule: (id: string) => request<{ ok: true }>(`/api/rss/rules/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    stats: () => request<{ total: number, read: number, unread: number, favorites: number, later: number, feeds: Array<{ feedId: string, total: number, read: number }>, daily: Array<{ date: string, count: number }> }>('/api/rss/stats'),
    exportBackup: (includeContent = false) =>
      request<import('@shared/rss/backup').RssBackup>(`/api/rss/backup${toQuery({ includeContent: includeContent ? '1' : '0' })}`),
    restoreBackup: (backup: import('@shared/rss/backup').RssBackup) =>
      request<{ ok: true, articles: number }>('/api/rss/backup', { method: 'POST', body: backup }),
    /** The same-origin address an article image or an episode enclosure loads from. */
    relayUrl: (url: string) => `/api/rss/relay?url=${encodeURIComponent(url)}`,
  },

  mcp: {
    get: () => request<McpSettingsInfo>('/api/mcp'),
    save: (body: {
      enabled?: boolean
      writeEnabled?: boolean
      trashEnabled?: boolean
      /** Whether a key may read tasks at all. */
      todoReadEnabled?: boolean
      emailEnabled?: boolean
      /** The server's own tools to switch off, by the name it registers them under. */
      disabledTools?: string[]
    }) => request<{
      enabled: boolean
      preferences: McpSettingsInfo['preferences']
      reconnectRequired: boolean
    }>('/api/mcp', { method: 'PUT', body }),
    revokeGrant: (id: string) => request<{ ok: true }>(`/api/mcp/grants/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    revokeAllGrants: () => request<{ ok: true; revoked: number }>('/api/mcp/grants/revoke-all', { method: 'POST' }),
    /**
     * Mint a key, optionally narrowed to a subset of the scopes the account allows.
     *
     * An absent list means "everything the account allows"; the server narrows whatever is sent against the
     * account's own switches, so this can only ever ask for less.
     */
    createKey: (name: string, scopes?: string[]) =>
      request<{ key: McpApiKey; token: string }>('/api/mcp/keys', { method: 'POST', body: scopes ? { name, scopes } : { name } }),
    revokeKey: (id: string) =>
      request<{ ok: true }>(`/api/mcp/keys/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    aiSearch: {
      save: (enabled: boolean) =>
        request<McpAiSearchStatus>('/api/mcp/ai-search', { method: 'PUT', body: { enabled } }),
      reindex: () =>
        request<McpAiSearchStatus & { ok: true; enqueued: number }>('/api/mcp/ai-search/reindex', { method: 'POST' }),
      clear: () =>
        request<{ ok: true; removed: number }>('/api/mcp/ai-search/clear', { method: 'POST' }),
    },
  },

  update: {
    check: () => request<UpdateCheckResponse>('/api/update', { timeoutMs: 10_000 }),
  },

  share: {
    list: (signal?: AbortSignal) =>
      request<{ shares: ShareListItem[] }>('/api/share', { signal }),
    get: (noteId: string, signal?: AbortSignal) =>
      request<{ share: ShareInfo | null }>(`/api/share/${noteId}`, { signal }),
    create: (noteId: string, body: { password?: string | null; expiresIn?: number | null }) =>
      request<{ share: ShareInfo }>(`/api/share/${noteId}`, { method: 'POST', body }),
    remove: (noteId: string) => request<{ ok: true }>(`/api/share/${noteId}`, { method: 'DELETE' }),
    read: (slug: string, password?: string, signal?: AbortSignal) =>
      request<PublicNote>(`/api/public/${slug}`, { method: 'POST', body: { password }, signal }),
    /** The same read for a published conversation, which has an address of its own. */
    readConversation: (slug: string, password?: string, signal?: AbortSignal) =>
      request<PublicConversation>(`/api/public/conversation/${slug}`, { method: 'POST', body: { password }, signal }),
  },

  /**
   * The audience-follow channel: start a show, move its position, end it.
   *
   * `start` is the only call that ever returns the capability token — the server keeps a hash, so a
   * refresh cannot recover it and a presenter who wants the link again starts a new show. The viewer's
   * read is a public call with no session at all.
   */
  presence: {
    start: (noteId: string) =>
      request<SharePresenceSession>(`/api/share/${noteId}/present/start`, { method: 'POST', body: {} }),
    publish: (noteId: string, position: SharePresencePosition) =>
      request<{ updatedAt: number, viewers: number }>(`/api/share/${noteId}/present`, { method: 'POST', body: position }),
    stop: (noteId: string) =>
      request<{ stopped: true }>(`/api/share/${noteId}/present/stop`, { method: 'POST', body: {} }),
    status: (noteId: string, signal?: AbortSignal) =>
      request<PresenceStatus>(`/api/share/${noteId}/present`, { signal }),
    /**
     * The viewer's heartbeat. `undefined` means "nothing moved since the last beat" (a 304), which is
     * why the caller keeps what it holds rather than treating it as a blank. `cache: 'no-store'`
     * because a stored answer to "where is the talk now" is not a stale answer — it is a different
     * question's.
     */
    read: (slug: string, token: string, ifNoneMatch?: string, onEtag?: (etag: string | null) => void) =>
      request<PublicSharePresence | undefined>(`/api/public/${slug}/present`, { method: 'POST', body: { token }, ifNoneMatch, onEtag, cache: 'no-store' }),
  },

  transfer: {
    save: saveDownload,
    shard: async (afterId: string, snapshot: string) => {
      const params = new URLSearchParams({ format: 'shard' })
      if (afterId) params.set('afterId', afterId)
      if (snapshot) params.set('snapshot', snapshot)
      const { response } = await fetchDownload(`/api/export?${params.toString()}`, 'inkstone-backup-shard.zip')
      const snapshotName = response.headers.get('X-Inkstone-Backup-Snapshot')
      const notesHeader = response.headers.get('X-Inkstone-Backup-Notes')
      const attachmentsHeader = response.headers.get('X-Inkstone-Backup-Attachments')
      const noteCount = Number(notesHeader)
      const attachmentCount = Number(attachmentsHeader)
      if (
        !snapshotName || notesHeader === null || attachmentsHeader === null ||
        !Number.isSafeInteger(noteCount) || noteCount < 0 ||
        !Number.isSafeInteger(attachmentCount) || attachmentCount < 0
      ) {
        throw new ApiError(0, 'unknown', 'The backup shard response is invalid')
      }
      return {
        blob: await response.blob(),
        snapshot: snapshotName,
        nextAfterId: response.headers.get('X-Inkstone-Backup-Next') || null,
        noteCount,
        attachmentCount,
      }
    },
    import: (
      files: File[],
      conflict: 'skip' | 'newer' | 'duplicate' = 'newer',
      backup?: { manifest: MarkdownBackupManifest; paths: string[] },
      options: { dryRun?: boolean; restoreMusicSettings?: boolean } = {},
    ) => {
      const form = new FormData()
      for (const file of files) form.append('file', file)
      form.append('conflict', conflict)
      if (backup) {
        form.append('backupManifest', JSON.stringify(backup.manifest))
        form.append('backupPaths', JSON.stringify(backup.paths))
      }
      if (options.dryRun) form.append('dryRun', '1')
      if (options.restoreMusicSettings === false) form.append('restoreMusicSettings', '0')
      return request<ImportResult>('/api/import', { method: 'POST', formData: form })
    },
  },

  excalidrawLibrary: {
    getManifest: () => request<{ ok: true; manifest: any }>('/api/excalidraw/library/manifest'),
    saveManifest: (manifest: any) =>
      request<{ ok: true; updatedAt: number }>('/api/excalidraw/library/manifest', {
        method: 'PUT',
        body: { manifest },
      }),
    getOfficialCatalog: () =>
      request<{ ok: boolean; libraries: any[] }>('/api/excalidraw/library/official-catalog'),
    downloadOfficialLibrary: (sourceOrUrl: string) =>
      request<{ ok: boolean; data: any; filename?: string }>('/api/excalidraw/library/official-download', {
        method: 'POST',
        body: /^https?:\/\//i.test(sourceOrUrl) ? { url: sourceOrUrl } : { source: sourceOrUrl },
      }),
    saveFile: (filename: string, content: any) =>
      request<{ ok: true; path: string }>('/api/excalidraw/library/save-file', {
        method: 'POST',
        body: { filename, content },
      }),
  },

  readerLibrary: {
    get: () => request<{ ok: true; library: LibraryData; usage: ReaderUsage }>('/api/reader/library'),
    put: (library: Omit<LibraryData, 'deleted'> & { deleted: TombstonePayload }) => request<{
      ok: true
      updatedAt: number
      missingBlobs: string[]
      missingCovers: string[]
      usage: ReaderUsage
    }>('/api/reader/library', {
      method: 'PUT',
      body: { library },
    }),
    remove: (bookId: string) => request<{ ok: true; removed: boolean }>(`/api/reader/books/${encodeURIComponent(bookId)}`, {
      method: 'DELETE',
    }),
    bookUrl: (number: string) => `/api/reader/discovery/book/${encodeURIComponent(number)}`,
    opds: (url: string) => request<{ xml: string }>(`/api/reader/discovery/opds?url=${encodeURIComponent(url)}`),
    opdsDownloadUrl: (url: string) => `/api/reader/discovery/opds?download=1&url=${encodeURIComponent(url)}`,
    remoteBookDownloadUrl: (url: string) => `/api/reader/discovery/opds?download=1&url=${encodeURIComponent(url)}`,
    blobUrl: (bookId: string) => `/api/reader/books/${encodeURIComponent(bookId)}/blob`,
    coverUrl: (bookId: string) => `/api/reader/books/${encodeURIComponent(bookId)}/cover`,
  },
}
