import type { Dispatch, SetStateAction } from 'react'
import type { CalendarMetaDto, CalendarTemplateDto } from '@shared/calendar/model'
import type { NewCalendarEvent } from './CalendarEventDialog'
import type { ConflictView } from './conflict'
import type { ConflictResolution, RecurrenceOccurrenceRequest } from './persistence'
import type { ConflictTarget } from './CalendarConflictDialog'
import type { PrintSheet } from './print'
import { CalendarBatchDialog } from './CalendarBatchDialog'
import { CalendarSettings } from './CalendarSettings'
import { CalendarQuickAdd } from './CalendarQuickAdd'
import { CalendarEventDialog } from './CalendarEventDialog'
import { CalendarContactsDialog } from './CalendarContactsDialog'
import { CalendarTemplatesDialog } from './CalendarTemplatesDialog'
import { CalendarAlmanacDialog } from './CalendarAlmanacDialog'
import { CountdownDialog } from './CalendarCountdowns'
import { CalendarFilteredSearch } from './CalendarFilteredSearch'
import { CalendarConnections } from './CalendarConnections'
import { CalendarPrintSheet } from './CalendarPrintSheet'
import { CalendarShortcutsDialog } from './CalendarShortcutsDialog'
import { CalendarSchedulingDialog } from './CalendarSchedulingDialog'
import { CalendarResourcesDialog } from './CalendarResourcesDialog'
import { CalendarFreeBusyDialog } from './CalendarFreeBusyDialog'
import { CalendarRecurrenceDialog } from './CalendarRecurrenceDialog'
import { CalendarConflictDialog } from './CalendarConflictDialog'
import { useCalendarApp } from '@dayflow/react'
import { useUi } from '../../store/ui'
import { t } from '../../lib/i18n'
import { navigateToPath } from '../../lib/app-history'
import { defaultCalendarId } from './calendar-surface-support'
import { calendarSearchResultDate } from './CalendarFilteredSearch'
import { eventCalendarIds } from './model'

type CountdownsApi = ReturnType<typeof import('./CalendarCountdowns').useCountdowns>

type CalendarSurfaceDialogsProps = {
  app: ReturnType<typeof useCalendarApp>['app']
  meta: CalendarMetaDto
  onSavePreferences: import('./calendar-surface-support').CalendarSurfaceProps['onSavePreferences']
  createStart: Date | null
  setCreateStart: Dispatch<SetStateAction<Date | null>>
  template: CalendarTemplateDto | null
  setTemplate: Dispatch<SetStateAction<CalendarTemplateDto | null>>
  batchDialogOpen: boolean
  setBatchDialogOpen: Dispatch<SetStateAction<boolean>>
  selectedEvents: ReturnType<ReturnType<typeof useCalendarApp>['app']['getEvents']>
  moveSelectedEvents: (date: string, time: string) => void
  colorSelectedEvents: (color: string) => void
  settingsOpen: boolean
  setSettingsOpen: Dispatch<SetStateAction<boolean>>
  setConnectionsOpen: Dispatch<SetStateAction<boolean>>
  quickAddOpen: boolean
  setQuickAddOpen: Dispatch<SetStateAction<boolean>>
  contactsOpen: boolean
  setContactsOpen: Dispatch<SetStateAction<boolean>>
  templatesOpen: boolean
  setTemplatesOpen: Dispatch<SetStateAction<boolean>>
  almanacDate: string | null
  setAlmanacDate: Dispatch<SetStateAction<string | null>>
  countdowns: CountdownsApi
  countdownEditing: import('@shared/calendar/countdown').CalendarCountdownDto | null | undefined
  setCountdownEditing: Dispatch<SetStateAction<import('@shared/calendar/countdown').CalendarCountdownDto | null | undefined>>
  filteredSearchOpen: boolean
  setFilteredSearchOpen: Dispatch<SetStateAction<boolean>>
  setExtrasReadOnly: Dispatch<SetStateAction<boolean>>
  connectionsOpen: boolean
  printSheet: PrintSheet | null
  shortcutsOpen: boolean
  setShortcutsOpen: Dispatch<SetStateAction<boolean>>
  schedulingOpen: boolean
  setSchedulingOpen: Dispatch<SetStateAction<boolean>>
  resourcesOpen: boolean
  setResourcesOpen: Dispatch<SetStateAction<boolean>>
  freeBusyOpen: boolean
  setFreeBusyOpen: Dispatch<SetStateAction<boolean>>
  recurrenceRequest: RecurrenceOccurrenceRequest | null
  setRecurrenceRequest: Dispatch<SetStateAction<RecurrenceOccurrenceRequest | null>>
  markExceptionMaster: (masterId: string) => void
  dropOccurrencesForMaster: (masterId: string) => void
  reloadRef: { current: (eventId?: string, status?: number) => Promise<unknown> }
  refreshRef: { current: () => Promise<unknown> }
  conflict: ConflictTarget | null
  conflictView: ConflictView
  decideConflict: (resolution: ConflictResolution) => void
}

