/** Whether the viewport is narrow enough that two editors side by side would each be unusably thin. */
import { useEffect, useState } from 'react'

export function useNarrow(maxWidth = 640): boolean {
  const [narrow, setNarrow] = useState(() => typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia(`(max-width:${maxWidth}px)`).matches)

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const query = window.matchMedia(`(max-width:${maxWidth}px)`)
    const update = () => setNarrow(query.matches)
    update()
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [maxWidth])

  return narrow
}