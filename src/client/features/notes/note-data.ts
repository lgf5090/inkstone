/**
 * The note reads and writes the panels ask for directly.
 *
 * The store owns the library: what is loaded, what is dirty and what a save means. A panel that shows
 * one facet of the open note — its versions, its backlinks, its webhooks — is not changing any of
 * that, so it asks here rather than reaching into `lib/api` itself. One module per question keeps the
 * HTTP shape of these routes in one place and leaves a seam to stand in when a panel is tested.
 */
import type {
  Backlink,
  Note,
  NotePropertyTablePage,
  NoteVersion,
  NoteVersionMeta,
  NoteWebhook,
  NoteWebhookCreateResult,
  SearchResponse,
} from '@shared/types'
import { api } from '../../lib/api'

export const noteData = {
  /** The revisions of a note, newest first, without their bodies. */
  versions: (id: string, signal?: AbortSignal): Promise<{ versions: NoteVersionMeta[] }> =>
    signal ? api.notes.versions(id, signal) : api.notes.versions(id),
  /** One revision with its body, for the diff pane. */
  version: (id: string, versionId: string, signal?: AbortSignal): Promise<NoteVersion> =>
    signal ? api.notes.version(id, versionId, signal) : api.notes.version(id, versionId),
  deleteVersion: (id: string, versionId: string): Promise<{ ok: true }> =>
    api.notes.deleteVersion(id, versionId),
  backlinks: (id: string, signal?: AbortSignal): Promise<{ backlinks: Backlink[]; unlinked: Backlink[] }> =>
    signal ? api.notes.backlinks(id, signal) : api.notes.backlinks(id),
  propertyTable: (params: { cursor?: string; limit?: number; q?: string; sort?: string; dir?: 'asc' | 'desc' } = {}): Promise<NotePropertyTablePage> =>
    api.notes.propertyTable(params),
  webhooks: {
    list: (): Promise<{ webhooks: NoteWebhook[] }> => api.notes.webhooks.list(),
    create: (body: { title: string; url: string; events?: string[]; enabled?: boolean }): Promise<NoteWebhookCreateResult> =>
      api.notes.webhooks.create(body),
    update: (id: string, body: { title?: string; url?: string; events?: string[]; enabled?: boolean }): Promise<{ webhook: NoteWebhook }> =>
      api.notes.webhooks.update(id, body),
    remove: (id: string): Promise<{ ok: true }> => api.notes.webhooks.remove(id),
    regenerateSecret: (id: string): Promise<NoteWebhookCreateResult> => api.notes.webhooks.regenerateSecret(id),
  },
  /** A note with its body, for the offline pin and anything else that needs the text now. */
  get: (id: string): Promise<Note> => api.notes.get(id),
  /** The library search behind the note list's filter box. */
  search: (query: string, limit: number, signal?: AbortSignal): Promise<SearchResponse> =>
    signal ? api.search(query, limit, signal) : api.search(query, limit),
}
