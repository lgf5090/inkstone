import { useState } from 'react'
import { X } from 'lucide-react'
import { ADDRESS_LIMITS } from '@shared/tools/address/constants'
import {
  isValidAddressTag,
  normalizeAddressTag,
  normalizeAddressTags,
} from '@shared/tools/address/record-meta'
import { Button } from '../../../../components/primitives'
import { Input } from '../../../../components/form'
import { t } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'

export function TagEditor({
  value,
  suggestions,
  onChange,
  label,
  disabled,
}: {
  value: string[]
  suggestions: readonly string[]
  onChange: (tags: string[]) => void
  label?: string
  disabled?: boolean
}) {
  const [draft, setDraft] = useState('')

  const toast = (title: string) => useUi.getState().toast({ title, tone: 'danger' })

  const add = (raw: string) => {
    const tag = normalizeAddressTag(raw)
    if (!tag) return
    const exists = value.some((item) => item.toLowerCase() === tag.toLowerCase())
    if (exists) {
      setDraft('')
      return
    }
    if (tag.length > ADDRESS_LIMITS.maxTagLength) {
      toast(t('tools.address.record.tag_too_long', { length: ADDRESS_LIMITS.maxTagLength }))
      return
    }
    if (!isValidAddressTag(tag)) {
      toast(t('tools.address.record.tag_invalid'))
      return
    }
    if (value.length >= ADDRESS_LIMITS.maxTags) {
      toast(t('tools.address.record.tag_too_many', { count: ADDRESS_LIMITS.maxTags }))
      return
    }
    onChange(normalizeAddressTags([...value, tag]))
    setDraft('')
  }

  const remove = (tag: string) => {
    onChange(value.filter((item) => item.toLowerCase() !== tag.toLowerCase()))
  }

  const visibleSuggestions = suggestions
    .filter(
      (tag) =>
        !value.some((item) => item.toLowerCase() === tag.toLowerCase()) &&
        (!draft.trim() || tag.toLowerCase().includes(draft.trim().toLowerCase())),
    )
    .slice(0, 8)

  return (
    <div>
      <span className="mb-1 block text-[length:var(--text-12)] text-[var(--text-secondary)]">
        {label ?? t('tools.address.record.tags')}
      </span>
      {value.length > 0 && (
        <div className="mb-1.5 flex flex-wrap gap-1">
          {value.map((tag) => (
            <span
              key={tag}
              className="inline-flex h-6 items-center gap-1 rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-raised)] px-1.5 text-[length:var(--text-11)] text-[var(--text-secondary)]"
            >
              {tag}
              <button
                type="button"
                aria-label={t('tools.address.record.tag_remove', { tag })}
                disabled={disabled}
                onClick={() => remove(tag)}
                className="inline-flex size-4 items-center justify-center rounded-[var(--r-sm)] text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] focus-visible:shadow-[var(--shadow-ring-focus)] focus-visible:outline-none disabled:opacity-50"
              >
                <X size={11} aria-hidden="true" />
              </button>
            </span>
          ))}
        </div>
      )}
      <Input
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Enter' || event.key === ',') {
            event.preventDefault()
            add(draft)
          } else if (event.key === 'Backspace' && !draft && value.length > 0) {
            event.preventDefault()
            onChange(value.slice(0, -1))
          }
        }}
        maxLength={ADDRESS_LIMITS.maxTagLength * 2}
        placeholder={t('tools.address.record.tags_placeholder')}
        aria-label={label ?? t('tools.address.record.tags')}
        disabled={disabled}
      />
      <p className="mt-1 text-[length:var(--text-11)] text-[var(--text-quaternary)]">
        {t('tools.address.record.tags_hint', {
          count: ADDRESS_LIMITS.maxTags,
          length: ADDRESS_LIMITS.maxTagLength,
        })}
      </p>
      {visibleSuggestions.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1">
          {visibleSuggestions.map((tag) => (
            <Button
              key={tag}
              size="sm"
              variant="subtle"
              disabled={disabled}
              onClick={() => add(tag)}
            >
              {tag}
            </Button>
          ))}
        </div>
      )}
    </div>
  )
}
