// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  commitFolderScanFiles,
  loadFolderScanIndex,
  saveFolderScanIndex,
  scanFolderFiles,
} from '../src/client/features/music/player/folder-scan'
import { buildFolderRescanPreview } from '../src/client/features/music/pages/parts/UploadsPageParts'

vi.mock('../src/client/features/music/upload-metadata', () => ({
  parseUploadMetadata: vi.fn(async () => ({ ok: false })),
}))

function audioFile(path: string, size: number, lastModified: number): File {
  const file = new File([new Uint8Array(size)], path.split('/').pop() ?? path, { type: 'audio/mpeg', lastModified })
  Object.defineProperty(file, 'webkitRelativePath', { value: path, configurable: true })
  return file
}

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  localStorage.clear()
  vi.restoreAllMocks()
})

describe('two-phase folder index commit', () => {
  it('commits only finished uploads; partial failure, cancellation and next scan keep uncommitted items', () => {
    const a = audioFile('Album/a.mp3', 10, 100)
    const b = audioFile('Album/b.mp3', 20, 200)
    const c = audioFile('Album/c.mp3', 30, 300)

    const firstScan = scanFolderFiles([a, b, c], loadFolderScanIndex())
    expect(firstScan.changed).toHaveLength(3)
    // Scanning alone writes nothing to localStorage.
    expect(loadFolderScanIndex()).toEqual({})

    // Only a finished uploading: b failed, c was cancelled.
    expect(commitFolderScanFiles([a])).toBe(true)
    expect(Object.keys(loadFolderScanIndex())).toEqual(['Album/a.mp3'])

    const secondScan = scanFolderFiles([a, b, c], loadFolderScanIndex())
    expect(secondScan.changed.map((file) => file.name)).toEqual(['b.mp3', 'c.mp3'])
    expect(secondScan.skipped).toBe(1)

    // Cancelled files never touch the persisted index when commit is not called for them.
    expect(commitFolderScanFiles([])).toBe(true)
    expect(loadFolderScanIndex()).toHaveProperty(['Album/a.mp3'])
    expect(Object.keys(loadFolderScanIndex())).toHaveLength(1)

    // Once b finishes later it commits its fingerprint.
    expect(commitFolderScanFiles([b])).toBe(true)
    const thirdScan = scanFolderFiles([a, b, c], loadFolderScanIndex())
    expect(thirdScan.changed.map((file) => file.name)).toEqual(['c.mp3'])
  })

  it('returns false instead of throwing when localStorage quota is full and keeps prior index intact', () => {
    const a = audioFile('Album/a.mp3', 10, 100)
    expect(commitFolderScanFiles([a])).toBe(true)
    const before = localStorage.getItem('inkstone.music.folder-scan.v1')

    const quotaStorage: Pick<Storage, 'getItem' | 'setItem'> = {
      getItem: (key) => localStorage.getItem(key),
      setItem: () => { throw new DOMException('Storage quota exceeded', 'QuotaExceededError') },
    }
    const b = audioFile('Album/b.mp3', 20, 200)
    expect(commitFolderScanFiles([b], quotaStorage)).toBe(false)
    expect(saveFolderScanIndex({ 'Album/b.mp3': { size: 20, lastModified: 200 } }, quotaStorage)).toBe(false)
    // Real localStorage key untouched by the failed write.
    expect(localStorage.getItem('inkstone.music.folder-scan.v1')).toBe(before)
  })

  it('previews added/modified/unchanged diffs without mutating the saved index', () => {
    const a1 = audioFile('Album/a.mp3', 10, 100)
    const b1 = audioFile('Album/b.mp3', 20, 100)
    expect(commitFolderScanFiles([a1, b1])).toBe(true)
    const storedBefore = localStorage.getItem('inkstone.music.folder-scan.v1')

    const a2 = audioFile('Album/a.mp3', 10, 100)
    const b2 = audioFile('Album/b.mp3', 25, 150)
    const c1 = audioFile('Album/c.mp3', 30, 300)
    const preview = buildFolderRescanPreview([a2, b2, c1])
    expect(preview).toMatchObject({ addedCount: 1, modifiedCount: 1, unchangedCount: 1 })
    expect(preview.changed.map((file) => file.name).sort()).toEqual(['b.mp3', 'c.mp3'])
    expect(localStorage.getItem('inkstone.music.folder-scan.v1')).toBe(storedBefore)
  })
})
