/** ICS import and subscription dialogs. */
import { useEffect, useState } from 'react'
import type { CalendarDto } from '@shared/calendar/model'
import { MAX_CALENDAR_NAME, MAX_ICS_BYTES } from '@shared/calendar/model'
import { t } from '../../lib/i18n'
import { isImeComposing, isEnterKey } from '../../lib/ime'
import { useUi } from '../../store/ui'
import { Button } from '../../components/primitives'
import { Modal } from '../../components/overlay'
import { Field, Input, Segmented, Select } from '../../components/form'
import { CALENDAR_COLOR_PRESETS } from './model'
import { CalendarFilePicker } from './CalendarFilePicker'
import * as api from './api'
import { errorMessage, DialogError, WarningList, ColorPresets } from './calendar-dialog-common'
import type { DialogBaseProps, CalendarWarning } from './calendar-dialog-common'

interface ImportIcsDialogProps extends DialogBaseProps {
  calendars: CalendarDto[]
  defaultTimeZone: string
}

function isCsvFile(file: File): boolean {
  return file.name.toLowerCase().endsWith('.csv') || file.type === 'text/csv'
}

function isIcsFile(file: File): boolean {
  return file.name.toLowerCase().endsWith('.ics') || file.type === 'text/calendar'
}

export function ImportIcsDialog({ open, calendars, defaultTimeZone, onClose, onSaved }: ImportIcsDialogProps) {
  const [file, setFile] = useState<File | null>(null)
  const [mode, setMode] = useState<'existing' | 'new'>('existing')
  const [targetId, setTargetId] = useState('')
  const [newName, setNewName] = useState('')
  const [color, setColor] = useState<string>(CALENDAR_COLOR_PRESETS[5])
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [warnings, setWarnings] = useState<CalendarWarning[]>([])
  const writableCalendars = calendars.filter(calendar => !calendar.readOnly)

  useEffect(() => {
    if (!open) return
    setFile(null)
    setMode(writableCalendars.length > 0 ? 'existing' : 'new')
    setTargetId(writableCalendars[0]?.id ?? '')
    setNewName('')
    setColor(CALENDAR_COLOR_PRESETS[5])
    setError(null)
    setSaving(false)
    setWarnings([])
  }, [open, calendars])

  const submit = async (): Promise<void> => {
    if (!file) {
      setError(t('calendar.import.content_required'))
      return
    }
    if (mode === 'existing' && !targetId) {
      setError(t('calendar.calendar.target_required'))
      return
    }
    setSaving(true)
    setError(null)
    try {
      const content = await file.text()
      const target = mode === 'existing'
        ? { targetCalendarId: targetId }
        : { newCalendar: { name: newName.trim() || file.name.replace(/\.(ics|csv)$/i, '') || t('calendar.import.new_name_placeholder'), color } }
      const result = isCsvFile(file)
        ? await api.importCsv({ content, ...target })
        : await api.importIcs({ content, ...target, defaultTimeZone })
      const found = result.warnings ?? []
      setWarnings(found)
      useUi.getState().toast({
        title: t('calendar.import.done', { count: result.imported }),
        description: found.length ? t('calendar.import.warning_title', { count: found.length }) : undefined,
        tone: found.length ? 'warning' : 'success',
      })
      try {
        await onSaved()
      } catch (refreshError) {
        useUi.getState().toast({
          title: t('calendar.error.refresh'),
          description: refreshError instanceof Error ? refreshError.message : undefined,
          tone: 'danger',
        })
      }
      if (found.length === 0) onClose()
    } catch (submitError) {
      setError(errorMessage(submitError, 'calendar.import.failed'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('calendar.import.title')}
      description={t('calendar.import.description')}
      width={460}
      dismissible={!saving}
      footer={warnings.length > 0
        ? <Button variant="primary" onClick={onClose}>{t('common.close')}</Button>
        : (
            <>
              <Button variant="ghost" onClick={onClose} disabled={saving}>{t('common.cancel')}</Button>
              <Button variant="primary" loading={saving} onClick={() => void submit()}>
                {saving ? t('calendar.import.importing') : t('calendar.sidebar.import')}
              </Button>
            </>
          )}
    >
      <div className="space-y-4 pt-1">
        <Field label={t('calendar.import.file')} hint={t('calendar.import.file_hint')} required>
          <CalendarFilePicker
            label={t('calendar.import.choose_file')}
            accept=".ics,.csv,text/calendar,text/csv"
            fileName={file?.name ?? null}
            onPick={(files) => {
              const picked = files[0] ?? null
              setError(null)
              if (picked && picked.size > MAX_ICS_BYTES) {
                setFile(null)
                setError(t('calendar.import.too_large'))
                return
              }
              if (picked && !isIcsFile(picked) && !isCsvFile(picked)) {
                setFile(null)
                setError(t('calendar.import.invalid'))
                return
              }
              setFile(picked)
            }}
          />
        </Field>

        <Field label={t('calendar.import.target')}>
          <Segmented
            value={mode}
            onChange={setMode}
            options={writableCalendars.length > 0
              ? [
                  { value: 'existing', label: t('calendar.import.existing') },
                  { value: 'new', label: t('calendar.import.new_calendar') },
                ]
              : [{ value: 'new', label: t('calendar.import.new_calendar') }]}
          />
        </Field>

        {mode === 'existing'
          ? (
              <Field label={t('calendar.import.existing')}>
                <Select value={targetId} onChange={(event) => setTargetId(event.target.value)}>
                  {writableCalendars.map(calendar => (
                    <option key={calendar.id} value={calendar.id}>{calendar.name}</option>
                  ))}
                </Select>
              </Field>
            )
          : (
              <>
                <Field label={t('calendar.import.new_name')}>
                  <Input
                    value={newName}
                    maxLength={MAX_CALENDAR_NAME}
                    placeholder={t('calendar.import.new_name_placeholder')}
                    onChange={(event) => setNewName(event.target.value)}
                  />
                </Field>
                <Field label={t('calendar.calendar.color')}>
                  <div><ColorPresets value={color} onChange={setColor} /></div>
                </Field>
              </>
            )}
        <WarningList warnings={warnings} />
        {error && <DialogError>{error}</DialogError>}
      </div>
    </Modal>
  )
}

type SubscribeDialogProps = DialogBaseProps

export function SubscribeDialog({ open, onClose, onSaved }: SubscribeDialogProps) {
  const [url, setUrl] = useState('')
  const [name, setName] = useState('')
  const [color, setColor] = useState<string>(CALENDAR_COLOR_PRESETS[5])
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [warnings, setWarnings] = useState<CalendarWarning[]>([])

  useEffect(() => {
    if (!open) return
    setUrl('')
    setName('')
    setColor(CALENDAR_COLOR_PRESETS[5])
    setError(null)
    setSaving(false)
    setWarnings([])
  }, [open])

  const submit = async (): Promise<void> => {
    let parsed: URL
    try {
      parsed = new URL(url.trim())
    } catch {
      setError(t('calendar.subscription.invalid_url'))
      return
    }
    if (parsed.protocol !== 'https:') {
      setError(t('calendar.subscription.invalid_url'))
      return
    }
    setSaving(true)
    setError(null)
    try {
      const result = await api.createSubscription({
        url: parsed.toString(),
        ...(name.trim() ? { name: name.trim() } : {}),
        color,
      })
      const found = result.warnings ?? []
      setWarnings(found)
      useUi.getState().toast({
        title: t('calendar.subscription.done'),
        description: found.length ? t('calendar.import.warning_title', { count: found.length }) : undefined,
        tone: found.length ? 'warning' : 'success',
      })
      try {
        await onSaved()
      } catch (refreshError) {
        useUi.getState().toast({
          title: t('calendar.error.refresh'),
          description: refreshError instanceof Error ? refreshError.message : undefined,
          tone: 'danger',
        })
      }
      if (found.length === 0) onClose()
    } catch (submitError) {
      setError(errorMessage(submitError, 'calendar.subscription.failed'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('calendar.subscription.title')}
      description={t('calendar.subscription.description')}
      width={460}
      dismissible={!saving}
      footer={warnings.length > 0
        ? <Button variant="primary" onClick={onClose}>{t('common.close')}</Button>
        : (
            <>
              <Button variant="ghost" onClick={onClose} disabled={saving}>{t('common.cancel')}</Button>
              <Button variant="primary" loading={saving} onClick={() => void submit()}>
                {saving ? t('calendar.subscription.working') : t('calendar.subscription.subscribe')}
              </Button>
            </>
          )}
    >
      <div className="space-y-4 pt-1">
        <Field label={t('calendar.subscription.url')} hint={t('calendar.subscription.url_hint')} required>
          <Input
            data-autofocus
            type="url"
            inputMode="url"
            value={url}
            placeholder="https://example.com/calendar.ics"
            onChange={(event) => setUrl(event.target.value)}
            onKeyDown={(event) => {
              if (isImeComposing(event)) return
              if (isEnterKey(event)) {
                event.preventDefault()
                void submit()
              }
            }}
          />
        </Field>
        <Field label={t('calendar.subscription.name')}>
          <Input
            value={name}
            maxLength={MAX_CALENDAR_NAME}
            placeholder={t('calendar.subscription.name_placeholder')}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <Field label={t('calendar.calendar.color')}>
          <div><ColorPresets value={color} onChange={setColor} /></div>
        </Field>
        <WarningList warnings={warnings} />
        {error && <DialogError>{error}</DialogError>}
      </div>
    </Modal>
  )
}
