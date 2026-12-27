import { useEffect, useRef, useState } from 'react'
import { t } from '../../../lib/i18n'
import { isImeComposing } from '../../../lib/ime'
import { Input } from '../../../components/form'

const FILTER_DEBOUNCE_MS = 350

export function GridQuickFilterCell({ column, value, pinnedLeft, onApply }: {
  column: string
  value: string
  pinnedLeft: number | null
  onApply: (column: string, value: string) => void
}) {
  const [draft, setDraft] = useState(value)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastApplied = useRef(value)

  useEffect(() => {
    if (value !== lastApplied.current) {
      lastApplied.current = value
      setDraft(value)
    }
  }, [value])

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current)
  }, [])

  const applyNow = (next: string): void => {
    if (timer.current) {
      clearTimeout(timer.current)
      timer.current = null
    }
    if (next === lastApplied.current) return
    lastApplied.current = next
    onApply(column, next)
  }

  const schedule = (next: string): void => {
    setDraft(next)
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      timer.current = null
      if (next === lastApplied.current) return
      lastApplied.current = next
      onApply(column, next)
    }, FILTER_DEBOUNCE_MS)
  }

  return (
    <th
      scope="col"
      className="border-b border-r border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-0"
      style={pinnedLeft !== null ? { position: 'sticky', left: pinnedLeft, zIndex: 25 } : undefined}
    >
      <Input
        value={draft}
        onChange={(event) => schedule(event.target.value)}
        onKeyDown={(event) => {
          if (isImeComposing(event)) return
          if (event.key === 'Enter') {
            event.preventDefault()
            applyNow(draft)
          } else if (event.key === 'Escape') {
            setDraft('')
            applyNow('')
          }
        }}
        onBlur={() => applyNow(draft)}
        placeholder={t('development.database.grid.quick_filter_placeholder')}
        aria-label={t('development.database.grid.quick_filter_label', { column })}
        className="h-7 rounded-none border-0 border-transparent bg-transparent px-1.5 text-[length:var(--text-11)] focus:border-[var(--accent)]"
      />
    </th>
  )
}