/** The Inknote client store: the library, one open note, page saves and optimistic metadata. */
import { create } from 'zustand'
import { inknoteApi } from './api'
import { createCoverManager } from './cover'
import { createAutoBackup } from './auto-backup'
import { DEFAULT_INKNOTE_SETTINGS } from '@shared/inknote/constants'
import type { InknoteState } from './store-types'
import { message } from './inknote-store-support'
import { createInknoteStoreHelpers } from './inknote-store-helpers'
import type { InknoteActionContext } from './inknote-actions-context'
import { createInknoteLibraryActions } from './inknote-actions-library'
import { createInknoteNoteActions } from './inknote-actions-notes'
import { createInknotePageActions } from './inknote-actions-pages'
import { createInknoteTaxonomyActions } from './inknote-actions-taxonomy'
import { createInknoteHistoryActions } from './inknote-actions-history'

export type { InknoteSaveState } from './store-types'

const covers = createCoverManager(
  (noteId, blob) => inknoteApi.uploadAsset(new File([blob], 'cover.jpg', { type: 'image/jpeg' }), 'cover', noteId),
  (noteId, asset) => useInknoteStore.setState((state) => ({
    note: state.note?.id === noteId ? { ...state.note, coverAssetId: asset.id, coverUrl: asset.url } : state.note,
    library: state.library
      ? { ...state.library, notes: state.library.notes.map((entry) => entry.id === noteId ? { ...entry, coverAssetId: asset.id, coverUrl: asset.url } : entry) }
      : state.library,
  })),
)

const autoBackup = createAutoBackup(
  () => inknoteApi.createSnapshot('auto'),
  (backupError, backupRetryAt) => useInknoteStore.setState({ backupError, backupRetryAt }),
  message,
)

export const useInknoteStore = create<InknoteState>((set, get) => {
  const helpers = createInknoteStoreHelpers(set, get, { covers, autoBackup })
  const context: InknoteActionContext = { set, get, autoBackup, ...helpers }
  return {
    library: null,
    note: null,
    pages: [],
    activePageId: null,
    activePageIndex: 0,
    tabs: [],
    contentVersion: 0,
    saveState: 'idle',
    saveError: null,
    offlineCacheError: false,
    backupError: autoBackup.initialError,
    backupRetryAt: autoBackup.initialRetryAt,
    conflicts: {},
    drafts: {},
    replaying: false,
    undoStack: [],
    redoStack: [],
    applyingHistory: false,
    loading: false,
    opening: false,
    error: null,
    settingsUpdatedAt: 0,
    initialized: false,
    unauthorized: false,
    ...createInknoteLibraryActions(context),
    ...createInknoteNoteActions(context),
    ...createInknotePageActions(context),
    ...createInknoteTaxonomyActions(context),
    ...createInknoteHistoryActions(context),
  }
})

export function useInknoteSettings() {
  return useInknoteStore((state) => state.library?.settings ?? DEFAULT_INKNOTE_SETTINGS)
}