export function CalendarSurfaceDialogs(props: CalendarSurfaceDialogsProps) {
  const { app, meta, onSavePreferences, createStart, setCreateStart, template, setTemplate, batchDialogOpen, setBatchDialogOpen, selectedEvents, moveSelectedEvents, colorSelectedEvents, settingsOpen, setSettingsOpen, setConnectionsOpen, quickAddOpen, setQuickAddOpen, contactsOpen, setContactsOpen, templatesOpen, setTemplatesOpen, almanacDate, setAlmanacDate, countdowns, countdownEditing, setCountdownEditing, filteredSearchOpen, setFilteredSearchOpen, setExtrasReadOnly, connectionsOpen, printSheet, shortcutsOpen, setShortcutsOpen, schedulingOpen, setSchedulingOpen, resourcesOpen, setResourcesOpen, freeBusyOpen, setFreeBusyOpen, recurrenceRequest, setRecurrenceRequest, markExceptionMaster, dropOccurrencesForMaster, reloadRef, refreshRef, conflict, conflictView, decideConflict } = props
  return (
    <>
      {batchDialogOpen && selectedEvents.length > 1 && (
        <CalendarBatchDialog
          open
          events={selectedEvents}
          timeZone={meta.preferences.timeZone}
          onClose={() => setBatchDialogOpen(false)}
          onMove={moveSelectedEvents}
          onColor={colorSelectedEvents}
        />
      )}

      {settingsOpen && (
        <CalendarSettings
          open
          preferences={meta.preferences}
          onClose={() => setSettingsOpen(false)}
          onSave={onSavePreferences}
          onOpenConnections={() => {
            setSettingsOpen(false)
            setConnectionsOpen(true)
          }}
        />
      )}

      {quickAddOpen && (
        <CalendarQuickAdd
          open
          app={app}
          timeZone={meta.preferences.timeZone}
          onClose={() => setQuickAddOpen(false)}
        />
      )}

      {createStart && (
        <CalendarEventDialog
          open
          initialStart={createStart}
          timeZone={meta.preferences.timeZone}
          calendars={meta.calendars}
          resources={meta.resources ?? []}
          defaultCalendarId={defaultCalendarId(meta)}
          template={template}
          onClose={() => { setCreateStart(null); setTemplate(null) }}
          onCreate={(draft: NewCalendarEvent) => {
            app.addEvent({
              id: crypto.randomUUID(),
              title: draft.title,
              description: draft.description || undefined,
              start: draft.allDay ? draft.startDate : draft.start,
              end: draft.allDay ? draft.endDate : draft.end,
              allDay: draft.allDay,
              calendarId: draft.calendarId,
              calendarIds: [draft.calendarId],
              meta: {
                ...(draft.color ? { color: draft.color } : {}),
                ...(draft.resourceId ? { resourceId: draft.resourceId } : {}),
                ...(draft.location ? { location: draft.location } : {}),
              },
            })
            useUi.getState().toast({ title: t('calendar.event.created'), tone: 'success' })
            setCreateStart(null)
            setTemplate(null)
          }}
        />
      )}

      <CalendarContactsDialog
        open={contactsOpen}
        onClose={() => setContactsOpen(false)}
        onChanged={async () => { await refreshRef.current() }}
      />

      <CalendarTemplatesDialog
        open={templatesOpen}
        onUse={(chosen) => {
          setTemplatesOpen(false)
          setTemplate(chosen)
          setCreateStart(new Date())
        }}
        onClose={() => setTemplatesOpen(false)}
      />

      <CalendarAlmanacDialog
        open={almanacDate !== null}
        dateKey={almanacDate}
        countdowns={countdowns.items}
        onClose={() => setAlmanacDate(null)}
        onJump={(path) => navigateToPath(path)}
      />

      {countdownEditing !== undefined && (
        <CountdownDialog
          key={countdownEditing?.id ?? 'new'}
          open
          item={countdownEditing}
          timeZone={meta.preferences.timeZone}
          onClose={() => setCountdownEditing(undefined)}
          onSaved={() => { void countdowns.reload() }}
        />
      )}

      <CalendarFilteredSearch
        open={filteredSearchOpen}
        calendars={meta.calendars}
        timeZone={meta.preferences.timeZone}
        onClose={() => setFilteredSearchOpen(false)}
        onPick={(result) => {
          const date = calendarSearchResultDate(result, meta.preferences.timeZone)
          if (date) app.setCurrentDate(date)
          app.highlightEvent(result.event.id)
          app.selectEvent(result.event.id)
          const ids = eventCalendarIds(result.event)
          setExtrasReadOnly(ids.some(id => meta.calendars.find(calendar => calendar.id === id)?.readOnly === true))
        }}
      />

      <CalendarConnections
        open={connectionsOpen}
        connections={meta.connections}
        onClose={() => setConnectionsOpen(false)}
        onChanged={async () => { await refreshRef.current() }}
      />

      <CalendarPrintSheet sheet={printSheet} />

      <CalendarShortcutsDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />

      <CalendarSchedulingDialog
        open={schedulingOpen}
        calendars={meta.calendars}
        onClose={() => setSchedulingOpen(false)}
      />

      <CalendarResourcesDialog
        open={resourcesOpen}
        onClose={() => setResourcesOpen(false)}
        onChanged={async () => { await refreshRef.current() }}
      />

      <CalendarFreeBusyDialog
        open={freeBusyOpen}
        calendars={meta.calendars}
        timeZone={meta.preferences.timeZone}
        workingHours={meta.preferences.workingHours}
        initialDate={app.getCurrentDate()}
        onClose={() => setFreeBusyOpen(false)}
        onPick={(start) => { setCreateStart(start) }}
      />

      {recurrenceRequest && (
        <CalendarRecurrenceDialog
          request={recurrenceRequest}
          timeZone={meta.preferences.timeZone}
          onClose={() => setRecurrenceRequest(null)}
          onApplied={async () => {
            markExceptionMaster(recurrenceRequest.masterId)
            dropOccurrencesForMaster(recurrenceRequest.masterId)
            await reloadRef.current()
          }}
        />
      )}

      {conflict && (
        <CalendarConflictDialog
          key={conflict.id}
          request={conflict}
          view={conflictView}
          onDecide={decideConflict}
        />
      )}

    </>
  )
}
