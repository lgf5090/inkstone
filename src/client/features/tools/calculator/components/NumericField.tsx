import { useEffect, useRef, useState } from 'react'
import { Input } from '../../../../components/form'
import { isImeComposing } from '../../../../lib/ime'

export function NumericField({
  value,
  onCommit,
  validate,
  label,
  className,
  testId,
}: {
  value: number
  onCommit: (value: number) => void
  validate?: (value: number) => boolean
  label: string
  className?: string
  testId?: string
}) {
  const [draft, setDraft] = useState(String(value))
  const skipCommitRef = useRef(false)

  useEffect(() => {
    setDraft(String(value))
  }, [value])

  const commit = (text: string): boolean => {
    const trimmed = text.trim()
    if (trimmed === '' || trimmed === '-' || trimmed === '.' || trimmed === '-.') return false
    const numeric = Number(trimmed)
    if (!Number.isFinite(numeric)) return false
    if (validate && !validate(numeric)) return false
    onCommit(numeric)
    return true
  }

  return (
    <Input
      type="number"
      value={draft}
      aria-label={label}
      data-testid={testId}
      className={className}
      onChange={(event) => {
        setDraft(event.target.value)
      }}
      onBlur={(event) => {
        if (skipCommitRef.current) {
          skipCommitRef.current = false
          setDraft(String(value))
          return
        }
        if (!commit(event.target.value)) setDraft(String(value))
      }}
      onKeyDown={(event) => {
        if (isImeComposing(event)) return
        if (event.key === 'Enter') {
          event.currentTarget.blur()
        } else if (event.key === 'Escape') {
          skipCommitRef.current = true
          setDraft(String(value))
          event.currentTarget.blur()
        }
      }}
    />
  )
}