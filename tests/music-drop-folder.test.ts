// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import {
  collectDroppedFiles,
  DropFolderLimitError,
  type DroppedEntryLike,
} from '../src/client/features/music/player/drop-folder'
import { scanFolderFiles } from '../src/client/features/music/player/folder-scan'

function fileEntry(path: string): DroppedEntryLike {
  const name = path.split('/').pop() ?? path
  return {
    name,
    fullPath: '/' + path,
    isFile: true,
    isDirectory: false,
    file: (resolve) => {
      const file = new File([new Uint8Array(4)], name, { type: 'audio/mpeg', lastModified: 1000 })
      resolve(file)
    },
  }
}

function dirEntry(fullPath: string, batches: DroppedEntryLike[][], onReads?: () => void): DroppedEntryLike {
  const name = fullPath.split('/').filter(Boolean).pop() ?? ''
  return {
    name,
    fullPath,
    isFile: false,
    isDirectory: true,
    createReader: () => {
      let index = 0
      return {
        readEntries: (resolve) => {
          onReads?.()
          const batch = batches[index] ?? []
          index += 1
          resolve(batch)
        },
      }
    },
  }
}

describe('drop folder traversal', () => {
  it('reads multi-batch readEntries chunks (100 + 100 + 20 + empty) until exhausted', async () => {
    const files = Array.from({ length: 220 }, (_, index) => fileEntry(`Album/track-${index}.mp3`))
    const batches = [files.slice(0, 100), files.slice(100, 200), files.slice(200, 220), []]
    const reads = vi.fn()
    const root = dirEntry('/Album', batches, reads)

    const collected = await collectDroppedFiles([{ webkitGetAsEntry: () => root }], [])
    expect(reads).toHaveBeenCalledTimes(4)
    expect(collected).toHaveLength(220)
    expect(collected[0]!.webkitRelativePath).toBe('Album/track-0.mp3')
    expect(collected[219]!.webkitRelativePath).toBe('Album/track-219.mp3')
  })

  it('rejects trees deeper than maxDepth and collections larger than maxFiles', async () => {
    const deepRoot = dirEntry('/L0', [[
      dirEntry('/L0/L1', [[
        dirEntry('/L0/L1/L2', [[fileEntry('L0/L1/L2/deep.mp3')]]),
      ]]),
    ]])
    await expect(collectDroppedFiles([{ webkitGetAsEntry: () => deepRoot }], [], { maxDepth: 1 }))
      .rejects.toBeInstanceOf(DropFolderLimitError)
    await expect(collectDroppedFiles([{ webkitGetAsEntry: () => deepRoot }], [], { maxDepth: 1 }))
      .rejects.toMatchObject({ kind: 'depth' })

    const manyFiles = Array.from({ length: 6 }, (_, i) => fileEntry(`Many/${i}.mp3`))
    const manyRoot = dirEntry('/Many', [manyFiles])
    await expect(collectDroppedFiles([{ webkitGetAsEntry: () => manyRoot }], [], { maxFiles: 5 }))
      .rejects.toMatchObject({ kind: 'count' })
  })

  it('gives same-named files in different folders distinct webkitRelativePath keys', async () => {
    const rootA = dirEntry('/DiscA', [[fileEntry('DiscA/01.mp3')]])
    const rootB = dirEntry('/DiscB', [[fileEntry('DiscB/01.mp3')]])
    const collected = await collectDroppedFiles([
      { webkitGetAsEntry: () => rootA },
      { webkitGetAsEntry: () => rootB },
    ], [])

    expect(collected).toHaveLength(2)
    expect(collected[0]!.name).toBe(collected[1]!.name)
    expect(collected[0]!.webkitRelativePath).not.toBe(collected[1]!.webkitRelativePath)
    const index = scanFolderFiles(collected, {}).index
    expect(Object.keys(index).sort()).toEqual(['DiscA/01.mp3', 'DiscB/01.mp3'])
  })

  it('falls back to flat dataTransfer.files when entries are not directories', async () => {
    const fallback = [new File(['x'], 'plain.mp3'), new File(['y'], 'plain2.mp3')]
    const items = [{ webkitGetAsEntry: () => null }]
    const collected = await collectDroppedFiles(items, fallback)
    expect(collected).toEqual(fallback)
  })
})
