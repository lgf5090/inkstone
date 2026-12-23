/**
 * The line diff for a large pair of files, off the main thread.
 *
 * `@codemirror/merge` renders through a viewport, but the comparison itself is a synchronous
 * algorithm; on a megabyte-sized pair it is the one step that can freeze the tab. Above the
 * threshold in `TEXT_LIMITS` the diff runs here, and the screen shows a computing state until it
 * answers. Only rows and hunks cross back; the main thread still owns the source lines.
 */
import { computeTextDiff } from '@shared/tools/compare/engine'
import type { TextCompareOptions } from '@shared/tools/compare/types'
import type { WorkerDiffResult } from './use-text-diff'

interface DiffRequest {
  id: number
  left: string
  right: string
  options: TextCompareOptions
}

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<DiffRequest>) => void) | null
  postMessage: (message: unknown) => void
}

scope.onmessage = (event: MessageEvent<DiffRequest>) => {
  const { id, left, right, options } = event.data
  try {
    const result = computeTextDiff(left, right, options)
    const payload: WorkerDiffResult = {
      rows: result.rows,
      hunks: result.hunks,
      stats: result.stats,
      changes: result.changes,
      coarse: result.coarse,
    }
    scope.postMessage({ id, ok: true, result: payload })
  } catch (error) {
    scope.postMessage({ id, ok: false, error: error instanceof Error ? error.message : 'diff-failed' })
  }
}