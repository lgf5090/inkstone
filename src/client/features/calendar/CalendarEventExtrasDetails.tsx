import { CALENDAR_REMINDER_MINUTES, MAX_REMINDER_MINUTES } from '@shared/calendar/model'
import { t } from '../../lib/i18n'
import { useUi } from '../../store/ui'
import { Button, IconButton } from '../../components/primitives'
import { Input, commitOnEnter } from '../../components/form'
import { Copy, Trash2, Video } from 'lucide-react'
import { CALENDAR_COLOR_PRESETS, CALENDAR_COLOR_LABEL_KEYS } from './model'
import { CalendarTimeZoneField } from './CalendarTimeZoneField'
import { leadLabel, clockText } from './calendar-event-extras-helpers'
import type { EventExtrasState } from './useEventExtras'

export function CalendarEventExtrasDetails({
  state,
  accountTimeZone,
  locale,
  readOnly,
}: {
  state: EventExtrasState
  accountTimeZone: string
  locale: string
  readOnly: boolean
}) {
  const {
    event,
    rev,
    zone,
    startMillis,
    minutes,
    customReminder,
    savingReminders,
    savingColor,
    savingConference,
    savingSnooze,
    sharedEvent,
  } = state
  return (
    <>
      <p className="mt-1 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('calendar.calendar.color')}</p>
      <div role="group" aria-label={t('calendar.calendar.color')} className="mt-1.5 flex flex-wrap items-center gap-1.5">
        <Button
          size="sm"
          variant={event?.color ? 'secondary' : 'primary'}
          aria-pressed={!event?.color}
          disabled={rev === null || readOnly || savingColor}
          onClick={() => state.changeColor(null)}
        >
          {t('calendar.event.no_color')}
        </Button>
        {CALENDAR_COLOR_PRESETS.map((color, index) => (
          <button
            key={color}
            type="button"
            aria-label={t(CALENDAR_COLOR_LABEL_KEYS[index]!)}
            aria-pressed={event?.color?.toLowerCase() === color}
            disabled={rev === null || readOnly || savingColor}
            onClick={() => state.changeColor(color)}
            className="calendar-color-swatch size-6 rounded-full border border-[var(--border-subtle)] transition-transform hover:scale-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:opacity-45"
            style={{ backgroundColor: color }}
          />
        ))}
      </div>

      <p className="mt-1 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
        {t('calendar.settings.reminder')}
      </p>
      <div className="mt-1.5 flex flex-wrap gap-1.5" role="group" aria-label={t('calendar.settings.reminder')}>
        {CALENDAR_REMINDER_MINUTES.map((lead) => (
          <Button
            key={lead}
            size="sm"
            variant={minutes.includes(lead) ? 'primary' : 'secondary'}
            aria-pressed={minutes.includes(lead)}
            disabled={rev === null || readOnly || savingReminders}
            onClick={() => state.toggleReminder(lead)}
          >
            {leadLabel(lead)}
          </Button>
        ))}
        {minutes
          .filter(lead => !(CALENDAR_REMINDER_MINUTES as readonly number[]).includes(lead))
          .map(lead => (
            <Button
              key={`custom-${lead}`}
              size="sm"
              variant="primary"
              aria-pressed
              disabled={rev === null || readOnly || savingReminders}
              onClick={() => state.toggleReminder(lead)}
            >
              {leadLabel(lead)}
            </Button>
          ))}
      </div>
      <div className="mt-1.5 flex items-center gap-1.5">
        <Input
          type="number"
          inputMode="numeric"
          min={0}
          max={MAX_REMINDER_MINUTES}
          step={1}
          value={customReminder}
          aria-label={t('calendar.extras.custom_reminder')}
          placeholder={t('calendar.extras.custom_reminder_hint', { days: MAX_REMINDER_MINUTES / 1440 })}
          disabled={rev === null || readOnly || savingReminders}
          className="h-8 min-w-0 flex-1 text-[length:var(--text-12)]"
          onChange={change => state.setCustomReminder(change.target.value)}
          onKeyDown={(keyEvent) => { commitOnEnter(keyEvent, state.addCustomReminder) }}
        />
        <Button
          size="sm"
          variant="secondary"
          disabled={!customReminder.trim() || rev === null || readOnly || savingReminders}
          onClick={state.addCustomReminder}
        >
          {t('calendar.extras.add_reminder')}
        </Button>
      </div>
      {rev !== null && minutes.length === 0 && (
        <p className="mt-1.5 text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">
          {t('calendar.extras.follow_default')}
        </p>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-1.5" role="group" aria-label={t('calendar.extras.snooze')}>
        <span className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('calendar.extras.snooze')}</span>
        {[5, 10, 30].map(snoozeMinutes => (
          <Button
            key={snoozeMinutes}
            size="sm"
            variant="ghost"
            disabled={rev === null || readOnly || sharedEvent || savingSnooze}
            onClick={() => state.snooze(snoozeMinutes)}
          >
            {t('calendar.extras.snooze_minutes', { minutes: snoozeMinutes })}
          </Button>
        ))}
      </div>

      <p className="mt-2.5 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
        {t('calendar.extras.timezone')}
      </p>
      {event?.allDay ? (
        <p className="mt-1 text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">
          {t('calendar.extras.timezone_all_day')}
        </p>
      ) : (
        <>
          <CalendarTimeZoneField
            className="mt-1.5 w-full"
            label={t('calendar.extras.timezone')}
            value={zone ?? accountTimeZone}
            disabled={rev === null || readOnly}
            onChange={state.changeZone}
          />
          <p className="mt-1.5 text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">
            {t('calendar.extras.timezone_shown', {
              local: clockText(startMillis, zone ?? accountTimeZone, locale),
              account: clockText(startMillis, accountTimeZone, locale),
            })}
          </p>
        </>
      )}

      <p className="mt-2.5 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
        {t('calendar.extras.conference')}
      </p>
      {event?.conference
        ? (
            <div className="mt-1 flex items-center gap-1.5">
              <Video size={12} className="shrink-0 text-[var(--text-tertiary)]" aria-hidden="true" />
              <a
                href={event.conference.joinUrl}
                target="_blank"
                rel="noreferrer noopener"
                className="min-w-0 flex-1 truncate text-[length:var(--text-11-5)] text-[var(--accent-on-soft)] underline-offset-2 hover:underline"
              >
                {event.conference.meetingId || event.conference.joinUrl}
              </a>
              <IconButton
                size="xs"
                label={t('common.copy')}
                onClick={() => {
                  void navigator.clipboard.writeText(event.conference?.joinUrl ?? '').then(
                    () => useUi.getState().toast({ title: t('common.copied'), tone: 'success' }),
                    () => useUi.getState().toast({ title: t('preview.could_not_copy'), tone: 'danger' }),
                  )
                }}
              >
                <Copy size={11} />
              </IconButton>
              <IconButton
                size="xs"
                label={t('calendar.extras.remove_conference')}
                disabled={rev === null || readOnly || savingConference}
                onClick={() => state.changeConference(false)}
              >
                <Trash2 size={11} />
              </IconButton>
            </div>
          )
        : (
            <Button
              size="sm"
              variant="secondary"
              icon={<Video size={12} />}
              className="mt-1.5"
              disabled={rev === null || readOnly || savingConference}
              loading={savingConference}
              onClick={() => state.changeConference(true)}
            >
              {t('calendar.extras.add_conference')}
            </Button>
          )}
    </>
  )
}