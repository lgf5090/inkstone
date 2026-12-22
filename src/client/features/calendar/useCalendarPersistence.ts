/** Assemble the event write queue and the durable offline outbox around one surface lifetime. */
import { useEffect, useRef, type RefObject } from 'react'
import type { ICalendarApp } from '@dayflow/react'
import { t } from '../../lib/i18n'
import { useUi } from '../../store/ui'
import { toastFailure } from './calendar-notifications'
import { enqueueOutbox, flushOutbox, removeOutbox } from './offline-outbox'
import { EventPersistence, type ConflictRequest, type RecurrenceOccurrenceRequest } from './persistence'
import type { CalendarEditHistory } from './history'

interface UseCalendarPersistenceOptions {
  app: ICalendarApp
  userId: string | undefined
  revs: Map<string, number>
  history: CalendarEditHistory
  persistenceRef: RefObject<EventPersistence | null>
  timeZone: () => string
  fallbackTitle: () => string
  onServerState: (eventId?: string, status?: number) => void | Promise<void>
  onConflict: (request: ConflictRequest) => void | Promise<void>
  onRecurringEdit: () => void
  onRecurrenceOccurrence: (request: RecurrenceOccurrenceRequest) => void
  onReadOnlyEdit: () => void
  onCommitted: (id: string, recurring: boolean) => void
  onDeleted: (id: string, title: string | undefined) => void
  onHistoryChange: () => void
}

type PersistenceCallbacks = Pick<
  UseCalendarPersistenceOptions,
  | 'timeZone'
  | 'fallbackTitle'
  | 'onServerState'
  | 'onConflict'
  | 'onRecurringEdit'
  | 'onRecurrenceOccurrence'
  | 'onReadOnlyEdit'
  | 'onCommitted'
  | 'onDeleted'
  | 'onHistoryChange'
>

export function useCalendarPersistence({
  app,
  userId,
  revs,
  history,
  persistenceRef,
  timeZone,
  fallbackTitle,
  onServerState,
  onConflict,
  onRecurringEdit,
  onRecurrenceOccurrence,
  onReadOnlyEdit,
  onCommitted,
  onDeleted,
  onHistoryChange,
}: UseCalendarPersistenceOptions): void {
  const accountRef = useRef<string | null>(null)
  accountRef.current = userId ?? null
  const callbacksRef = useRef<PersistenceCallbacks>({
    timeZone,
    fallbackTitle,
    onServerState,
    onConflict,
    onRecurringEdit,
    onRecurrenceOccurrence,
    onReadOnlyEdit,
    onCommitted,
    onDeleted,
    onHistoryChange,
  })
  callbacksRef.current = {
    timeZone,
    fallbackTitle,
    onServerState,
    onConflict,
    onRecurringEdit,
    onRecurrenceOccurrence,
    onReadOnlyEdit,
    onCommitted,
    onDeleted,
    onHistoryChange,
  }

  useEffect(() => {
    const callbacks = (): PersistenceCallbacks => callbacksRef.current
    const persistence = new EventPersistence({
      app,
      revs,
      history,
      timeZone: () => callbacks().timeZone(),
      fallbackTitle: () => callbacks().fallbackTitle(),
      onServerState: (eventId, status) => callbacks().onServerState(eventId, status),
      onError: error => toastFailure(t('calendar.error.save_failed'), error),
      onConflict: request => { void callbacks().onConflict(request) },
      onRecurringEdit: () => callbacks().onRecurringEdit(),
      onRecurrenceOccurrence: request => callbacks().onRecurrenceOccurrence(request),
      onOffline: async (entry) => {
        const account = accountRef.current
        if (!account) {
          toastFailure(t('calendar.error.save_failed'), new Error('No signed-in account is available for offline sync.'))
          return false
        }
        try {
          if (entry.kind === 'delete') {
            const rev = entry.rev
            if (rev === null) {
              await removeOutbox(account, entry.eventId)
              return true
            }
            await enqueueOutbox(account, { ...entry, rev, at: Date.now() })
          } else {
            await enqueueOutbox(account, { ...entry, at: Date.now() })
          }
        } catch (error) {
          toastFailure(t('calendar.error.save_failed'), error)
          return false
        }
        useUi.getState().toast({ title: t('calendar.offline.queued'), tone: 'warning' })
        return true
      },
      onReadOnlyEdit: () => callbacks().onReadOnlyEdit(),
      onCommitted: (id, recurring) => {
        callbacks().onHistoryChange()
        callbacks().onCommitted(id, recurring)
      },
      onDeleted: (id, title) => {
        callbacks().onHistoryChange()
        callbacks().onDeleted(id, title)
      },
    })
    persistenceRef.current = persistence
    const dispose = persistence.start()
    return () => {
      dispose()
      if (persistenceRef.current === persistence) persistenceRef.current = null
    }
  }, [app, history, persistenceRef, revs, userId])

  useEffect(() => {
    if (!userId) return
    let cancelled = false
    const flush = async (): Promise<void> => {
      try {
        const result = await flushOutbox(userId, {
          onConflict: request => {
            const current = persistenceRef.current
            if (!current) return
            current.acceptConflict(request)
            void callbacksRef.current.onConflict(request)
          },
        })
        if (cancelled) return
        if (result.dropped > 0) {
          useUi.getState().toast({
            title: t('calendar.sync.failed', { name: t('calendar.app.title') }),
            tone: 'danger',
          })
        }
        if (result.flushed > 0 || result.dropped > 0) await callbacksRef.current.onServerState()
      } catch (error) {
        if (!cancelled) toastFailure(t('calendar.error.save_failed'), error)
      }
    }
    void flush()
    const online = (): void => { void flush() }
    window.addEventListener('online', online)
    return () => {
      cancelled = true
      window.removeEventListener('online', online)
    }
  }, [persistenceRef, userId])
}