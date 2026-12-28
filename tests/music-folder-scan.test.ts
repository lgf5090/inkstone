import { describe, expect, it } from 'vitest'
import {
  commitFolderScanFiles,
  loadFolderScanIndex,
  sanitizeFolderScanIndex,
  saveFolderScanIndex,
  scanFolderFiles,
} from '../src/client/features/music/player/folder-scan'

function makeFile(path: string, size: number, lastModified: number): File {
  const file = new File([new Uint8Array(size)], path.split('/').pop() || path)
  Object.defineProperty(file, 'webkitRelativePath', { value: path })
  Object.defineProperty(file, 'lastModified', { value: lastModified })
  return file
}

describe('folder scan index', () => {
  it('queues new and changed audio files while skipping unchanged ones', () => {
    const first = scanFolderFiles([
      makeFile('Album/01.mp3', 10, 100),
      makeFile('Album/02.flac', 20, 100),
      makeFile('Album/cover.jpg', 5, 100),
    ], {})
    expect(first.changed.map((file) => file.name)).toEqual(['01.mp3', '02.flac'])
    expect(first.skipped).toBe(0)

    const second = scanFolderFiles([
      makeFile('Album/01.mp3', 10, 100),
      makeFile('Album/02.flac', 21, 200),
      makeFile('Album/03.m4a', 30, 300),
    ], first.index)
    expect(second.changed.map((file) => file.name)).toEqual(['02.flac', '03.m4a'])
    expect(second.skipped).toBe(1)
  })

  it('sanitizes stored indexes and survives malformed storage', () => {
    expect(sanitizeFolderScanIndex({ 'a.mp3': { size: 1, lastModified: 2 }, bad: { size: -1, lastModified: 2 } })).toEqual({
      'a.mp3': { size: 1, lastModified: 2 },
    })
    const map = new Map<string, string>()
    const store = {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => { map.set(key, value) },
    }
    expect(saveFolderScanIndex({ 'a.mp3': { size: 1, lastModified: 2 } }, store)).toBe(true)
    expect(loadFolderScanIndex(store)).toEqual({ 'a.mp3': { size: 1, lastModified: 2 } })
    store.setItem('inkstone.music.folder-scan.v1', '{bad')
    expect(loadFolderScanIndex(store)).toEqual({})
  })

  it('commits fingerprints only for files that finished uploading', () => {
    const map = new Map<string, string>()
    const store = {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => { map.set(key, value) },
    }
    const uploaded = makeFile('Album/01.mp3', 10, 100)
    const failed = makeFile('Album/02.mp3', 20, 200)
    scanFolderFiles([uploaded, failed], {})
    // Scanning alone writes nothing, so failed or cancelled files are still candidates next time.
    expect(loadFolderScanIndex(store)).toEqual({})
    expect(commitFolderScanFiles([uploaded], store)).toBe(true)
    expect(loadFolderScanIndex(store)).toEqual({ 'Album/01.mp3': { size: 10, lastModified: 100 } })
    const rescan = scanFolderFiles([uploaded, failed], loadFolderScanIndex(store))
    expect(rescan.changed.map((file) => file.name)).toEqual(['02.mp3'])
    expect(rescan.skipped).toBe(1)
  })
})