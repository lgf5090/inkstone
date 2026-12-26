/** Confirmation dialog for extracting a live editor selection through the atomic Note Composer API. */
import { useMemo, useState } from 'react'
import { useNotes } from '../../store/notes'
import { useUi } from '../../store/ui'
import { Modal } from '../../components/overlay'
import { Button } from '../../components/primitives'
import { Checkbox, Field, Input, Segmented, Select } from '../../components/form'
import { t } from '../../lib/i18n'

export interface ExtractSelection {
  from: number
  to: number
  text: string
}

export function ExtractNoteDialog({
  sourceId,
  selection,
  onClose,
  onDone,
}: {
  sourceId: string
  selection: ExtractSelection
  onClose: () => void
  onDone: () => void
}) {
  const notes = useNotes((state) => state.notes)
  const contents = useNotes((state) => state.contents)
  const extract = useNotes((state) => state.extractNoteSection)
  const toast = useUi((state) => state.toast)
  const [targetMode, setTargetMode] = useState<'new' | 'existing'>('new')
  const [title, setTitle] = useState('')
  const [existingId, setExistingId] = useState('')
  const [replace, setReplace] = useState<'link' | 'embed' | 'none'>('link')
  const [includeTags, setIncludeTags] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const candidates = useMemo(() => Object.values(notes)
    .filter((note) => note.id !== sourceId && !note.deletedAt && !note.isEncrypted)
    .sort((left, right) => right.updatedAt - left.updatedAt)
    .slice(0, 120), [notes, sourceId])

  const submit = async () => {
    if (targetMode === 'existing' && !existingId) {
      setError(t('notes.extract_existing_placeholder'))
      return
    }
    const current = contents[sourceId]
    if (typeof current !== 'string' || current.slice(selection.from, selection.to) !== selection.text) {
      setError(t('notes.extract_selection_moved'))
      return
    }
    setBusy(true)
    setError(null)
    try {
      const result = await extract(sourceId, {
        from: selection.from,
        to: selection.to,
        target: targetMode === 'new' ? { title: title.trim() || undefined } : { id: existingId },
        replace,
        includeTags,
      })
      if (!result) {
        setError(t('notes.extract_selection_moved'))
        return
      }
      toast({ title: t('notes.extract_success'), tone: 'success' })
      onDone()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={t('notes.extract_title')}
      description={t('notes.extract_desc')}
      width={480}
      dismissible={!busy}
      footer={<>
        <Button variant="ghost" size="sm" disabled={busy} onClick={onClose}>{t('common.cancel')}</Button>
        <Button size="sm" disabled={busy} onClick={() => void submit()}>{busy ? t('common.save') : t('notes.extract_submit')}</Button>
      </>}
    >
      <div className="space-y-3 py-1">
        <div className="max-h-24 overflow-y-auto rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-2.5 py-2 text-[length:var(--text-12)] leading-relaxed whitespace-pre-wrap text-[var(--text-secondary)]">
          {selection.text}
        </div>
        <Field label={t('notes.extract_target')}>
          <Segmented
            aria-label={t('notes.extract_target')}
            value={targetMode}
            onChange={(next) => { setTargetMode(next); setError(null) }}
            options={[
              { value: 'new', label: t('notes.extract_target_new') },
              { value: 'existing', label: t('notes.extract_target_existing') },
            ]}
          />
        </Field>
        {targetMode === 'new' ? (
          <Field label={t('notes.extract_new_title')}>
            <Input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder={t('notes.extract_new_title_placeholder')}
              maxLength={512}
            />
          </Field>
        ) : (
          <Field label={t('notes.extract_existing_label')}>
            <Select value={existingId} onChange={(event) => setExistingId(event.target.value)}>
              <option value="">{t('notes.extract_existing_placeholder')}</option>
              {candidates.map((note) => (
                <option key={note.id} value={note.id}>{note.title || t('common.untitled_note')}</option>
              ))}
            </Select>
          </Field>
        )}
        <Field label={t('notes.extract_replace')}>
          <Select value={replace} onChange={(event) => setReplace(event.target.value as 'link' | 'embed' | 'none')}>
            <option value="link">{t('notes.extract_replace_link')}</option>
            <option value="embed">{t('notes.extract_replace_embed')}</option>
            <option value="none">{t('notes.extract_replace_none')}</option>
          </Select>
        </Field>
        <Checkbox
          checked={includeTags}
          onChange={setIncludeTags}
          label={t('notes.extract_include_tags')}
        />
        {error && <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{error}</p>}
      </div>
    </Modal>
  )
}