import type { MusicTrack } from '@shared/music/model'

/** Marker stored in `MusicTrack.source` for files read directly from the reader's device. */
export const LOCAL_DEVICE_SOURCE = 'local-device'

export type LocalDevicePermission = 'granted' | 'prompt' | 'denied'

export interface LocalDeviceFileHandleLike {
  name: string
  kind?: 'file'
  getFile: () => Promise<File>
}

export interface LocalDeviceDirectoryHandleLike {
  name: string
  kind?: 'directory'
  values?: () => AsyncIterable<LocalDeviceFileHandleLike | LocalDeviceDirectoryHandleLike>
  entries?: () => AsyncIterable<[string, LocalDeviceFileHandleLike | LocalDeviceDirectoryHandleLike]>
  isSameEntry?: (other: unknown) => Promise<boolean>
  queryPermission?: (descriptor?: { mode?: 'read' | 'readwrite' }) => Promise<PermissionState>
  requestPermission?: (descriptor?: { mode?: 'read' | 'readwrite' }) => Promise<PermissionState>
}

export interface LocalDeviceScanSummary {
  added: number
  updated: number
  unchanged: number
  removed: number
  skipped: number
  truncated: boolean
}

export interface LocalDeviceDirectory {
  id: string
  name: string
  kind: 'directory' | 'files'
  permission: LocalDevicePermission
  addedAt: number
  lastScanAt: number | null
  fileCount: number
  error: string | null
  scanning: boolean
  summary: LocalDeviceScanSummary | null
}

/** Metadata cached in IndexedDB so an unchanged file is not parsed again on the next scan. */
export interface StoredLocalEntry {
  relativePath: string
  size: number
  lastModified: number
  lrcSignature: string
  coverSignature: string
  /** Track snapshot without a blob cover URL; the URL is recreated when the directory is loaded. */
  track: MusicTrack
  lrcText: string
  tlyricText: string
  coverBlob: Blob | null
}

export interface LocalDeviceEntry {
  track: MusicTrack
  directoryId: string
  relativePath: string
  lrcText: string
  tlyricText: string
  coverBlob: Blob | null
  size: number
  lastModified: number
  lrcSignature: string
  coverSignature: string
  file: File
  fileHandle?: LocalDeviceFileHandleLike
}

export interface StoredLocalDirectoryRecord {
  id: string
  name: string
  handle: LocalDeviceDirectoryHandleLike
  addedAt: number
  updatedAt: number
  entries: StoredLocalEntry[]
}
