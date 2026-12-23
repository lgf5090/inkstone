/**
 * Bounded, de-duplicated batch work for downloads and drive transfers.
 *
 * The helper is deliberately small: it owns queueing, cancellation and progress, while each caller
 * keeps its own request and eligibility rules.
 */
export interface BatchTaskResult<T> {
  completed: number
  failed: Array<{ item: T; error: unknown }>
  cancelled: boolean
}

export interface BatchRunOptions<T> {
  concurrency: number
  signal?: AbortSignal
  onProgress?: (progress: { completed: number; failed: number; total: number }) => void
  run: (item: T) => Promise<void>
}

export function uniqueTracksByIdentity<T extends { provider: string; providerId: string }>(tracks: readonly T[]): T[] {
  const seen = new Set<string>()
  return tracks.filter((track) => {
    const key = `${track.provider}:${track.providerId}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export async function runBatch<T>(items: readonly T[], options: BatchRunOptions<T>): Promise<BatchTaskResult<T>> {
  const queue = [...items]
  const failed: Array<{ item: T; error: unknown }> = []
  let completed = 0
  const total = queue.length
  const workers = Math.max(1, Math.min(Math.trunc(options.concurrency) || 1, Math.max(1, total)))
  await Promise.all(Array.from({ length: workers }, async () => {
    for (;;) {
      if (options.signal?.aborted) return
      const item = queue.shift()
      if (item === undefined) return
      try {
        await options.run(item)
        completed++
      } catch (error) {
        failed.push({ item, error })
      }
      options.onProgress?.({ completed, failed: failed.length, total })
    }
  }))
  return { completed, failed, cancelled: Boolean(options.signal?.aborted) }
}