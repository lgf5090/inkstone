import { useState } from 'react'
import { BookmarkPlus, Filter, X } from 'lucide-react'
import type { GithubTag } from '@shared/development/github/types'
import { t } from '../../../../lib/i18n'
import { Button } from '../../../../components/primitives'
import { Checkbox, Field, Input } from '../../../../components/form'
import { Modal } from '../../../../components/overlay'
import { SelectMenu } from '../../../../components/select-menu'
import { buildRepoFilterRules, type RepoFilterRule, type SavedRepoFilter } from '../lib/saved-filters'

const HEALTH_OPTIONS = [
  { value: 'any', labelKey: 'development.github.repos.saved_filter.health_any' },
  { value: 'healthy', labelKey: 'development.github.repos.health.healthy' },
  { value: 'watch', labelKey: 'development.github.repos.health.watch' },
  { value: 'stale', labelKey: 'development.github.repos.health.stale' },
] as const

const UPDATED_OPTIONS = [
  { value: 'any', labelKey: 'development.github.repos.saved_filter.updated_any' },
  { value: '7', labelKey: 'development.github.repos.saved_filter.updated_7' },
  { value: '30', labelKey: 'development.github.repos.saved_filter.updated_30' },
  { value: '90', labelKey: 'development.github.repos.saved_filter.updated_90' },
  { value: '365', labelKey: 'development.github.repos.saved_filter.updated_365' },
] as const

export function RepoSavedFilterBar({
  filters,
  activeId,
  tags,
  onApply,
  onDeactivate,
  onDelete,
  onSave,
}: {
  filters: SavedRepoFilter[]
  activeId: string | null
  tags: GithubTag[]
  onApply: (filter: SavedRepoFilter) => void
  onDeactivate: () => void
  onDelete: (id: string) => void
  onSave: (name: string, rules: RepoFilterRule[]) => boolean | void
}) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [tagId, setTagId] = useState('')
  const [language, setLanguage] = useState('')
  const [pinned, setPinned] = useState(false)
  const [favorited, setFavorited] = useState(false)
  const [updatedDays, setUpdatedDays] = useState('any')
  const [notes, setNotes] = useState('')
  const [health, setHealth] = useState('any')

  const resetDraft = () => {
    setName('')
    setTagId('')
    setLanguage('')
    setPinned(false)
    setFavorited(false)
    setUpdatedDays('any')
    setNotes('')
    setHealth('any')
  }

  const close = () => {
    setOpen(false)
    resetDraft()
  }

  const save = () => {
    const trimmed = name.trim()
    if (!trimmed) return
    const accepted = onSave(trimmed.slice(0, 80), buildRepoFilterRules({ tagId, language, pinned, favorited, updatedDays, notes, health }))
    if (accepted === false) return
    close()
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5 border-t border-[var(--border-subtle)] px-2 py-1.5" data-slot="repo-saved-filters">
      <Filter size={12} className="shrink-0 text-[var(--text-quaternary)]" aria-hidden="true" />
      {filters.map((filter) => {
        const active = filter.id === activeId
        return (
          <span
            key={filter.id}
            className={`inline-flex h-6 items-center rounded-full border text-[length:var(--text-11)] ${active ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]' : 'border-[var(--border-subtle)] bg-[var(--bg-raised)] text-[var(--text-secondary)]'}`}
          >
            <button
              type="button"
              className="h-full pl-2 pr-1 hover:text-[var(--text-primary)]"
              aria-pressed={active}
              onClick={() => (active ? onDeactivate() : onApply(filter))}
            >{filter.name}</button>
            <button
              type="button"
              className="inline-flex h-full items-center px-1.5 pr-2 text-[var(--text-tertiary)] hover:text-[var(--danger)]"
              aria-label={t('development.github.repos.saved_filter.delete', { name: filter.name })}
              onClick={() => onDelete(filter.id)}
            ><X size={10} /></button>
          </span>
        )
      })}
      <Button variant="ghost" size="sm" className="h-6 px-2 text-[length:var(--text-11)]" onClick={() => setOpen(true)}>
        <BookmarkPlus size={11} />{t('development.github.repos.saved_filter.save')}
      </Button>
      <Modal
        open={open}
        onClose={close}
        title={t('development.github.repos.saved_filter.title')}
        description={t('development.github.repos.saved_filter.desc')}
        width={520}
        footer={(
          <>
            <Button variant="secondary" onClick={close}>{t('common.cancel')}</Button>
            <Button onClick={save} disabled={!name.trim()}>{t('common.save')}</Button>
          </>
        )}
      >
        <div className="space-y-3">
          <Field label={t('development.github.repos.saved_filter.name')}>
            <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={80} placeholder={t('development.github.repos.saved_filter.name_placeholder')} className="h-8" />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('development.github.tags.section')}>
              <SelectMenu
                label={t('development.github.tags.section')}
                value={tagId}
                options={[
                  { value: '', label: t('development.github.repos.saved_filter.any') },
                  ...tags.map((tag) => ({ value: tag.id, label: tag.name })),
                ]}
                onChange={setTagId}
              />
            </Field>
            <Field label={t('development.github.repos.saved_filter.language')}>
              <Input value={language} onChange={(event) => setLanguage(event.target.value)} maxLength={64} placeholder={t('development.github.repos.saved_filter.language_placeholder')} className="h-8" />
            </Field>
            <Field label={t('development.github.repos.saved_filter.updated')}>
              <SelectMenu
                label={t('development.github.repos.saved_filter.updated')}
                value={updatedDays}
                options={UPDATED_OPTIONS.map((option) => ({ value: option.value, label: t(option.labelKey) }))}
                onChange={setUpdatedDays}
              />
            </Field>
            <Field label={t('development.github.repos.saved_filter.notes')}>
              <Input value={notes} onChange={(event) => setNotes(event.target.value)} maxLength={100} placeholder={t('development.github.repos.saved_filter.notes_placeholder')} className="h-8" />
            </Field>
            <Field label={t('development.github.repos.saved_filter.health')}>
              <SelectMenu
                label={t('development.github.repos.saved_filter.health')}
                value={health}
                options={HEALTH_OPTIONS.map((option) => ({ value: option.value, label: t(option.labelKey) }))}
                onChange={setHealth}
              />
            </Field>
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <label className="flex items-center gap-2 text-[length:var(--text-12)]">
              <Checkbox checked={pinned} onChange={setPinned} ariaLabel={t('development.github.repos.saved_filter.pinned')} />
              {t('development.github.repos.saved_filter.pinned')}
            </label>
            <label className="flex items-center gap-2 text-[length:var(--text-12)]">
              <Checkbox checked={favorited} onChange={setFavorited} ariaLabel={t('development.github.repos.saved_filter.favorited')} />
              {t('development.github.repos.saved_filter.favorited')}
            </label>
          </div>
          <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.github.repos.saved_filter.current_hint')}</p>
        </div>
      </Modal>
    </div>
  )
}