import { useEffect, useState } from 'react'
import { ADDRESS_LIMITS } from '@shared/tools/address/constants'
import { Button } from '../../../../components/primitives'
import { Checkbox, Input } from '../../../../components/form'
import { Modal } from '../../../../components/overlay'
import { t } from '../../../../lib/i18n'
import { TagEditor } from './TagEditor'

export interface BatchEditInput {
  category?: string
  addTags: string[]
  removeTags: string[]
}

export function BatchEditModal({
  open,
  count,
  categorySuggestions,
  tagSuggestions,
  removeTagSuggestions,
  onClose,
  onApply,
}: {
  open: boolean
  count: number
  categorySuggestions: readonly string[]
  tagSuggestions: readonly string[]
  removeTagSuggestions: readonly string[]
  onClose: () => void
  onApply: (input: BatchEditInput) => Promise<void>
}) {
  const [category, setCategory] = useState('')
  const [clearCategory, setClearCategory] = useState(false)
  const [addTags, setAddTags] = useState<string[]>([])
  const [removeTags, setRemoveTags] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)

  useEffect(() => {
    if (!open) return
    setCategory('')
    setClearCategory(false)
    setAddTags([])
    setRemoveTags(new Set())
    setError(false)
  }, [open])

  const toggleRemove = (tag: string) => {
    setRemoveTags((prev) => {
      const next = new Set(prev)
      if (next.has(tag)) next.delete(tag)
      else next.add(tag)
      return next
    })
  }

  const hasChanges =
    clearCategory || category.trim().length > 0 || addTags.length > 0 || removeTags.size > 0

  const submit = async () => {
    setBusy(true)
    setError(false)
    try {
      await onApply({
        category: clearCategory ? '' : category.trim() ? category : undefined,
        addTags,
        removeTags: [...removeTags],
      })
      onClose()
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('tools.address.batch_edit.title', { count })}
      width={560}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {t('tools.address.record.cancel')}
          </Button>
          <Button onClick={() => void submit()} disabled={!hasChanges || busy}>
            {t('tools.address.batch_edit.apply')}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div>
          <span className="mb-1 block text-[length:var(--text-12)] text-[var(--text-secondary)]">
            {t('tools.address.batch_edit.category')}
          </span>
          <Input
            value={category}
            onChange={(event) => setCategory(event.target.value)}
            maxLength={ADDRESS_LIMITS.maxCategoryLength}
            placeholder={t('tools.address.record.category_placeholder')}
            disabled={clearCategory || busy}
          />
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <Checkbox
              checked={clearCategory}
              onChange={(checked) => {
                setClearCategory(checked)
                if (checked) setCategory('')
              }}
              ariaLabel={t('tools.address.batch_edit.clear_category')}
            />
            <span className="text-[length:var(--text-12)] text-[var(--text-secondary)]">
              {t('tools.address.batch_edit.clear_category')}
            </span>
          </div>
          {!clearCategory && categorySuggestions.length > 0 && (
            <div className="mt-1.5 flex flex-wrap gap-1">
              {categorySuggestions
                .filter(
                  (name) =>
                    name.toLowerCase() !== category.trim().toLowerCase() &&
                    (!category.trim() || name.toLowerCase().includes(category.trim().toLowerCase())),
                )
                .slice(0, 6)
                .map((name) => (
                  <Button key={name} size="sm" variant="subtle" onClick={() => setCategory(name)}>
                    {name}
                  </Button>
                ))}
            </div>
          )}
        </div>

        <TagEditor
          value={addTags}
          suggestions={tagSuggestions}
          onChange={setAddTags}
          label={t('tools.address.batch_edit.add_tags')}
          disabled={busy}
        />

        <div>
          <span className="mb-1 block text-[length:var(--text-12)] text-[var(--text-secondary)]">
            {t('tools.address.batch_edit.remove_tags')}
          </span>
          {removeTagSuggestions.length > 0 ? (
            <div className="flex flex-wrap gap-1">
              {removeTagSuggestions.map((tag) => (
                <Button
                  key={tag}
                  size="sm"
                  variant={removeTags.has(tag) ? 'danger' : 'subtle'}
                  aria-pressed={removeTags.has(tag)}
                  onClick={() => toggleRemove(tag)}
                >
                  #{tag}
                </Button>
              ))}
            </div>
          ) : (
            <p className="text-[length:var(--text-12)] text-[var(--text-quaternary)]">
              {t('tools.address.batch_edit.no_remove_tags')}
            </p>
          )}
        </div>

        {error && (
          <p className="text-[length:var(--text-12)] text-[var(--danger)]">
            {t('tools.address.errors.batch_update_failed')}
          </p>
        )}
      </div>
    </Modal>
  )
}
