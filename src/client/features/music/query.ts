/** One small async-state hook for music pages; the project does not use a query library. */
import { useCallback, useEffect, useState } from 'react'

export type MusicQueryStatus = 'idle' | 'loading' | 'ready' | 'error'

export interface MusicQueryState<T> {
  data: T | null
  status: MusicQueryStatus
  error: string | null
  reload: () => void
}

export interface MusicQueryOptions {
  enabled?: boolean
  /** Drop `data` and `error` whenever the query is disabled; the default keeps the last answer visible. */
  clearOnDisabled?: boolean
  /** Keep the previous answer on screen while a new load runs; pass `false` when the loader's deps changed. */
  keepPreviousData?: boolean
}

/**
 * Run `loader` whenever `deps` change. The loader is deliberately not a dependency: callers pass an
 * inline closure over the same values, and requiring a memoized function would only add noise.
 *
 * `data` is only replaced by a load that was started for the current deps and was not aborted, so a
 * stale response can never overwrite a newer one. By default the last answer stays visible while the
 * next load is in flight and while the query is disabled; `keepPreviousData: false` clears it when a
 * new load starts, and `clearOnDisabled: true` clears it when `enabled` turns false. Without those
 * flags a page whose deps changed must compare its own key against `data`, as SearchPage used to.
 */
export function useMusicQuery<T>(
  loader: (signal: AbortSignal) => Promise<T>,
  deps: readonly unknown[],
  options: MusicQueryOptions = {},
): MusicQueryState<T> {
  const enabled = options.enabled ?? true
  const clearOnDisabled = options.clearOnDisabled ?? false
  const keepPreviousData = options.keepPreviousData ?? true
  const [data, setData] = useState<T | null>(null)
  const [status, setStatus] = useState<MusicQueryStatus>(enabled ? 'loading' : 'idle')
  const [error, setError] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)

  const reload = useCallback(() => setReloadKey((value) => value + 1), [])

  useEffect(() => {
    if (!enabled) {
      setStatus('idle')
      setError(null)
      if (clearOnDisabled || !keepPreviousData) setData(null)
      return
    }
    const controller = new AbortController()
    let active = true
    setStatus('loading')
    setError(null)
    if (!keepPreviousData) setData(null)
    loader(controller.signal)
      .then((value) => {
        if (!active || controller.signal.aborted) return
        setData(value)
        setStatus('ready')
      })
      .catch((reason: unknown) => {
        if (!active || controller.signal.aborted) return
        setError(reason instanceof Error ? reason.message : String(reason))
        setStatus('error')
      })
    return () => {
      active = false
      controller.abort()
    }
    // The caller owns the dependency list; the loader is intentionally excluded.

  }, [enabled, reloadKey, clearOnDisabled, keepPreviousData, ...deps])

  return { data, status, error, reload }
}
