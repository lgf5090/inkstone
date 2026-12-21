/** Create/edit calendar form dialog. */
import { useEffect, useRef, useState } from 'react'
import type { CalendarDto, CalendarGroupDto } from '@shared/calendar/model'
import { MAX_CALENDAR_NAME } from '@shared/calendar/model'
import { t } from '../../lib/i18n'
import { isImeComposing, isEnterKey } from '../../lib/ime'
import { useUi } from '../../store/ui'
import { Button } from '../../components/primitives'
import { Modal } from '../../components/overlay'
import { Checkbox, Field, Input, Select } from '../../components/form'
import { CALENDAR_COLOR_PRESETS, deriveDarkColor } from './model'
import * as api from './api'
import { errorMessage, DialogError, closeAfterRefresh, ColorPresets } from './calendar-dialog-common'
import type { DialogBaseProps } from './calendar-dialog-common'

interface CalendarFormDialogProps extends DialogBaseProps {
  mode: 'create' | 'edit'
  calendar?: CalendarDto | null
  groups: CalendarGroupDto[]
  defaultGroupId?: string | null
}

/** Calendar data, not interface decoration: these are stored as the calendar's icon string. */
const CALENDAR_ICON_PRESETS = ['📅', '💼', '🏠', '❤️', '⭐', '🎯', '🎓', '🎉', '✈️', '🏋️', '🧠', '🌱'] as const

export function CalendarFormDialog({ open, mode, calendar, groups, defaultGroupId, onClose, onSaved }: CalendarFormDialogProps) {
  const [name, setName] = useState('')
  const [color, setColor] = useState<string>(CALENDAR_COLOR_PRESETS[5])
  const [icon, setIcon] = useState('')
  const [groupId, setGroupId] = useState('')
  const [isDefault, setIsDefault] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [nameError, setNameError] = useState<string | null>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    setName(mode === 'edit' ? calendar?.name ?? '' : '')
    setColor(mode === 'edit' ? calendar?.color ?? CALENDAR_COLOR_PRESETS[5] : CALENDAR_COLOR_PRESETS[5])
    setIcon(mode === 'edit' ? calendar?.icon ?? '' : '')
    setGroupId(mode === 'edit' ? calendar?.groupId ?? '' : defaultGroupId ?? '')
    setIsDefault(false)
    setError(null)
    setNameError(null)
    setSaving(false)
  }, [open, mode, calendar, defaultGroupId])

  const submit = async (): Promise<void> => {
    const trimmed = name.trim()
    if (!trimmed) {
      setNameError(t('calendar.calendar.name_required'))
      setError(null)
      window.requestAnimationFrame(() => nameRef.current?.focus())
      return
    }
    setNameError(null)
    setSaving(true)
    setError(null)
    try {
      if (mode === 'edit' && calendar) {
        await api.updateCalendar(calendar.id, {
          name: trimmed,
          color,
          darkColor: deriveDarkColor(color),
          icon: icon || null,
          groupId: groupId || null,
        }, calendar.rev)
        useUi.getState().toast({ title: t('calendar.calendar.updated'), tone: 'success' })
      } else {
        await api.createCalendar({
          name: trimmed,
          color,
          darkColor: deriveDarkColor(color),
          icon: icon || null,
          groupId: groupId || null,
          isDefault,
        })
        useUi.getState().toast({ title: t('calendar.calendar.created'), tone: 'success' })
      }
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
      title={mode === 'edit' ? t('calendar.calendar.edit') : t('calendar.calendar.new')}
      width={440}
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
      <div className="space-y-4 pt-1">
        <Field label={t('calendar.calendar.name')} required error={nameError ?? undefined}>
          <Input
            ref={nameRef}
            data-autofocus
            value={name}
            invalid={Boolean(nameError)}
            maxLength={MAX_CALENDAR_NAME}
            placeholder={t('calendar.calendar.name_placeholder')}
            onChange={(event) => {
              setName(event.target.value)
              if (nameError) setNameError(null)
            }}
            onKeyDown={(event) => {
              if (isImeComposing(event)) return
              if (isEnterKey(event)) {
                event.preventDefault()
                void submit()
              }
            }}
          />
        </Field>
        <Field label={t('calendar.calendar.color')}>
          <div><ColorPresets value={color} onChange={setColor} /></div>
        </Field>
        <Field label={t('calendar.calendar.icon')}>
          <Select value={icon} onChange={(event) => setIcon(event.target.value)}>
            <option value="">{t('calendar.calendar.no_icon')}</option>
            {icon && !(CALENDAR_ICON_PRESETS as readonly string[]).includes(icon) && (
              <option value={icon}>{icon}</option>
            )}
            {CALENDAR_ICON_PRESETS.map(value => (
              <option key={value} value={value}>{value}</option>
            ))}
          </Select>
        </Field>
        <Field label={t('calendar.calendar.group')}>
          <Select value={groupId} onChange={(event) => setGroupId(event.target.value)}>
            <option value="">{t('calendar.calendar.no_group')}</option>
            {groups.map(group => (
              <option key={group.id} value={group.id}>{group.name}</option>
            ))}
          </Select>
        </Field>
        {mode === 'create' && (
          <Checkbox
            checked={isDefault}
            onChange={setIsDefault}
            label={t('calendar.calendar.default')}
          />
        )}
        {error && <DialogError>{error}</DialogError>}
      </div>
    </Modal>
  )
}
