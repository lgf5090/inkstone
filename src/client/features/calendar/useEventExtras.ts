import { useEffect, useId, useRef, useState } from 'react'
import { LIMITS } from '@shared/constants'
import { formatBytes } from '@shared/byte-format'
import { MAX_ATTACHMENTS_PER_EVENT, MAX_REMINDER_MINUTES, MAX_REMINDERS_PER_EVENT, temporalValueToEpochMs } from '@shared/calendar/model'
import type { CalendarAttachmentDto, CalendarAttendeeDto, CalendarEventDto } from '@shared/calendar/model'
import { t } from '../../lib/i18n'
import { useUi } from '../../store/ui'
import * as api from './api'
import { duplicateEventInput } from './model'
import { downloadCalendarText } from './calendar-download'
import { addAttendee, normalizeAttendeeEmail } from './attendees'
import { eventTimeZone, reanchorValue } from './timezone'
import { jitsiMeetingUrl } from '../../lib/runtime'
import type { CalendarEventExtrasProps } from './calendar-event-extras-helpers'
import { clockText } from './calendar-event-extras-helpers'

export interface EventExtrasState {
  event: CalendarEventDto | null
  loading: boolean
  minutes: number[]
  attendees: CalendarAttendeeDto[]
  files: CalendarAttachmentDto[]
  uploading: boolean
  sharedEvent: boolean
  savingReminders: boolean
  savingAttendees: boolean
  savingColor: boolean
  savingConference: boolean
  savingSnooze: boolean
  savingDuplicate: boolean
  customReminder: string
  contacts: Array<{ name: string; email: string }>
  contactListId: string
  draft: string
  error: string | null
  transfer: 'copy' | 'move' | null
  templatesOpen: boolean
  rev: number | null
  zone: string | null
  startMillis: number
  setCustomReminder: (value: string) => void
  setDraft: (value: string) => void
  setTransfer: (value: 'copy' | 'move' | null) => void
  setTemplatesOpen: (value: boolean) => void
  addCustomReminder: () => void
  toggleReminder: (lead: number) => void
  updateAttendees: (next: CalendarAttendeeDto[]) => void
  inviteAttendee: () => void
  uploadAttachments: (picked: FileList | null) => void
  removeFile: (file: CalendarAttachmentDto) => void
  changeColor: (color: string | null) => void
  snooze: (minutes: number) => void
  changeConference: (add: boolean) => void
  changeZone: (zone: string) => void
  duplicate: () => void
  exportEvent: () => void
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback
}

