import { useEffect, useRef } from 'react'
import { usePasswordVaultStore } from './store'
import { flushPendingPasswordSaves } from './utils/pending-save'

export const DEFAULT_AUTO_LOCK_TIMEOUT = 5 * 60 * 1000 // 5 minutes

/**
 * Locks the vault after `timeoutMs` without interaction.
 *
 * Leaving the tab starts the countdown; returning after at least `timeoutMs` locks before the next
 * interaction, while a short switch keeps the unlocked session. `visibilitychange` covers tab
 * switches that never fire `blur`, and activity re-arms the idle timer.
 */
export function useAutoLock(timeoutMs = DEFAULT_AUTO_LOCK_TIMEOUT) {
  const isUnlocked = usePasswordVaultStore((s) => s.isUnlocked)
  const lock = usePasswordVaultStore((s) => s.lock)

  const blurTimeRef = useRef<number | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (!isUnlocked) {
      if (timerRef.current) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
      blurTimeRef.current = null
      return
    }

    // Flush the debounced editor save with the key still present, then drop the key.
    const lockAfterFlush = () => {
      void flushPendingPasswordSaves().finally(() => {
        lock()
      })
    }

    const arm = () => {
      if (timerRef.current) clearTimeout(timerRef.current)
      timerRef.current = setTimeout(() => {
        lockAfterFlush()
      }, timeoutMs)
    }

    const handleBlur = () => {
      blurTimeRef.current = Date.now()
      arm()
    }

    const handleFocus = () => {
      if (blurTimeRef.current) {
        const elapsed = Date.now() - blurTimeRef.current
        if (elapsed >= timeoutMs) {
          lockAfterFlush()
        }
      }
      if (timerRef.current) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
      blurTimeRef.current = null
      arm()
    }

    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') handleBlur()
      else handleFocus()
    }

    const handleActivity = () => {
      arm()
    }

    window.addEventListener('blur', handleBlur)
    window.addEventListener('focus', handleFocus)
    document.addEventListener('visibilitychange', handleVisibility)
    window.addEventListener('pointerdown', handleActivity, { passive: true })
    window.addEventListener('keydown', handleActivity)
    arm()

    return () => {
      window.removeEventListener('blur', handleBlur)
      window.removeEventListener('focus', handleFocus)
      document.removeEventListener('visibilitychange', handleVisibility)
      window.removeEventListener('pointerdown', handleActivity)
      window.removeEventListener('keydown', handleActivity)
      if (timerRef.current) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }
  }, [isUnlocked, lock, timeoutMs])
}
