import type {
  InknoteAsset,
  InknoteNoteMeta,
  InknoteNotebook,
  InknotePage,
  InknotePageContent,
  InknoteSettings,
  InknoteSubject,
  InknoteTemplate,
  InknoteTextBox,
} from '@shared/inknote/types'
import type { InknoteHistoryEntry } from '../../lib/inknote/history-entry'
import type { inknoteApi } from './api'

export type InknoteSaveState = 'idle' | 'pending' | 'saving' | 'saved' | 'error' | 'offline' | 'conflict'

export interface Conflict {
  content: string
  rev: number
  updatedAt: number
}

export interface InknoteState {
  library: {
    subjects: InknoteSubject[]
    notebooks: InknoteNotebook[]
    notes: InknoteNoteMeta[]
    settings: InknoteSettings
    templates: InknoteTemplate[]
  } | null
  note: InknoteNoteMeta | null
  pages: InknotePage[]
  activePageId: string | null
  activePageIndex: number
  tabs: string[]
  contentVersion: number
  saveState: InknoteSaveState
  saveError: string | null
  offlineCacheError: boolean
  backupError: string | null
  backupRetryAt: number
  conflicts: Record<string, Conflict>
  /** Drafts left by a failed save, keyed by page id; the reader decides whether to restore. */
  drafts: Record<string, { content: InknotePageContent; savedAt: number; offline: boolean }>
  /** A replay is writing into the pages for the reader to watch; saves must not leave with it. */
  replaying: boolean
  /** Unified undo: content edits, page arrays, paper and page size share one stack. */
  undoStack: InknoteHistoryEntry[]
  redoStack: InknoteHistoryEntry[]
  applyingHistory: boolean
  loading: boolean
  opening: boolean
  error: string | null
  unauthorized: boolean
  settingsUpdatedAt: number
  initialized: boolean

  bootstrap: () => Promise<void>
  refreshLibrary: () => Promise<void>
  openNote: (id: string, pageIndex?: number) => Promise<void>
  closeNote: () => void
  closeTab: (id: string) => void
  setActivePage: (id: string) => void
  touchPage: () => void
  replacePageContent: (pageId: string, content: InknotePageContent) => void
  insertImageAsset: (noteId: string, pageId: string, asset: InknoteAsset, layerId?: string | null, sticker?: string) => Promise<boolean>
  appendText: (pageId: string, items: InknoteTextBox[]) => Promise<boolean>
  savePage: (pageId?: string) => Promise<boolean>
  saveAll: () => Promise<boolean>
  retryAutoSnapshot: () => Promise<boolean>
  createNote: (notebookId?: string, title?: string) => Promise<string | null>
  updateNoteMeta: (patch: Partial<Pick<InknoteNoteMeta, 'title' | 'notebookId' | 'paper' | 'pageWidth' | 'pageHeight' | 'colorTag' | 'pinned'>>) => Promise<boolean>
  patchNotesMeta: (ids: string[], patch: Partial<Pick<InknoteNoteMeta, 'notebookId' | 'colorTag' | 'pinned'>>) => Promise<{ changed: number; failed: number }>
  deleteNote: (id: string) => Promise<boolean>
  restoreNote: (id: string) => Promise<boolean>
  purgeNote: (id: string) => Promise<boolean>
  duplicateNote: (id: string) => Promise<string | null>
  createSubject: (name: string) => Promise<boolean>
  updateSubject: (id: string, patch: { name?: string; position?: number }) => Promise<boolean>
  deleteSubject: (id: string) => Promise<boolean>
  createNotebook: (subjectId: string, name: string, coverColor?: string, emoji?: string) => Promise<boolean>
  updateNotebook: (id: string, patch: { name?: string; coverColor?: string; emoji?: string }) => Promise<boolean>
  deleteNotebook: (id: string) => Promise<boolean>
  createPage: (afterPageId?: string) => Promise<void>
  duplicatePage: (pageId: string) => Promise<boolean>
  deletePage: (pageId: string) => Promise<boolean>
  clearPage: (pageId: string) => Promise<boolean>
  deleteBlankPages: () => Promise<number>
  reorderPages: (pageIds: string[]) => Promise<boolean>
  copyPageTo: (targetNoteId: string, pageId: string) => Promise<void>
  updateSettings: (patch: Partial<InknoteSettings>) => Promise<void>
  resetSettings: () => Promise<void>
  refreshTemplates: () => Promise<boolean>
  addTemplate: (input: Parameters<typeof inknoteApi.createTemplate>[0]) => Promise<boolean>
  removeTemplate: (id: string) => Promise<boolean>
  clearConflict: (pageId: string) => void
  restoreDrafts: () => Promise<void>
  discardDrafts: () => Promise<boolean>
  replayOfflineDrafts: () => Promise<void>
  recordContentHistory: (pageId: string, before: string, after: string, label: string) => void
  undo: () => Promise<void>
  redo: () => Promise<void>
  beginReplay: () => void
  applyReplayContent: (pageId: string, content: InknotePageContent) => void
  endReplay: (snapshot: Map<string, InknotePageContent>) => void
}
