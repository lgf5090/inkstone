import { useEffect, useId, useState } from 'react'
import { Clock, Send, X } from 'lucide-react'
import type { EmailScheduledSend } from '@shared/email/model'
import { Button, IconButton } from '../../components/primitives'
import { Field } from '../../components/form'
import { DatePicker } from '../../components/date-picker'
import { Modal, confirm } from '../../components/overlay'
import { navigateToAddress, navigateToPath } from '../../lib/app-history'
import { t } from '../../lib/i18n'
import { fullTime } from '../../lib/time'
import { useUi } from '../../store/ui'
import { emailFolderPath } from './email-address'
import { useEmailStore } from './store'

const DAY_MS = 24 * 60 * 60 * 1000
const SCHEDULE_HISTORY_RETENTION_DAYS = 30
const SCHEDULE_HISTORY_RETENTION_MS = SCHEDULE_HISTORY_RETENTION_DAYS * DAY_MS

function localDateTimeValue(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function ScheduledSendPanel({ open, accountId, onClose }: {
  open: boolean
  accountId: string
  onClose: () => void
}) {
  const scheduledActive = useEmailStore((state) => state.scheduledActive)
  const scheduledHistory = useEmailStore((state) => state.scheduledHistory)
  const scheduledActiveStatus = useEmailStore((state) => state.scheduledActiveStatus)
  const scheduledHistoryStatus = useEmailStore((state) => state.scheduledHistoryStatus)
  const scheduledActiveError = useEmailStore((state) => state.scheduledActiveError)
  const scheduledHistoryError = useEmailStore((state) => state.scheduledHistoryError)
  const scheduledHistoryCursor = useEmailStore((state) => state.scheduledHistoryCursor)
  const loadScheduledSends = useEmailStore((state) => state.loadScheduledSends)
  const cancelScheduledSend = useEmailStore((state) => state.cancelScheduledSend)
  const rescheduleScheduledSend = useEmailStore((state) => state.rescheduleScheduledSend)
  const cleanupScheduledSends = useEmailStore((state) => state.cleanupScheduledSends)
  const [reschedulingJob, setReschedulingJob] = useState<EmailScheduledSend | null>(null)
  const [rescheduleDate, setRescheduleDate] = useState('')
  const [historyCursors, setHistoryCursors] = useState<Array<string | null>>([null])
  const [historyPageIndex, setHistoryPageIndex] = useState(0)
  const activeTitleId = useId()
  const historyTitleId = useId()

  const composeNew = (): void => {
    onClose()
    navigateToAddress(emailFolderPath(accountId, 'inbox'), 'compose=new')
  }

  const viewSent = (): void => {
    onClose()
    navigateToPath(emailFolderPath(accountId, 'sent'))
  }

  useEffect(() => {
    if (!open) return
    setHistoryCursors([null])
    setHistoryPageIndex(0)
    void loadScheduledSends(accountId)
    void loadScheduledSends(accountId, { history: true })
  }, [accountId, open, loadScheduledSends])

  const sendNow = async (job: EmailScheduledSend): Promise<void> => {
    const updated = await rescheduleScheduledSend(accountId, job.id, new Date(Date.now() + 1000).toISOString())
    useUi.getState().toast({
      title: t(updated ? 'email.schedule.sent_now' : 'email.compose.schedule_failed'),
      tone: updated ? 'success' : 'danger',
    })
  }

  const cancel = async (job: EmailScheduledSend): Promise<void> => {
    const cancelled = await cancelScheduledSend(accountId, job.id)
    useUi.getState().toast({
      title: t(cancelled ? 'email.compose.send_cancelled' : 'email.compose.send_cancel_failed'),
      tone: cancelled ? 'success' : 'danger',
    })
  }

  const beginReschedule = (job: EmailScheduledSend): void => {
    setRescheduleDate(localDateTimeValue(new Date(job.sendAt)))
    setReschedulingJob(job)
  }

  const saveReschedule = async (): Promise<void> => {
    if (!reschedulingJob || !rescheduleDate) return
    const at = new Date(rescheduleDate)
    if (!Number.isFinite(at.getTime()) || at.getTime() <= Date.now()) return
    const updated = await rescheduleScheduledSend(accountId, reschedulingJob.id, at.toISOString())
    if (!updated) {
      useUi.getState().toast({
        title: useEmailStore.getState().scheduledActiveError ?? t('email.compose.schedule_failed'),
        tone: 'danger',
      })
      return
    }
    setReschedulingJob(null)
    useUi.getState().toast({ title: t('email.compose.schedule_sent', { time: fullTime(Date.parse(updated.sendAt)) }), tone: 'success' })
  }

  const nextHistoryPage = (): void => {
    if (!scheduledHistoryCursor) return
    setHistoryCursors((current) => [...current.slice(0, historyPageIndex + 1), scheduledHistoryCursor])
    setHistoryPageIndex((current) => current + 1)
    void loadScheduledSends(accountId, { history: true, cursor: scheduledHistoryCursor })
  }

  const previousHistoryPage = (): void => {
    if (historyPageIndex === 0) return
    const previous = historyPageIndex - 1
    const cursor = historyCursors[previous]
    setHistoryPageIndex(previous)
    void loadScheduledSends(accountId, { history: true, ...(cursor ? { cursor } : {}), append: false })
  }

  const cleanupHistory = async (): Promise<void> => {
    const confirmed = await confirm({ title: t('common.delete'), confirmLabel: t('common.delete'), tone: 'danger' })
    if (!confirmed) return
    const deleted = await cleanupScheduledSends(accountId, Date.now() - SCHEDULE_HISTORY_RETENTION_MS)
    if (deleted === null) {
      useUi.getState().toast({ title: useEmailStore.getState().scheduledHistoryError ?? t('common.delete_failed'), tone: 'danger' })
      return
    }
    setHistoryCursors([null])
    setHistoryPageIndex(0)
  }

  const jobRow = (job: EmailScheduledSend) => {
    const statusLabel = job.status === 'queued'
      ? t('preview.kanban_status_scheduled')
      : job.status === 'running'
        ? t('email.settings.delivery_status_sending')
        : job.status === 'sent'
          ? t('email.folder.sent')
          : job.status === 'failed'
            ? t('email.list.send_failed')
            : t('email.compose.send_cancelled')
    return (
      <li key={job.id} className="space-y-1 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2">
        <div className="flex items-center gap-2">
          <span
            className="min-w-0 flex-1 truncate text-[length:var(--text-13)] text-[var(--text-primary)]"
            title={job.subject || t('email.list.no_subject')}
          >
            {job.subject || t('email.list.no_subject')}
          </span>
          <span className="shrink-0 text-[length:var(--text-11)] text-[var(--text-tertiary)]">{statusLabel}</span>
          {job.status === 'queued' && (
            <>
              <IconButton label={t('email.schedule.send_now')} size="xs" onClick={() => { void sendNow(job) }}>
                <Send size={12} />
              </IconButton>
              <IconButton label={t('common.edit')} size="xs" onClick={() => beginReschedule(job)}>
                <Clock size={12} />
              </IconButton>
              <IconButton label={t('common.delete')} size="xs" onClick={() => { void cancel(job) }}>
                <X size={12} />
              </IconButton>
            </>
          )}
        </div>
        <div className="truncate text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
          {job.recipients || t('email.schedule.no_recipients')}
        </div>
        <div className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{fullTime(Date.parse(job.sendAt))}</div>
        {job.lastError && <div role="alert" className="text-[length:var(--text-11-5)] text-[var(--danger)]">{job.lastError}</div>}
      </li>
    )
  }

  return (
    <>
      <Modal
        open={open && !reschedulingJob}
        onClose={onClose}
        width={680}
        title={t('email.compose.schedule_send')}
        footer={(
          <div className="flex w-full items-center justify-between gap-2">
            <Button size="sm" variant="ghost" onClick={() => { void cleanupHistory() }} disabled={scheduledHistoryStatus === 'loading'}>
              {t('common.delete')}
            </Button>
            <Button size="sm" onClick={onClose}>{t('common.close')}</Button>
          </div>
        )}
      >
        <div className="space-y-4">
          <section className="space-y-2" aria-labelledby={activeTitleId}>
            <h3 id={activeTitleId} className="m-0 text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">
              {t('email.schedule.active_title')}
            </h3>
            {scheduledActiveStatus === 'loading' && <p className="text-sm text-[var(--text-tertiary)]">{t('common.loading')}</p>}
            {scheduledActiveError && (
              <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--r-sm)] bg-[var(--danger-soft)] px-2.5 py-1.5 text-[length:var(--text-12)] text-[var(--danger)]">
                <span>{scheduledActiveError}</span>
                <Button size="sm" variant="ghost" onClick={() => { void loadScheduledSends(accountId) }}>{t('common.retry')}</Button>
              </div>
            )}
            {scheduledActiveStatus === 'ready' && scheduledActive.length === 0 && (
              <div className="rounded-[var(--r-md)] border border-dashed border-[var(--border-subtle)] px-3 py-4 text-center">
                <p className="m-0 text-[length:var(--text-13)] font-medium text-[var(--text-secondary)]">
                  {t('email.schedule.empty_active')}
                </p>
                <p className="m-0 mt-1 text-[length:var(--text-12)] text-[var(--text-tertiary)]">
                  {t('email.schedule.empty_active_hint')}
                </p>
                <Button size="sm" variant="ghost" className="mt-2" onClick={composeNew}>
                  {t('email.compose.title_new')}
                </Button>
              </div>
            )}
            {scheduledActive.length > 0 && <ul className="space-y-2">{scheduledActive.map(jobRow)}</ul>}
          </section>
          <section className="space-y-2" aria-labelledby={historyTitleId}>
            <h3 id={historyTitleId} className="m-0 text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">
              {t('email.schedule.history_title')}
            </h3>
            {scheduledHistoryStatus === 'loading' && <p className="text-sm text-[var(--text-tertiary)]">{t('common.loading')}</p>}
            {scheduledHistoryError && (
              <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--r-sm)] bg-[var(--danger-soft)] px-2.5 py-1.5 text-[length:var(--text-12)] text-[var(--danger)]">
                <span>{scheduledHistoryError}</span>
                <Button size="sm" variant="ghost" onClick={() => { void loadScheduledSends(accountId, { history: true }) }}>{t('common.retry')}</Button>
              </div>
            )}
            {scheduledHistoryStatus === 'ready' && scheduledHistory.length === 0 && (
              <div className="rounded-[var(--r-md)] border border-dashed border-[var(--border-subtle)] px-3 py-4 text-center">
                <p className="m-0 text-[length:var(--text-13)] font-medium text-[var(--text-secondary)]">
                  {t('email.schedule.empty_history')}
                </p>
                <p className="m-0 mt-1 text-[length:var(--text-12)] text-[var(--text-tertiary)]">
                  {t('email.schedule.empty_history_hint', { days: SCHEDULE_HISTORY_RETENTION_DAYS })}
                </p>
                <Button size="sm" variant="ghost" className="mt-2" onClick={viewSent}>
                  {t('email.schedule.view_sent')}
                </Button>
              </div>
            )}
            {scheduledHistory.length > 0 && <ul className="space-y-2">{scheduledHistory.map(jobRow)}</ul>}
            {scheduledHistoryCursor && (
              <nav className="flex items-center justify-between" aria-label={t('email.list.pagination')}>
                <Button size="sm" variant="ghost" disabled={historyPageIndex === 0 || scheduledHistoryStatus === 'loading'} onClick={previousHistoryPage}>
                  {t('email.list.page_prev')}
                </Button>
                <Button size="sm" variant="ghost" disabled={scheduledHistoryStatus === 'loading'} onClick={nextHistoryPage}>
                  {t('email.list.page_next')}
                </Button>
              </nav>
            )}
          </section>
        </div>
      </Modal>
      <Modal
        open={Boolean(reschedulingJob)}
        onClose={() => setReschedulingJob(null)}
        width={420}
        title={t('email.compose.schedule_send')}
        footer={(
          <div className="flex w-full items-center justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setReschedulingJob(null)}>
              {t('common.cancel')}
            </Button>
            <Button size="sm" onClick={() => { void saveReschedule() }} disabled={!rescheduleDate || !Number.isFinite(new Date(rescheduleDate).getTime()) || new Date(rescheduleDate).getTime() <= Date.now()}>
              {t('common.save')}
            </Button>
          </div>
        )}
      >
        <Field label={t('preview.kanban_select_date')} required>
          <DatePicker label={t('preview.kanban_select_date')} value={rescheduleDate} onChange={setRescheduleDate} withTime />
        </Field>
      </Modal>
    </>
  )
}
