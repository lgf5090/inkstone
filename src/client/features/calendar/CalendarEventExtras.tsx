import { t } from '../../lib/i18n'
import { IconButton } from '../../components/primitives'
import { X } from 'lucide-react'
import { CalendarEventExtrasHeader } from './CalendarEventExtrasHeader'
import { CalendarEventExtrasDetails } from './CalendarEventExtrasDetails'
import { CalendarEventExtrasPeople } from './CalendarEventExtrasPeople'
import { CalendarEventTransferDialog } from './CalendarEventTransferDialog'
import { CalendarTemplatesDialog } from './CalendarTemplatesDialog'
import { useEventExtras } from './useEventExtras'
import type { CalendarEventExtrasProps } from './calendar-event-extras-helpers'

export function CalendarEventExtras({
  eventId,
  accountTimeZone,
  locale,
  calendars,
  readOnly = false,
  onClose,
  onRevision,
  onChanged,
}: CalendarEventExtrasProps) {
  const state = useEventExtras({ eventId, accountTimeZone, locale, calendars, readOnly, onClose, onRevision, onChanged })
  const { event, loading, error, sharedEvent, minutes, attendees, transfer, templatesOpen } = state

  if (loading || (!event && error)) {
    return (
      <section className="calendar-event-extras max-h-[var(--calendar-scroll-max-height)] shrink-0 overflow-y-auto overscroll-contain border-t border-[var(--border-subtle)] px-3 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="min-w-0 flex-1 truncate text-[length:var(--text-12-5)] font-semibold text-[var(--text-primary)]">
            {loading ? t('calendar.extras.loading') : t('calendar.extras.load_failed')}
          </h3>
          <IconButton label={t('common.close')} size="sm" onClick={onClose}>
            <X size={14} aria-hidden="true" />
          </IconButton>
        </div>
        {loading ? (
          <p role="status" className="mt-2 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
            {t('calendar.extras.loading')}
          </p>
        ) : (
          <p role="alert" className="mt-2 text-[length:var(--text-11-5)] text-[var(--danger)]">{error}</p>
        )}
      </section>
    )
  }

  return (
    <section className="calendar-event-extras max-h-[var(--calendar-scroll-max-height)] shrink-0 overflow-y-auto overscroll-contain border-t border-[var(--border-subtle)] px-3 py-2.5">
      <CalendarEventExtrasHeader state={state} readOnly={readOnly} onClose={onClose} />
      <CalendarEventExtrasDetails state={state} accountTimeZone={accountTimeZone} locale={locale} readOnly={readOnly} />
      <CalendarEventExtrasPeople state={state} readOnly={readOnly} />

      {error && (
        <p role="alert" className="mt-1.5 text-[length:var(--text-11-5)] text-[var(--danger)]">
          {error}
        </p>
      )}

      {templatesOpen && event && (
        <CalendarTemplatesDialog
          open
          event={event}
          onClose={() => state.setTemplatesOpen(false)}
        />
      )}

      {transfer && event && (
        <CalendarEventTransferDialog
          open
          mode={transfer}
          event={event}
          calendars={calendars}
          reminders={minutes}
          attendees={attendees}
          onClose={() => state.setTransfer(null)}
          onDone={() => { state.setTransfer(null); onChanged(eventId) }}
        />
      )}
    </section>
  )
}