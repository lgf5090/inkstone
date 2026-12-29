/** Share and import/export contracts. */
import type { Folder, Note, Tag } from './types-notes'
export interface ShareInfo {
  slug: string
  noteId: string
  url: string
  hasPassword: boolean
  expiresAt: number | null
  views: number
  createdAt: number
  /** Whether the link answers a reader. A paused link exists, keeps its address, and serves a 410. */
  isEnabled: boolean
  /** When a reader last opened the link, or null for a link nobody has ever reached. */
  lastViewedAt: number | null
  /** The share's own organizer folder, not the note's — see `@shared/share-selection`. */
  folderId: string | null
  /** The share's own tag names, as stored on the row. */
  tags: string[]
}

export interface ShareListItem extends ShareInfo {
  noteTitle: string
  deletedAt: number | null
  isPinned: boolean
  isStarred: boolean
}

export interface PublicNote {
  title: string
  content: string
  updatedAt: number
  createdAt: number
  author: { name: string; avatarUrl: string }
  site: { name: string }
  share: { slug: string }
}

export interface ExportBundle {

  format: string
  version: 1
  exportedAt: number
  user: { login: string; name: string }
  folders: Folder[]
  tags: Tag[]
  quickadd?: unknown
  youtube?: unknown
  scriptshub?: unknown
  notes: Note[]

  attachments: ExportAttachment[]
}

export interface ExportAttachment {
  id: string
  noteId: string | null
  filename: string
  mime: string
  size: number
  width: number | null
  height: number | null
  createdAt: number
  path: string
  sha256: string
}

export interface ImportResult {
  createdNotes: number
  updatedNotes: number
  skippedNotes: number
  createdFolders: number
  createdAttachments: number
  skippedAttachments: number
  warnings: string[]
  emailAccounts?: number
  emailMessages?: number
  emailCreatedMessages?: number
  emailSkippedMessages?: number
  emailAttachments?: number
  emailMissingAttachments?: number
  musicTracks?: number
  musicPlaylists?: number
  musicFavorites?: number
  musicHistory?: number
  musicObjects?: number
  calendarEvents?: number
  subscriptionItems?: number
  subscriptionPayments?: number
  subscriptionRules?: number
  subscriptionLabels?: number
  dryRun?: boolean
  musicPreview?: {
    tracksNew: number
    tracksExisting: number
    playlists: number
    playlistItems: number
    favorites: number
    history: number
    objects: number
    missingObjects: number
    settingsWillChange: boolean
    warnings: string[]
  }
}
