/**
 * Device-local music session: read-only directory connections, incremental scans and blob playback.
 *
 * Files never leave the device and never enter the server library. Directory handles and scan
 * metadata are saved in IndexedDB so the next visit only needs a permission restore; multi-file
 * fallback selections live only in this tab. Removing a connection only unlinks it in the browser
 * and never calls any filesystem write or delete API.
 */
import { create } from 'zustand'
import type { MusicLyricResponse } from '@shared/music/api'
import { MUSIC_MIME_BY_FORMAT } from '@shared/music/constants'
import { randomLocalId } from '../../../lib/random-id'
import { logger } from '../logger'
import { musicText } from '../components/labels'
import {
  clearLocalDirectoryRecords,
  deleteLocalDirectoryRecord,
  listLocalDirectoryRecords,
  localDevicePersistenceAvailable,
  saveLocalDirectoryRecord,
} from './indexeddb'
import {
  localDeviceAudioUrl,
  registerLocalDeviceAudioUrl,
  registerLocalDeviceCoverUrl,
  revokeAllLocalDeviceUrls,
  revokeLocalDeviceAudioTrackUrl,
  revokeLocalDeviceCoverTrackUrl,
} from './blob-urls'
import { collectLocalDirectoryFiles, scanLocalDeviceSources, storedEntryOf } from './scan'
import {
  LOCAL_DEVICE_SOURCE,
  type LocalDeviceDirectory,
  type LocalDeviceDirectoryHandleLike,
  type LocalDeviceEntry,
  type LocalDeviceFileHandleLike,
  type LocalDevicePermission,
  type StoredLocalDirectoryRecord,
  type StoredLocalEntry,
} from './types'
import type { MusicTrack } from '@shared/music/model'

export { isLocalDeviceTrackId } from './scan'

export interface LocalDeviceActionResult {
  ok: boolean
  error: string | null
}

interface LocalDeviceState {
  directories: LocalDeviceDirectory[]
  tracks: MusicTrack[]
  ready: boolean
  error: string | null
  initialize: () => Promise<void>
  connectDirectory: () => Promise<LocalDeviceActionResult>
  connectFiles: (files: readonly File[]) => Promise<LocalDeviceActionResult>
  restorePermission: (directoryId: string) => Promise<LocalDeviceActionResult>
  rescanDirectory: (directoryId: string) => Promise<LocalDeviceActionResult>
  removeDirectory: (directoryId: string) => Promise<void>
  clearAll: () => Promise<void>
  removeTracks: (trackIds: readonly string[]) => void
}

type PickerWindow = Window & {
  showDirectoryPicker?: (options?: { id?: string; mode?: 'read' }) => Promise<FileSystemDirectoryHandle>
}

const entriesByTrackId = new Map<string, LocalDeviceEntry>()
const storedEntriesByDirectory = new Map<string, StoredLocalEntry[]>()
const directoryHandles = new Map<string, LocalDeviceDirectoryHandleLike>()
const filesByTrackId = new Map<string, File>()
const fileHandlesByTrackId = new Map<string, LocalDeviceFileHandleLike>()

let initializePromise: Promise<void> | null = null

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function queryPermissionOf(handle: LocalDeviceDirectoryHandleLike): Promise<LocalDevicePermission> {
  if (typeof handle.queryPermission !== 'function') return 'granted'
  try {
    const state = await handle.queryPermission({ mode: 'read' })
    return state === 'granted' ? 'granted' : state === 'denied' ? 'denied' : 'prompt'
  } catch (error) {
    logger.warn('music/local-device/store', '[inkstone] Local directory permission query failed:', error)
    return 'prompt'
  }
}

export function getLocalDeviceLyric(trackId: string): MusicLyricResponse | null {
  const entry = entriesByTrackId.get(trackId)
  if (!entry) return null
  return {
    lrc: entry.lrcText,
    tlyric: entry.tlyricText,
    yrc: '',
    source: LOCAL_DEVICE_SOURCE,
    fetchedAt: Date.now(),
  }
}

export async function resolveLocalDevicePlaybackUrl(trackId: string): Promise<string | null> {
  const cached = localDeviceAudioUrl(trackId)
  if (cached) return cached
  const entry = entriesByTrackId.get(trackId)
  if (!entry) return null
  const handle = fileHandlesByTrackId.get(trackId)
  let file: File | null = null
  try {
    file = handle ? await handle.getFile() : filesByTrackId.get(trackId) ?? null
  } catch (error) {
    logger.warn('music/local-device/store', '[inkstone] Local file could not be read for playback:', error)
    return null
  }
  if (!file) return null
  const mime = file.type || (MUSIC_MIME_BY_FORMAT as Record<string, string>)[entry.track.format] || ''
  const blob = mime && file.type !== mime ? file.slice(0, file.size, mime) : file
  return registerLocalDeviceAudioUrl(trackId, blob) || null
}

