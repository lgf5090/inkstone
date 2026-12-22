import { formatBytes } from '@shared/byte-format'
import type { CalendarAttendeeDto, CalendarAttendeeStatus } from '@shared/calendar/model'
import { t } from '../../lib/i18n'
import { Button, IconButton } from '../../components/primitives'
import { Input, Select } from '../../components/form'
import { Trash2 } from 'lucide-react'
import { CalendarFilePicker } from './CalendarFilePicker'
import { withAttendeeStatus, withoutAttendee } from './attendees'
import { statusLabels } from './calendar-event-extras-helpers'
import type { EventExtrasState } from './useEventExtras'

export function CalendarEventExtrasPeople({
  state,
  readOnly,
}: {
  state: EventExtrasState
  readOnly: boolean
}) {
  const {
    attendees,
    files,
    uploading,
    sharedEvent,
    rev,
    draft,
    contacts,
    contactListId,
    savingAttendees,
  } = state
  const update = (next: CalendarAttendeeDto[]): void => state.updateAttendees(next)
  return (
    <>
      <p className="mt-2.5 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
        {t('calendar.extras.attendees')}
      </p>
      {attendees.length === 0 && (
        <p className="mt-1 text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">
          {t('calendar.extras.no_attendees')}
        </p>
      )}
      <ul className="mt-1.5 flex flex-col gap-1.5">
        {attendees.map((attendee) => (
          <li key={attendee.email} className="flex items-center gap-1.5">
            <span className="min-w-0 flex-1 truncate text-[length:var(--text-11-5)] text-[var(--text-secondary)]" title={attendee.email}>
              {attendee.name || attendee.email}
            </span>
            <Select
              className="w-auto min-w-24 text-[length:var(--text-11-5)]"
              aria-label={`${t('calendar.extras.attendee_status')}: ${attendee.email}`}
              value={attendee.status}
              disabled={rev === null || readOnly || savingAttendees}
              onChange={(change) => { update(withAttendeeStatus(attendees, attendee.email, change.target.value as CalendarAttendeeStatus)) }}
            >
              {Object.entries(statusLabels()).map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </Select>
            <IconButton
              label={t('calendar.extras.remove_attendee', { email: attendee.email })}
              size="sm"
              disabled={readOnly || savingAttendees}
              onClick={() => { update(withoutAttendee(attendees, attendee.email)) }}
            >
              <Trash2 size={13} aria-hidden="true" />
            </IconButton>
          </li>
        ))}
      </ul>
      <form
        className="mt-1.5 flex items-center gap-1.5"
        noValidate
        onSubmit={(submitEvent) => { submitEvent.preventDefault(); state.inviteAttendee() }}
      >
        <Input
          className="min-w-0 flex-1"
          type="email"
          list={contactListId}
          value={draft}
          placeholder={t('calendar.extras.attendee_email')}
          aria-label={t('calendar.extras.attendee_email')}
          disabled={rev === null || readOnly}
          onChange={(change) => { state.setDraft(change.target.value) }}
        />
        <Button size="sm" variant="secondary" type="submit" disabled={rev === null || readOnly || savingAttendees || draft.trim().length === 0}>
          {t('calendar.extras.add_attendee')}
        </Button>
        <datalist id={contactListId}>
          {contacts.map(contact => (
            <option key={contact.email} value={contact.email}>{contact.name}</option>
          ))}
        </datalist>
      </form>

      <p className="mt-2.5 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
        {t('calendar.extras.attachments')}
      </p>
      {files.length === 0 && (
        <p className="mt-1 text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">
          {t('calendar.extras.no_attachments')}
        </p>
      )}
      <ul className="mt-1.5 flex flex-col gap-1">
        {files.map((file) => (
          <li key={file.id} className="flex items-center gap-2">
            <a
              href={file.url}
              download={file.filename}
              title={file.filename}
              className="min-w-0 flex-1 truncate text-[length:var(--text-11-5)] text-[var(--text-secondary)] underline-offset-2 hover:text-[var(--text-primary)] hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent)]"
            >
              {file.filename}
            </a>
            <span className="shrink-0 text-[length:var(--text-11)] text-[var(--text-quaternary)]">
              {formatBytes(file.size)}
            </span>
            <IconButton
              label={t('calendar.extras.remove_attachment', { name: file.filename })}
              size="sm"
              disabled={readOnly || sharedEvent}
              onClick={() => { state.removeFile(file) }}
            >
              <Trash2 size={13} aria-hidden="true" />
            </IconButton>
          </li>
        ))}
      </ul>
      <div className="mt-1.5">
        <CalendarFilePicker
          label={t('calendar.extras.add_attachment')}
          multiple
          disabled={rev === null || readOnly || uploading || sharedEvent}
          onPick={state.uploadAttachments}
        />
      </div>
      {sharedEvent && (
        <p className="mt-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
          {t('calendar.extras.attachments_shared')}
        </p>
      )}
      {uploading && (
        <p role="status" className="mt-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
          {t('calendar.extras.uploading')}
        </p>
      )}
    </>
  )
}