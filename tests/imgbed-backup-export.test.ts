// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { backupArchiveBytes, exportBackupArchive, isLargeBackupArchive, type ImgbedBackupArchive } from '../src/client/features/imgbed/settings/backup-export'

function archive(count: number): ImgbedBackupArchive {
  return {
    objects: Array.from({ length: count }, (_, index) => ({
      fileId: `f${index}`,
      objectKey: `objects/f${index}`,
      thumbnailKey: `thumbs/f${index}.webp`,
      sizeBytes: 100,
    })),
  }
}

let streamedWrites = 0
function stubSavePicker(): void {
  streamedWrites = 0
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      showSaveFilePicker: async () => ({
        createWritable: async () => new WritableStream<Uint8Array>({
          write() { streamedWrites += 1 },
        }),
      }),
    },
  })
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, 'window')
  vi.unstubAllGlobals()
})

describe('imgbed backup archive export', () => {
  it('estimates archive size and flags oversized libraries', () => {
    expect(backupArchiveBytes(archive(2))).toBe(220)
    expect(isLargeBackupArchive({ objects: [{ fileId: 'big', objectKey: 'big', thumbnailKey: '', sizeBytes: 2 * 1024 * 1024 * 1024 + 1 }] })).toBe(true)
  })

  it('limits concurrency to six and reports monotonic progress', async () => {
    stubSavePicker()
    let active = 0
    let maxActive = 0
    const progress: number[] = []
    const fetcher = vi.fn(async () => {
      active += 1
      maxActive = Math.max(maxActive, active)
      await new Promise((resolve) => setTimeout(resolve, 2))
      active -= 1
      return new Response('bytes', { status: 200 })
    })
    const result = await exportBackupArchive(archive(6), {
      concurrency: 10,
      fetcher,
      onProgress: (next) => progress.push(next.completed),
    })
    expect(result.failures).toEqual([])
    expect(result.completed).toBe(12)
    expect(maxActive).toBeLessThanOrEqual(6)
    expect(progress).toEqual(Array.from({ length: 12 }, (_, index) => index + 1))
    expect(streamedWrites).toBeGreaterThan(0)
  })

  it('collects failed objects and retries only those items', async () => {
    stubSavePicker()
    const failing = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('id=f1&thumbnail=1')) return new Response('missing', { status: 500 })
      return new Response('bytes', { status: 200 })
    })
    const first = await exportBackupArchive(archive(2), { fetcher: failing, concurrency: 2 })
    expect(first.failures).toHaveLength(1)
    expect(first.failures[0]?.item).toMatchObject({ fileId: 'f1', thumbnail: true })
    const retryFetcher = vi.fn(async () => new Response('bytes', { status: 200 }))
    const retried = await exportBackupArchive(archive(2), { fetcher: retryFetcher, retryItems: first.failures.map((failure) => failure.item) })
    expect(retried.failures).toEqual([])
    expect(retried.total).toBe(1)
    expect(retryFetcher).toHaveBeenCalledTimes(1)
  })

  it('stops scheduling requests after abort', async () => {
    stubSavePicker()
    const controller = new AbortController()
    let calls = 0
    const fetcher = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
      calls += 1
      const timer = setTimeout(() => resolve(new Response('bytes', { status: 200 })), 100)
      init?.signal?.addEventListener('abort', () => {
        clearTimeout(timer)
        reject(new DOMException('Aborted', 'AbortError'))
      }, { once: true })
    }))
    const pending = exportBackupArchive(archive(10), { fetcher, concurrency: 2, signal: controller.signal })
    setTimeout(() => controller.abort(), 5)
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(calls).toBeLessThanOrEqual(2)
  })
})