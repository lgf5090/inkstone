/** Group and delete calendar dialogs. */
import { useEffect, useState } from 'react'
import type { CalendarDto, CalendarGroupDto } from '@shared/calendar/model'
import { MAX_GROUP_NAME, isSharedCalendarId } from '@shared/calendar/model'
import { t } from '../../lib/i18n'
import { isImeComposing, isEnterKey } from '../../lib/ime'
import { useUi } from '../../store/ui'
import { Button } from '../../components/primitives'
import { Modal } from '../../components/overlay'
import { Field, Input, Segmented, Select } from '../../components/form'
import * as api from './api'
import { errorMessage, DialogError, closeAfterRefresh } from './calendar-dialog-common'
import type { DialogBaseProps } from './calendar-dialog-common'

interface GroupDialogProps extends DialogBaseProps {
  mode: 'create' | 'rename'
  group?: CalendarGroupDto | null
}

export function GroupDialog({ open, mode, group, onClose, onSaved }: GroupDialogProps) {
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    setName(mode === 'rename' ? group?.name ?? '' : '')
    setError(null)
    setSaving(false)
  }, [open, mode, group])

  const submit = async (): Promise<void> => {
    const trimmed = name.trim()
    if (!trimmed) {
      setError(t('calendar.calendar.name_required'))
      return
    }
    setSaving(true)
    setError(null)
    try {
      if (mode === 'rename' && group) await api.renameGroup(group.id, trimmed)
      else await api.createGroup(trimmed)
      useUi.getState().toast({ title: t('calendar.group.saved'), tone: 'success' })
      await closeAfterRefresh(onSaved, onClose)
    } catch (submitError) {
      setError(errorMessage(submitError, 'calendar.group.failed'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={mode === 'rename' ? t('calendar.group.rename') : t('calendar.group.new')}
      width={400}
      dismissible={!saving}
      footer={(
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>{t('common.cancel')}</Button>
          <Button variant="primary" loading={saving} onClick={() => void submit()}>
            {saving ? t('calendar.dialog.saving') : t('common.save')}
          </Button>
        </>
      )}
    >
      <div className="space-y-3 pt-1">
        <Field label={t('calendar.group.name')} required>
          <Input
            data-autofocus
            value={name}
            maxLength={MAX_GROUP_NAME}
            placeholder={t('calendar.group.name_placeholder')}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (isImeComposing(event)) return
              if (isEnterKey(event)) {
                event.preventDefault()
                void submit()
              }
            }}
          />
        </Field>
        {error && <DialogError>{error}</DialogError>}
      </div>
    </Modal>
  )
}

interface DeleteCalendarDialogProps extends DialogBaseProps {
  calendar: CalendarDto
  calendars: CalendarDto[]
}

export function DeleteCalendarDialog({ open, calendar, calendars, onClose, onSaved }: DeleteCalendarDialogProps) {
  const targets = calendars.filter(item => item.id !== calendar.id && !item.readOnly && !isSharedCalendarId(item.id))
  const targetSignature = targets.map(item => item.id).join('\u0000')
  const [mode, setMode] = useState<'delete' | 'merge'>('delete')
  const [targetId, setTargetId] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    setMode('delete')
    setTargetId(targets[0]?.id ?? '')
    setError(null)
    setSaving(false)
  }, [open, calendar.id, targetSignature])

  const submit = async (): Promise<void> => {
    if (mode === 'merge' && !targetId) {
      setError(t('calendar.calendar.target_required'))
      return
    }
    setSaving(true)
    setError(null)
    try {
      if (mode === 'merge') await api.deleteCalendar(calendar.id, { kind: 'merge', targetId, rev: calendar.rev })
      else await api.deleteCalendar(calendar.id, { kind: 'delete', rev: calendar.rev })
      useUi.getState().toast({
        title: mode === 'merge' ? t('calendar.calendar.merged') : t('calendar.calendar.deleted'),
        tone: 'success',
      })
      await closeAfterRefresh(onSaved, onClose)
    } catch (submitError) {
      setError(errorMessage(submitError, 'calendar.calendar.action_failed'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('calendar.calendar.delete_title', { name: calendar.name })}
      description={t('calendar.calendar.delete_description')}
      width={440}
      dismissible={!saving}
      footer={(
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>{t('common.cancel')}</Button>
          <Button variant="danger" loading={saving} onClick={() => void submit()}>
            {saving
              ? t('calendar.dialog.deleting')
              : mode === 'merge'
                ? t('calendar.calendar.merge_into')
                : t('calendar.calendar.delete_confirm')}
          </Button>
        </>
      )}
    >
      <div className="space-y-3 pt-1">
        {targets.length > 0 && (
          <Segmented
            value={mode}
            onChange={setMode}
            options={[
              { value: 'merge', label: t('calendar.calendar.merge_into') },
              { value: 'delete', label: t('calendar.calendar.delete_events') },
            ]}
          />
        )}
        {mode === 'merge' && targets.length > 0 && (
          <Field label={t('calendar.calendar.merge_into')} required>
            <Select value={targetId} onChange={(event) => setTargetId(event.target.value)}>
              {targets.map(target => (
                <option key={target.id} value={target.id}>{target.name}</option>
              ))}
            </Select>
          </Field>
        )}
        {error && <DialogError>{error}</DialogError>}
      </div>
    </Modal>
  )
}
