import { useEffect, useRef } from 'react'

interface OptimizeShortcutOptions {
  enabled: boolean
  busy: boolean
  onTrigger: () => void
}

/** Registers Ctrl/Cmd+Enter only when no dialog is open and the keystroke is a fresh composition. */
export function useOptimizeShortcut({ enabled, busy, onTrigger }: OptimizeShortcutOptions): void {
  const triggerRef = useRef(onTrigger)
  triggerRef.current = onTrigger

  useEffect(() => {
    if (!enabled) return
    const handleKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key !== 'Enter' || event.shiftKey || event.altKey) return
      if (event.isComposing || event.repeat || event.defaultPrevented) return
      if (document.querySelector('[role="dialog"]')) return
      const target = event.target instanceof HTMLElement ? event.target : null
      if (target && !target.closest('textarea, input') && target.closest('button, a, select, [contenteditable="true"]')) return
      event.preventDefault()
      if (!busy) triggerRef.current()
    }
    document.addEventListener('keydown', handleKey)
    return () => document.removeEventListener('keydown', handleKey)
  }, [enabled, busy])
}