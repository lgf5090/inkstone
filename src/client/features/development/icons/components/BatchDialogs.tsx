import { useEffect, useState } from 'react'
import type { IconCollection, IconTag } from '@shared/development/icons/types'
import { t } from '../../../../lib/i18n'
import { Button } from '../../../../components/primitives'
import { Checkbox, Input } from '../../../../components/form'
import { SelectMenu } from '../../../../components/select-menu'
import { Modal } from '../../../../components/overlay'

export function BatchMoveDialog({ open, collections, busy, error, onClose, onSubmit }: {
  open: boolean
  collections: readonly IconCollection[]
  busy: boolean
  error: string
  onClose: () => void
  onSubmit: (collectionId: string | null) => void
}) {
  const [collectionId, setCollectionId] = useState('')
  useEffect(() => { if (open) setCollectionId('') }, [open])
  return (
    <Modal open={open} onClose={onClose} title={t('development.icons.batch.move_title')} width={400}>
      <div className="space-y-3">
        <SelectMenu
          label={t('development.icons.batch.move_title')}
          value={collectionId}
          onChange={setCollectionId}
          options={[
            { value: '', label: t('development.icons.batch.uncategorized') },
            ...collections.map((collection) => ({ value: collection.id, label: collection.name })),
          ]}
        />
        {error && <div role="alert" className="text-[length:var(--text-11)] text-[var(--danger)]">{error}</div>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>{t('development.icons.common.cancel')}</Button>
          <Button disabled={busy} onClick={() => onSubmit(collectionId || null)}>{t('development.icons.batch.confirm')}</Button>
        </div>
      </div>
    </Modal>
  )
}

export function BatchTagDialog({ open, tags, busy, error, onClose, onSubmit }: {
  open: boolean
  tags: readonly IconTag[]
  busy: boolean
  error: string
  onClose: () => void
  onSubmit: (tagIds: string[]) => void
}) {
  const [selected, setSelected] = useState<Set<string>>(new Set())
  useEffect(() => { if (open) setSelected(new Set()) }, [open])
  return (
    <Modal open={open} onClose={onClose} title={t('development.icons.batch.tag_title')} width={420}>
      <div className="space-y-3">
        <p className="text-[length:var(--text-11)] text-[var(--text-secondary)]">{t('development.icons.batch.tag_hint')}</p>
        {tags.length ? (
          <div className="max-h-56 space-y-1 overflow-y-auto">
            {tags.map((tag) => (
              <div key={tag.id} className="flex items-center gap-2 rounded-[var(--r-sm)] border border-[var(--border-subtle)] px-2 py-1">
                <Checkbox
                  checked={selected.has(tag.id)}
                  onChange={(checked) => setSelected((current) => {
                    const next = new Set(current)
                    if (checked) next.add(tag.id)
                    else next.delete(tag.id)
                    return next
                  })}
                  label={tag.name}
                />
                <span className="ml-auto h-3 w-3 rounded-full" style={{ backgroundColor: tag.color }} aria-hidden="true" />
              </div>
            ))}
          </div>
        ) : <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('development.icons.batch.empty_tags')}</p>}
        {error && <div role="alert" className="text-[length:var(--text-11)] text-[var(--danger)]">{error}</div>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>{t('development.icons.common.cancel')}</Button>
          <Button disabled={busy || !selected.size} onClick={() => onSubmit([...selected])}>{t('development.icons.batch.confirm')}</Button>
        </div>
      </div>
    </Modal>
  )
}

export function BatchMetaDialog({ open, busy, error, onClose, onSubmit }: {
  open: boolean
  busy: boolean
  error: string
  onClose: () => void
  onSubmit: (options: { license?: string; author?: string; sourceUrl?: string }) => void
}) {
  const [license, setLicense] = useState('')
  const [author, setAuthor] = useState('')
  const [sourceUrl, setSourceUrl] = useState('')
  useEffect(() => {
    if (open) {
      setLicense('')
      setAuthor('')
      setSourceUrl('')
    }
  }, [open])
  const urlValid = !sourceUrl.trim() || /^https?:\/\//i.test(sourceUrl.trim())
  const submit = (): void => {
    const options: { license?: string; author?: string; sourceUrl?: string } = {}
    if (license.trim()) options.license = license.trim()
    if (author.trim()) options.author = author.trim()
    if (sourceUrl.trim()) options.sourceUrl = sourceUrl.trim()
    onSubmit(options)
  }
  return (
    <Modal open={open} onClose={onClose} title={t('development.icons.batch.meta_title')} description={t('development.icons.batch.meta_hint')} width={420}>
      <div className="space-y-3">
        <Input value={license} onChange={(event) => setLicense(event.target.value)} aria-label={t('development.icons.detail.license')} placeholder={t('development.icons.detail.license')} />
        <Input value={author} onChange={(event) => setAuthor(event.target.value)} aria-label={t('development.icons.detail.author')} placeholder={t('development.icons.detail.author')} />
        <Input value={sourceUrl} onChange={(event) => setSourceUrl(event.target.value)} aria-label={t('development.icons.detail.source_url')} placeholder={t('development.icons.detail.source_url')} invalid={!urlValid} />
        {error && <div role="alert" className="text-[length:var(--text-11)] text-[var(--danger)]">{error}</div>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>{t('development.icons.common.cancel')}</Button>
          <Button disabled={busy || !urlValid || (!license.trim() && !author.trim() && !sourceUrl.trim())} onClick={submit}>{t('development.icons.batch.confirm')}</Button>
        </div>
      </div>
    </Modal>
  )
}

export function BatchStyleDialog({ open, busy, error, onClose, onSubmit }: {
  open: boolean
  busy: boolean
  error: string
  onClose: () => void
  onSubmit: (options: { mode: 'stroke' | 'fill' | 'multi'; color: string; stroke: number }) => void
}) {
  const [mode, setMode] = useState<'stroke' | 'fill' | 'multi'>('stroke')
  const [color, setColor] = useState('#111827')
  const [stroke, setStroke] = useState('2')
  useEffect(() => {
    if (open) {
      setMode('stroke')
      setColor('#111827')
      setStroke('2')
    }
  }, [open])
  const strokeValue = Number(stroke)
  const strokeValid = Number.isFinite(strokeValue) && strokeValue >= 0.25 && strokeValue <= 16
  return (
    <Modal open={open} onClose={onClose} title={t('development.icons.batch.style_title')} description={t('development.icons.batch.style_hint')} width={420}>
      <div className="space-y-3">
        <SelectMenu
          label={t('development.icons.batch.style_mode')}
          value={mode}
          onChange={(value) => setMode(value as typeof mode)}
          options={[
            { value: 'stroke', label: t('development.icons.style.line') },
            { value: 'fill', label: t('development.icons.style.fill') },
            { value: 'multi', label: t('development.icons.style.duotone') },
          ]}
        />
        <Input value={color} onChange={(event) => setColor(event.target.value)} aria-label={t('development.icons.batch.style_color')} placeholder={t('development.icons.batch.style_color')} />
        <Input value={stroke} onChange={(event) => setStroke(event.target.value)} aria-label={t('development.icons.batch.style_stroke')} placeholder={t('development.icons.batch.style_stroke')} invalid={!strokeValid} />
        {error && <div role="alert" className="text-[length:var(--text-11)] text-[var(--danger)]">{error}</div>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>{t('development.icons.common.cancel')}</Button>
          <Button disabled={busy || !strokeValid || !color.trim()} onClick={() => onSubmit({ mode, color: color.trim(), stroke: strokeValue })}>{t('development.icons.batch.confirm')}</Button>
        </div>
      </div>
    </Modal>
  )
}