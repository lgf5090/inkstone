import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * A short-lived "just copied" marker for buttons that swap their icon for a moment.
 *
 * The old hand-rolled `setTimeout(() => setState(null), 2000)` calls were never cleared: clicking twice
 * left the first timer running, and unmounting the view left a timer writing to a dead component. This
 * clears the pending timer on every re-flash and on unmount.
 */
export function useTransientValue<T>(durationMs = 2000): [T | null, (value: T) => void] {
  const [value, setValue] = useState<T | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const clear = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  useEffect(() => clear, [clear])

  const flash = useCallback(
    (next: T) => {
      clear()
      setValue(next)
      timerRef.current = setTimeout(() => {
        timerRef.current = null
        setValue(null)
      }, durationMs)
    },
    [clear, durationMs],
  )

  return [value, flash]
}