export const useLocalDeviceStore = create<LocalDeviceState>((set, get) => {
  const updateDirectory = (directoryId: string, patch: Partial<LocalDeviceDirectory>): void => {
    set((state) => ({
      directories: state.directories.map((directory) => (
        directory.id === directoryId ? { ...directory, ...patch } : directory
      )),
    }))
  }

  const collectTracks = (): MusicTrack[] => {
    const order = new Map(get().directories.map((directory, index) => [directory.id, index]))
    return [...entriesByTrackId.values()]
      .sort((left, right) => (
        (order.get(left.directoryId) ?? 0) - (order.get(right.directoryId) ?? 0)
        || left.relativePath.localeCompare(right.relativePath)
      ))
      .map((entry) => entry.track)
  }

  const applyEntries = (directoryId: string, nextEntries: readonly LocalDeviceEntry[]): void => {
    const nextIds = new Set(nextEntries.map((entry) => entry.track.id))
    const previousIds: string[] = []
    for (const [trackId, entry] of entriesByTrackId) {
      if (entry.directoryId === directoryId) previousIds.push(trackId)
    }
    for (const trackId of previousIds) {
      if (nextIds.has(trackId)) continue
      revokeLocalDeviceAudioTrackUrl(trackId)
      revokeLocalDeviceCoverTrackUrl(trackId)
      entriesByTrackId.delete(trackId)
      filesByTrackId.delete(trackId)
      fileHandlesByTrackId.delete(trackId)
    }
    for (const entry of nextEntries) {
      const previous = entriesByTrackId.get(entry.track.id)
      if (previous && (
        previous.size !== entry.size
        || previous.lastModified !== entry.lastModified
        || previous.lrcSignature !== entry.lrcSignature
        || previous.coverSignature !== entry.coverSignature
      )) {
        revokeLocalDeviceAudioTrackUrl(entry.track.id)
      }
      entriesByTrackId.set(entry.track.id, entry)
      filesByTrackId.set(entry.track.id, entry.file)
      if (entry.fileHandle) fileHandlesByTrackId.set(entry.track.id, entry.fileHandle)
      else fileHandlesByTrackId.delete(entry.track.id)
    }
  }

  const createCoverUrl = (trackId: string, blob: Blob): string => {
    const existing = entriesByTrackId.get(trackId)
    if (existing && existing.coverBlob === blob && existing.track.coverUrl) return existing.track.coverUrl
    return registerLocalDeviceCoverUrl(trackId, blob)
  }

  const persistDirectoryRecord = async (record: StoredLocalDirectoryRecord): Promise<boolean> => {
    if (!localDevicePersistenceAvailable()) return true
    try {
      await saveLocalDirectoryRecord(record)
      return true
    } catch (error) {
      logger.warn('music/local-device/store', '[inkstone] Local directory access could not be saved:', error)
      return false
    }
  }

  const scanDirectory = async (
    directoryId: string,
    handle: LocalDeviceDirectoryHandleLike,
  ): Promise<LocalDeviceActionResult> => {
    const directory = get().directories.find((item) => item.id === directoryId)
    const previousEntries = storedEntriesByDirectory.get(directoryId) ?? []
    updateDirectory(directoryId, { scanning: true, error: null })
    try {
      const collection = await collectLocalDirectoryFiles(handle)
      const previous = new Map(previousEntries.map((entry) => [entry.relativePath, entry]))
      const result = await scanLocalDeviceSources({
        directoryId,
        sources: collection.sources,
        previous,
        createCoverUrl,
        truncated: collection.truncated,
        skipped: collection.skipped,
      })
      if (!get().directories.some((item) => item.id === directoryId)) {
        for (const entry of result.entries) revokeLocalDeviceCoverTrackUrl(entry.track.id)
        return { ok: false, error: musicText('music.local.device_removed_during_scan') }
      }
      applyEntries(directoryId, result.entries)
      const record: StoredLocalDirectoryRecord = {
        id: directoryId,
        name: handle.name,
        handle,
        addedAt: directory?.addedAt ?? Date.now(),
        updatedAt: Date.now(),
        entries: result.entries.map(storedEntryOf),
      }
      storedEntriesByDirectory.set(directoryId, record.entries)
      const persisted = await persistDirectoryRecord(record)
      updateDirectory(directoryId, {
        permission: 'granted',
        lastScanAt: Date.now(),
        fileCount: result.entries.length,
        error: null,
        scanning: false,
        summary: result.summary,
      })
      if (persisted) set({ tracks: collectTracks(), error: null })
      else set({ tracks: collectTracks(), error: musicText('music.local.device_persist_failed') })
      return { ok: true, error: persisted ? null : musicText('music.local.device_persist_failed') }
    } catch (error) {
      const message = errorMessageOf(error)
      logger.warn('music/local-device/store', '[inkstone] Local directory scan failed:', error)
      updateDirectory(directoryId, { scanning: false, error: message })
      const persisted = await persistDirectoryRecord({
        id: directoryId,
        name: handle.name,
        handle,
        addedAt: directory?.addedAt ?? Date.now(),
        updatedAt: Date.now(),
        entries: previousEntries,
      })
      set({ error: persisted ? message : musicText('music.local.device_persist_failed') })
      return { ok: false, error: message }
    }
  }

  return {
    directories: [],
    tracks: [],
    ready: false,
    error: null,

    async initialize() {
      if (initializePromise) return initializePromise
      initializePromise = (async () => {
        if (!localDevicePersistenceAvailable()) {
          set({ ready: true })
          return
        }
        try {
          const records = await listLocalDirectoryRecords()
          records.sort((left, right) => left.addedAt - right.addedAt)
          const directories: LocalDeviceDirectory[] = []
          const grantedIds: string[] = []
          for (const record of records) {
            directoryHandles.set(record.id, record.handle)
            storedEntriesByDirectory.set(record.id, record.entries)
            const permission = await queryPermissionOf(record.handle)
            directories.push({
              id: record.id,
              name: record.name,
              kind: 'directory',
              permission,
              addedAt: record.addedAt,
              lastScanAt: record.updatedAt || null,
              fileCount: record.entries.length,
              error: null,
              scanning: permission === 'granted',
              summary: null,
            })
            if (permission === 'granted') grantedIds.push(record.id)
          }
          set({ directories, ready: true })
          for (const directoryId of grantedIds) {
            const handle = directoryHandles.get(directoryId)
            if (!handle) continue
            await scanDirectory(directoryId, handle)
          }
        } catch (error) {
          logger.warn('music/local-device/store', '[inkstone] Saved local directory accesses could not be loaded:', error)
          set({ ready: true, error: musicText('music.local.device_restore_failed') })
        }
      })()
      return initializePromise
    },

    async connectDirectory() {
      const picker = typeof window !== 'undefined'
        ? (window as unknown as PickerWindow).showDirectoryPicker
        : undefined
      if (typeof picker !== 'function') {
        const error = musicText('music.local.device_unsupported')
        set({ error })
        return { ok: false, error }
      }
      let handle: FileSystemDirectoryHandle
      try {
        handle = await picker.call(window, { id: 'inkstone-music-local', mode: 'read' })
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return { ok: true, error: null }
        const message = errorMessageOf(error)
        logger.warn('music/local-device/store', '[inkstone] Local directory picker failed:', error)
        set({ error: message })
        return { ok: false, error: message }
      }
      const like = handle as unknown as LocalDeviceDirectoryHandleLike
      for (const [existingId, existing] of directoryHandles) {
        if (existing.isSameEntry && await existing.isSameEntry(handle).catch(() => false)) {
          return get().rescanDirectory(existingId)
        }
      }
      const id = randomLocalId('local-dir')
      const now = Date.now()
      directoryHandles.set(id, like)
      storedEntriesByDirectory.set(id, [])
      set((state) => ({
        directories: [
          ...state.directories,
          {
            id,
            name: handle.name,
            kind: 'directory',
            permission: 'granted',
            addedAt: now,
            lastScanAt: null,
            fileCount: 0,
            error: null,
            scanning: true,
            summary: null,
          },
        ],
      }))
      return scanDirectory(id, like)
    },

    async connectFiles(files) {
      const unique = new Map<string, File>()
      for (const file of files) {
        const relativePath = file.webkitRelativePath || file.name
        if (!unique.has(relativePath)) unique.set(relativePath, file)
      }
      const sources = [...unique.entries()].map(([relativePath, file]) => ({ relativePath, file }))
      if (sources.length === 0) return { ok: true, error: null }
      const id = randomLocalId('local-files')
      const result = await scanLocalDeviceSources({
        directoryId: id,
        sources,
        previous: new Map(),
        createCoverUrl,
      })
      if (result.entries.length === 0) {
        const error = musicText('music.local.device_no_audio')
        set({ error })
        return { ok: false, error }
      }
      applyEntries(id, result.entries)
      set((state) => ({
        directories: [
          ...state.directories,
          {
            id,
            name: musicText('music.local.device_files_group'),
            kind: 'files',
            permission: 'granted',
            addedAt: Date.now(),
            lastScanAt: Date.now(),
            fileCount: result.entries.length,
            error: null,
            scanning: false,
            summary: result.summary,
          },
        ],
      }))
      set({ tracks: collectTracks(), error: null })
      return { ok: true, error: null }
    },

    async restorePermission(directoryId) {
      const handle = directoryHandles.get(directoryId)
      if (!handle) {
        const error = musicText('music.local.device_missing_directory')
        set({ error })
        return { ok: false, error }
      }
      let permission: LocalDevicePermission
      try {
        permission = typeof handle.requestPermission === 'function'
          ? await handle.requestPermission({ mode: 'read' }).then((state) => (
              state === 'granted' ? 'granted' : state === 'denied' ? 'denied' : 'prompt'
            ))
          : await queryPermissionOf(handle)
      } catch (error) {
        const message = errorMessageOf(error)
        logger.warn('music/local-device/store', '[inkstone] Local directory permission request failed:', error)
        updateDirectory(directoryId, { permission: 'prompt', error: message })
        set({ error: message })
        return { ok: false, error: message }
      }
      if (permission !== 'granted') {
        const error = musicText('music.local.device_permission_denied')
        updateDirectory(directoryId, { permission, error })
        set({ error })
        return { ok: false, error }
      }
      updateDirectory(directoryId, { permission: 'granted', error: null })
      return scanDirectory(directoryId, handle)
    },

    async rescanDirectory(directoryId) {
      const directory = get().directories.find((item) => item.id === directoryId)
      const handle = directoryHandles.get(directoryId)
      if (!directory || !handle) {
        const error = musicText('music.local.device_missing_directory')
        set({ error })
        return { ok: false, error }
      }
      if (directory.scanning) return { ok: true, error: null }
      const permission = await queryPermissionOf(handle)
      if (permission !== 'granted') {
        const error = musicText('music.local.device_permission_required')
        updateDirectory(directoryId, { permission, error })
        set({ error })
        return { ok: false, error }
      }
      updateDirectory(directoryId, { permission })
      return scanDirectory(directoryId, handle)
    },

    async removeDirectory(directoryId) {
      const directory = get().directories.find((item) => item.id === directoryId)
      for (const [trackId, entry] of [...entriesByTrackId]) {
        if (entry.directoryId !== directoryId) continue
        revokeLocalDeviceAudioTrackUrl(trackId)
        revokeLocalDeviceCoverTrackUrl(trackId)
        entriesByTrackId.delete(trackId)
        filesByTrackId.delete(trackId)
        fileHandlesByTrackId.delete(trackId)
      }
      storedEntriesByDirectory.delete(directoryId)
      directoryHandles.delete(directoryId)
      set((state) => ({
        directories: state.directories.filter((item) => item.id !== directoryId),
        tracks: collectTracks(),
      }))
      if (directory?.kind === 'directory' && localDevicePersistenceAvailable()) {
        try {
          await deleteLocalDirectoryRecord(directoryId)
        } catch (error) {
          logger.warn('music/local-device/store', '[inkstone] Local directory access record could not be removed:', error)
          set({ error: musicText('music.local.device_persist_failed') })
        }
      }
    },

    async clearAll() {
      revokeAllLocalDeviceUrls()
      entriesByTrackId.clear()
      filesByTrackId.clear()
      fileHandlesByTrackId.clear()
      storedEntriesByDirectory.clear()
      directoryHandles.clear()
      set({ directories: [], tracks: [], error: null })
      if (localDevicePersistenceAvailable()) {
        try {
          await clearLocalDirectoryRecords()
        } catch (error) {
          logger.warn('music/local-device/store', '[inkstone] Local directory access records could not be cleared:', error)
          set({ error: musicText('music.local.device_persist_failed') })
        }
      }
    },

    removeTracks(trackIds) {
      for (const trackId of trackIds) {
        const entry = entriesByTrackId.get(trackId)
        if (!entry) continue
        revokeLocalDeviceAudioTrackUrl(trackId)
        revokeLocalDeviceCoverTrackUrl(trackId)
        entriesByTrackId.delete(trackId)
        filesByTrackId.delete(trackId)
        fileHandlesByTrackId.delete(trackId)
      }
      set((state) => {
        const counts = new Map<string, number>()
        for (const entry of entriesByTrackId.values()) {
          counts.set(entry.directoryId, (counts.get(entry.directoryId) ?? 0) + 1)
        }
        return {
          directories: state.directories.map((directory) => ({
            ...directory,
            fileCount: counts.get(directory.id) ?? 0,
          })),
          tracks: collectTracks(),
        }
      })
    },
  }
})
