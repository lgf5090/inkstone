import { useEffect } from 'react'
import type { MutableRefObject } from 'react'
import { hasOpenLayer } from '../../components/overlay'

export function useSnippetSaveShortcut(saveRef: MutableRefObject<() => void>): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 's') return
      if (hasOpenLayer()) return
      event.preventDefault()
      saveRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}
