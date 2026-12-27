import { useState } from 'react'
import { BookmarkPlus, Bookmark, X } from 'lucide-react'
import { t } from '../../../../lib/i18n'
import { isImeComposing } from '../../../../lib/ime'
import { Button } from '../../../../components/primitives'
import { Field, Input } from '../../../../components/form'
import { Modal } from '../../../../components/overlay'
import type { SavedStoreSearch } from '../lib/saved-filters'

export function StoreSavedSearchBar({
  searches,
  onApply,
  onDelete,
  onSave,
}: {
  searches: SavedStoreSearch[]
  onApply: (search: SavedStoreSearch) => void
  onDelete: (id: string) => void
  onSave: (name: string) => boolean | void
}) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')

  const close = () => {
    setOpen(false)
    setName('')
  }

  const save = () => {
    const trimmed = name.trim()
    if (!trimmed) return
    const accepted = onSave(trimmed.slice(0, 80))
    if (accepted === false) return
    close()
  }

  return (
    <div className="mt-2 flex flex-wrap items-center gap-1" data-slot="store-saved-searches">
      <Bookmark size={11} className="shrink-0 text-[var(--text-quaternary)]" aria-hidden="true" />
      {searches.map((search) => (
        <span key={search.id} className="inline-flex items-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-raised)] text-[length:var(--text-10)] text-[var(--text-secondary)]">
          <button type="button" className="h-6 pl-2 pr-1 hover:text-[var(--text-primary)]" onClick={() => onApply(search)}>{search.name}</button>
          <button
            type="button"
            className="inline-flex h-6 items-center px-1.5 pr-2 text-[var(--text-tertiary)] hover:text-[var(--danger)]"
            aria-label={t('development.github.store.saved_search.delete', { name: search.name })}
            onClick={() => onDelete(search.id)}
          ><X size={9} /></button>
        </span>
      ))}
      <Button variant="ghost" size="sm" className="h-6 px-2 text-[length:var(--text-10)]" onClick={() => setOpen(true)}>
        <BookmarkPlus size={10} />{t('development.github.store.saved_search.save')}
      </Button>
      <Modal
        open={open}
        onClose={close}
        title={t('development.github.store.saved_search.title')}
        description={t('development.github.store.saved_search.desc')}
        width={440}
        footer={(
          <>
            <Button variant="secondary" onClick={close}>{t('common.cancel')}</Button>
            <Button onClick={save} disabled={!name.trim()}>{t('common.save')}</Button>
          </>
        )}
      >
        <Field label={t('development.github.store.saved_search.name')}>
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={80}
            placeholder={t('development.github.store.saved_search.name_placeholder')}
            className="h-8"
            onKeyDown={(event) => {
              if (isImeComposing(event)) return
              if (event.key === 'Enter') { event.preventDefault(); save() }
            }}
          />
        </Field>
      </Modal>
    </div>
  )
}