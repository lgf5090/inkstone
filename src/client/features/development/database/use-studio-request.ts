import { useCallback, useEffect, useRef } from 'react'

export interface StudioRequest {
  readonly sequence: number
  readonly signal: AbortSignal
  isCurrent(): boolean
}

export interface StudioRequestController {
  start(): StudioRequest
  cancel(): void
}

/** Owns request identity and cancellation; callers keep their own state and error handling. */
export function useStudioRequest(): StudioRequestController {
  const sequenceRef = useRef(0)
  const controllerRef = useRef<AbortController | null>(null)
  const mountedRef = useRef(true)

  const cancel = useCallback(() => {
    sequenceRef.current += 1
    const previous = controllerRef.current
    controllerRef.current = null
    previous?.abort()
  }, [])

  const start = useCallback(() => {
    const sequence = ++sequenceRef.current
    const previous = controllerRef.current
    controllerRef.current = null
    previous?.abort()

    const controller = new AbortController()
    controllerRef.current = controller
    return {
      sequence,
      signal: controller.signal,
      isCurrent: () => (
        mountedRef.current
        && controllerRef.current === controller
        && sequenceRef.current === sequence
      ),
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      cancel()
    }
  }, [cancel])

  return { start, cancel }
}