export function useEventExtras({
  eventId,
  accountTimeZone,
  locale,
  readOnly = false,
  onRevision,
  onChanged,
}: CalendarEventExtrasProps): EventExtrasState {
  const [event, setEvent] = useState<CalendarEventDto | null>(null)
  const [loading, setLoading] = useState(true)
  const [minutes, setMinutes] = useState<number[]>([])
  const [attendees, setAttendees] = useState<CalendarAttendeeDto[]>([])
  const [files, setFiles] = useState<CalendarAttachmentDto[]>([])
  const [uploading, setUploading] = useState(false)
  const sharedEvent = eventId.startsWith('shared:')
  const [savingReminders, setSavingReminders] = useState(false)
  const [savingAttendees, setSavingAttendees] = useState(false)
  const [savingColor, setSavingColor] = useState(false)
  const [savingConference, setSavingConference] = useState(false)
  const [savingSnooze, setSavingSnooze] = useState(false)
  const [savingDuplicate, setSavingDuplicate] = useState(false)
  const [customReminder, setCustomReminder] = useState('')
  const [contacts, setContacts] = useState<Array<{ name: string; email: string }>>([])
  const contactListId = useId()
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [transfer, setTransfer] = useState<'copy' | 'move' | null>(null)
  const [templatesOpen, setTemplatesOpen] = useState(false)
  const revisionRef = useRef(onRevision)
  revisionRef.current = onRevision
  const latestRev = useRef<number | null>(null)
  const writeQueue = useRef<Promise<unknown>>(Promise.resolve())

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    void api.getContacts().then((rows) => {
      if (!cancelled) setContacts(rows.map(row => ({ name: row.name, email: row.email })))
    }).catch((cause: unknown) => { console.debug('[inkstone] Calendar address book could not be loaded.', cause) })
    setEvent(null)
    setMinutes([])
    setAttendees([])
    setFiles([])
    setUploading(false)
    setSavingReminders(false)
    setSavingAttendees(false)
    setSavingColor(false)
    setSavingConference(false)
    setSavingSnooze(false)
    setSavingDuplicate(false)
    setCustomReminder('')
    setDraft('')
    setError(null)
    void (async () => {
      try {
        const found = await api.getEventExtras(eventId)
        if (cancelled) return
        if (!found) {
          setError(t('calendar.extras.gone'))
          return
        }
        setEvent(found.event)
        latestRev.current = found.event.rev
        setMinutes(found.reminders)
        setAttendees(found.attendees)
        setFiles(found.attachments)
        revisionRef.current(found.event.id, found.event.rev)
      } catch (loadError) {
        if (!cancelled) setError(errorMessage(loadError, t('calendar.extras.load_failed')))
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [eventId])

  const rev = event?.rev ?? null

  const serializedWrite = <T,>(write: () => Promise<T>): Promise<T> => {
    const run = writeQueue.current.then(write, write)
    writeQueue.current = run.catch(() => undefined)
    return run
  }

  const save = async (write: (rev: number) => Promise<CalendarEventDto>): Promise<void> => {
    try {
      const saved = await serializedWrite(() => write(latestRev.current!))
      latestRev.current = saved.rev
      setEvent(saved)
      onRevision(eventId, saved.rev)
      onChanged(eventId)
      setError(null)
    } catch (saveError) {
      setError(errorMessage(saveError, t('calendar.error.save_failed')))
    }
  }

  const saveMinutes = (next: number[]): void => {
    if (rev === null || readOnly || savingReminders) return
    const previous = minutes
    setMinutes(next)
    setSavingReminders(true)
    void (async () => {
      try {
        const answer = await serializedWrite(() => api.setEventReminders(eventId, next, latestRev.current!))
        latestRev.current = answer.event.rev
        setEvent(answer.event)
        onRevision(eventId, answer.event.rev)
        setError(null)
      } catch (saveError) {
        setMinutes(previous)
        setError(errorMessage(saveError, t('calendar.error.save_failed')))
      } finally {
        setSavingReminders(false)
      }
    })()
  }

  const toggleReminder = (lead: number): void => {
    saveMinutes(minutes.includes(lead)
      ? minutes.filter((value) => value !== lead)
      : [...minutes, lead].sort((left, right) => left - right))
  }

  const addCustomReminder = (): void => {
    const value = Number(customReminder.trim())
    if (!Number.isInteger(value) || value < 0 || value > MAX_REMINDER_MINUTES) {
      setError(t('calendar.extras.reminder_invalid', { limit: MAX_REMINDER_MINUTES / 1440 }))
      return
    }
    if (minutes.length >= MAX_REMINDERS_PER_EVENT && !minutes.includes(value)) {
      setError(t('calendar.extras.reminder_limit', { limit: MAX_REMINDERS_PER_EVENT }))
      return
    }
    setCustomReminder('')
    if (minutes.includes(value)) {
      setError(null)
      return
    }
    saveMinutes([...minutes, value].sort((left, right) => left - right))
  }

  const updateAttendees = (next: CalendarAttendeeDto[]): void => {
    if (rev === null || readOnly || savingAttendees) return
    const previous = attendees
    setAttendees(next)
    setSavingAttendees(true)
    void (async () => {
      try {
        const answer = await serializedWrite(() => api.setEventAttendees(eventId, next, latestRev.current!))
        latestRev.current = answer.event.rev
        setEvent(answer.event)
        setAttendees(answer.attendees)
        onRevision(eventId, answer.event.rev)
        setError(null)
      } catch (saveError) {
        setAttendees(previous)
        setError(errorMessage(saveError, t('calendar.error.save_failed')))
      } finally {
        setSavingAttendees(false)
      }
    })()
  }

  const inviteAttendee = (): void => {
    const email = normalizeAttendeeEmail(draft)
    if (!email) {
      setError(t('calendar.extras.attendee_invalid'))
      return
    }
    const next = addAttendee(attendees, email)
    if (!next) {
      setDraft('')
      return
    }
    setDraft('')
    updateAttendees(next)
  }

  const uploadAttachments = (picked: FileList | null): void => {
    if (!picked?.length || rev === null || readOnly) return
    const chosen = Array.from(picked)
    void (async () => {
      setUploading(true)
      let room = MAX_ATTACHMENTS_PER_EVENT - files.length
      const problems: string[] = []
      try {
        for (const file of chosen) {
          if (file.size > LIMITS.attachmentMaxBytes) {
            problems.push(t('calendar.extras.attachment_too_large', { limit: formatBytes(LIMITS.attachmentMaxBytes) }))
            continue
          }
          if (room <= 0) {
            problems.push(t('calendar.extras.attachment_limit', { limit: MAX_ATTACHMENTS_PER_EVENT }))
            break
          }
          const saved = await api.uploadEventAttachment(eventId, file)
          room -= 1
          setFiles((current) => [...current, saved])
        }
        setError(problems[0] ?? null)
      } catch (uploadError) {
        setError(errorMessage(uploadError, t('calendar.extras.attachment_failed')))
      } finally {
        setUploading(false)
      }
    })()
  }

  const removeFile = (file: CalendarAttachmentDto): void => {
    if (readOnly) return
    void (async () => {
      try {
        await api.removeEventAttachment(eventId, file.id)
        setFiles((current) => current.filter((entry) => entry.id !== file.id))
        setError(null)
      } catch (removeError) {
        setError(errorMessage(removeError, t('calendar.extras.attachment_failed')))
      }
    })()
  }

  const changeColor = (color: string | null): void => {
    if (rev === null || readOnly || savingColor || event?.color === color) return
    setSavingColor(true)
    void (async () => {
      try {
        const saved = await serializedWrite(() => api.updateEventPatch(eventId, { color }, latestRev.current!))
        latestRev.current = saved.rev
        setEvent(saved)
        onRevision(eventId, saved.rev)
        onChanged(eventId)
        setError(null)
      } catch (saveError) {
        setError(errorMessage(saveError, t('calendar.error.save_failed')))
      } finally {
        setSavingColor(false)
      }
    })()
  }

  const snooze = (snoozeMinutes: number): void => {
    if (rev === null || readOnly) return
    setSavingSnooze(true)
    void api.snoozeEvent(eventId, snoozeMinutes).then(
      (answer) => {
        useUi.getState().toast({
          title: t('calendar.extras.snoozed', { time: clockText(answer.notifyAt, accountTimeZone, locale) }),
          tone: 'success',
        })
        setError(null)
      },
      (saveError: unknown) => {
        setError(errorMessage(saveError, t('calendar.error.save_failed')))
      },
    ).finally(() => setSavingSnooze(false))
  }

  const changeConference = (add: boolean): void => {
    if (!event || rev === null || readOnly) return
    setSavingConference(true)
    void (async () => {
      try {
        const meetingId = `inkstone-${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`
        const saved = await serializedWrite(() => api.updateEventPatch(eventId, {
          conference: add
            ? { provider: 'jitsi', joinUrl: jitsiMeetingUrl(meetingId), meetingId }
            : null,
        }, latestRev.current!))
        latestRev.current = saved.rev
        setEvent(saved)
        onRevision(eventId, saved.rev)
        setError(null)
      } catch (saveError) {
        setError(errorMessage(saveError, t('calendar.error.save_failed')))
      } finally {
        setSavingConference(false)
      }
    })()
  }

  const changeZone = (zone: string): void => {
    if (!event || rev === null || event.allDay || readOnly) return
    const previous = event
    const moved = {
      ...event,
      start: reanchorValue(event.start, zone),
      end: reanchorValue(event.end, zone),
    }
    setEvent({ ...event, start: moved.start, end: moved.end })
    void save(currentRev => api.updateEvent(eventId, moved, currentRev).catch((updateError: unknown) => {
      setEvent(previous)
      throw updateError
    }))
  }

  const duplicate = (): void => {
    if (!event || readOnly || savingDuplicate) return
    setSavingDuplicate(true)
    setError(null)
    const input = duplicateEventInput(event, attendees, crypto.randomUUID(), t('calendar.event.untitled'))
    void api.createEvent(input)
      .then((saved) => {
        useUi.getState().toast({ title: t('calendar.event.copied'), tone: 'success' })
        onRevision(saved.id, saved.rev)
        onChanged(saved.id)
      })
      .catch((cause: unknown) => {
        setError(errorMessage(cause, t('calendar.event.duplicate_failed')))
      })
      .finally(() => setSavingDuplicate(false))
  }

  const exportEvent = (): void => {
    if (!event || !event.calendarId || sharedEvent) return
    void api.exportIcs(event.calendarId, event.id)
      .then((content) => {
        downloadCalendarText(event.title || t('calendar.event.untitled'), content, 'ics')
        useUi.getState().toast({ title: t('calendar.event.exported'), tone: 'success' })
      })
      .catch((cause: unknown) => {
        setError(errorMessage(cause, t('calendar.event.export_failed')))
      })
  }

  const zone = event ? eventTimeZone(event.start, accountTimeZone) : null
  const startMillis = event ? Number(temporalValueToEpochMs(event.start, accountTimeZone)) : 0

  return {
    event,
    loading,
    minutes,
    attendees,
    files,
    uploading,
    sharedEvent,
    savingReminders,
    savingAttendees,
    savingColor,
    savingConference,
    savingSnooze,
    savingDuplicate,
    customReminder,
    contacts,
    contactListId,
    draft,
    error,
    transfer,
    templatesOpen,
    rev,
    zone,
    startMillis,
    setCustomReminder,
    setDraft,
    setTransfer,
    setTemplatesOpen,
    addCustomReminder,
    toggleReminder,
    updateAttendees,
    inviteAttendee,
    uploadAttachments,
    removeFile,
    changeColor,
    snooze,
    changeConference,
    changeZone,
    duplicate,
    exportEvent,
  }
}