/** The JSON shapes crossing /api/inknote; DTOs stay free of worker and DOM types. */
import type {
  InknoteAsset,
  InknoteLibrary,
  InknoteNoteMeta,
  InknotePage,
  InknoteRecording,
  InknoteRecordingEvent,
  InknoteSearchResult,
  InknoteShare,
  InknoteSnapshotMeta,
  InknoteTemplate,
  InknoteUsage,
} from './types'

export interface InknoteLibraryResponse extends InknoteLibrary {
  counts: { subjects: number; notebooks: number; notes: number }
  notesNextCursor?: string
}

export interface InknoteNoteResponse {
  note: InknoteNoteMeta
  pages: InknotePage[]
}

export interface InknotePublicShareResponse {
  share: InknoteShare
  note: InknoteNoteMeta
  pages: InknotePage[]
}

export interface InknoteLockBody {
  payload: string
  assetIds: string[]
  baseRev: number
}

export interface InknoteUnlockBody {
  title: string
  pages: Array<{ id: string; content: string }>
  baseRev: number
}

export interface InknoteNoteCreateBody {
  id?: string
  notebookId: string
  title?: string
  paper?: unknown
  pages?: unknown
}

export interface InknotePageSaveBody {
  content: string
  baseRev: number
}

export interface InknoteNoteReplaceBody {
  baseRev: number
  title?: string
  notebookId?: string
  paper?: unknown
  pageWidth?: number
  pageHeight?: number
  colorTag?: string | null
  pinned?: boolean
  pages: Array<{ id: string; content: string }>
}

export interface InknoteNoteLink {
  id: string
  targetNoteId: string
  targetPageId: string | null
  targetTitle: string
  targetPagePosition: number | null
  label: string
  createdAt: number
}

export interface InknoteBacklink {
  id: string
  sourceNoteId: string
  sourceTitle: string
  label: string
  createdAt: number
}

export interface InknotePageBookmark {
  noteId: string
  pageId: string
  pagePosition: number
  label: string
  createdAt: number
}

export interface InknoteNoteLinksResponse {
  outgoing: InknoteNoteLink[]
  backlinks: InknoteBacklink[]
  bookmarks: InknotePageBookmark[]
}

export interface InknoteNoteVersion {
  id: string
  label: string
  title: string
  pageCount: number
  createdAt: number
}

export interface InknotePageSaveResponse {
  rev: number
  updatedAt: number
  dropped: number
}

export interface InknotePageConflict {
  current: { content: string; rev: number; updatedAt: number }
}

export interface InknoteSearchResponse {
  results: InknoteSearchResult[]
  total: number
}

export interface InknoteSettingsResponse {
  config: unknown
  updatedAt: number
}

export interface InknoteTemplatesResponse {
  templates: InknoteTemplate[]
}

export interface InknoteAssetsResponse {
  assets: InknoteAsset[]
}

export interface InknoteRecordingsResponse {
  recordings: InknoteRecording[]
}

export interface InknoteTimelineResponse {
  events: InknoteRecordingEvent[]
}

export interface InknoteSnapshotsResponse {
  snapshots: InknoteSnapshotMeta[]
}

export interface InknoteUsageResponse extends InknoteUsage {}

export interface InknoteRestoreResponse {
  restored: boolean
  missingAssets: string[]
}
