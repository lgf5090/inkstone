import { useEffect, useRef, useState } from 'react'
import type { Dispatch, RefObject, SetStateAction } from 'react'
import type {
  EmailAccount,
  EmailScheduledSendState,
  EmailScheduledSendStateResult,
  EmailSendInput,
} from '@shared/email/model'
import { normalizeEmailInbox } from '@shared/email/model'
import { t } from '../../lib/i18n'
import { toastWithUndo } from '../../store/ui'
import { fullTime } from '../../lib/time'
import { ApiError, composeService } from './compose-service'
import type { ComposeAttachment, ComposeFields, SchedulePreset } from './compose-fields'
import { UNDO_TICK_MS, recipientAddresses, scheduledTime } from './compose-fields'
import { emailMarkdownToHtml } from './email-markdown'
import {
  readComposePendingSend,
  removeComposePendingSend,
  writeComposePendingSend,
  type StoredComposePendingSend,
} from './compose-pending-send'

interface PendingSend {
  id: string
  input: EmailSendInput
  jobId: string | null
  settled: boolean
}

interface PendingNoticeState {
  jobId: string
  status: EmailScheduledSendState
  message: string
  busy: boolean
}

export interface ComposePendingNotice {
  jobId: string
  message: string
  statusLabel: string
  busy: boolean
  retryCancel: () => void
  checkStatus: () => void
}

interface ComposeSendOptions {
  account: EmailAccount
  fields: ComposeFields
  attachments: ComposeAttachment[]
  draftReady: boolean
  sending: boolean
  scheduling: boolean
  pendingKey: string
  setSending: Dispatch<SetStateAction<boolean>>
  setScheduling: Dispatch<SetStateAction<boolean>>
  setUndoSeconds: Dispatch<SetStateAction<number | null>>
  saveDraft: (silent?: boolean) => Promise<string | null>
  clearAutoSaveTimer: () => void
  setError: (message: string | null) => void
  onSent: () => void
  mounted: RefObject<boolean>
  sent: RefObject<boolean>
  toast: (title: string, tone?: 'default' | 'danger') => void
}

export interface ComposeSend {
  send: () => Promise<void>
  schedule: (preset: SchedulePreset | Date) => Promise<void>
  forgetPendingSend: () => void
  pendingNotice: ComposePendingNotice | null
}

function scheduledStatusLabel(status: EmailScheduledSendState): string {
  switch (status) {
    case 'cancelled':
      return t('email.compose.status_cancelled')
    case 'sending':
      return t('email.compose.status_sending')
    case 'sent':
      return t('email.compose.status_sent')
    case 'failed':
      return t('email.compose.status_failed')
    case 'unknown':
      return t('email.compose.status_unknown')
  }
}

export function useEmailComposeSend(options: ComposeSendOptions): ComposeSend {
  const {
    account,
    fields,
    attachments,
    draftReady,
    sending,
    scheduling,
    pendingKey,
    setSending,
    setScheduling,
    setUndoSeconds,
    saveDraft,
    clearAutoSaveTimer,
    setError,
    onSent,
    mounted,
    sent,
    toast,
  } = options
  const undoTimerRef = useRef<number | null>(null)
  const undoInterval = useRef<number | null>(null)
  const pendingSend = useRef<PendingSend | null>(null)
  const activeJob = useRef<StoredComposePendingSend | null>(null)
  const noticeRef = useRef<PendingNoticeState | null>(null)
  const [pendingNotice, setPendingNotice] = useState<PendingNoticeState | null>(null)

  const clearUndoTimers = () => {
    if (undoTimerRef.current !== null) {
      window.clearTimeout(undoTimerRef.current)
      undoTimerRef.current = null
    }
    if (undoInterval.current !== null) {
      window.clearInterval(undoInterval.current)
      undoInterval.current = null
    }
  }

  useEffect(() => clearUndoTimers, [])

  const updateNotice = (next: PendingNoticeState | null): void => {
    noticeRef.current = next
    if (mounted.current) setPendingNotice(next)
  }

  const persistActiveJob = (
    draftId: string,
    jobId: string,
    status: StoredComposePendingSend['status'],
  ): void => {
    const record: StoredComposePendingSend = { draftId, jobId, status, updatedAt: Date.now() }
    activeJob.current = record
    writeComposePendingSend(pendingKey, record)
  }

  const clearActiveJob = (): void => {
    activeJob.current = null
    pendingSend.current = null
    removeComposePendingSend(pendingKey)
    updateNotice(null)
  }

  const showUnresolved = (
    draftId: string,
    jobId: string,
    status: EmailScheduledSendState,
  ): void => {
    persistActiveJob(draftId, jobId, status)
    updateNotice({
      jobId,
      status,
      message: t('email.compose.pending_cancel_failed'),
      busy: false,
    })
  }

  const markSent = (): void => {
    sent.current = true
    clearAutoSaveTimer()
    toast(t('email.compose.sent'))
    onSent()
  }

  const attemptCancel = async (
    jobId: string,
  ): Promise<{ result?: EmailScheduledSendStateResult; error?: unknown }> => {
    try {
      const result = await composeService.cancelScheduledSend(account.id, jobId)
      return { result }
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        try {
          return { result: await composeService.scheduledSendState(account.id, jobId) }
        } catch (lookupError) {
          return { error: lookupError }
        }
      }
      return { error }
    }
  }

  const retryCancel = async (jobId: string): Promise<void> => {
    const current = noticeRef.current
    if (!current || current.jobId !== jobId || current.busy) return
    updateNotice({ ...current, busy: true })
    const draftId = activeJob.current?.draftId ?? ''
    const attempt = await attemptCancel(jobId)
    const result = attempt.result
    if (result?.status === 'cancelled') {
      clearActiveJob()
      toast(t('email.compose.send_cancelled'))
      return
    }
    if (result?.status === 'sent') {
      clearActiveJob()
      if (mounted.current) markSent()
      return
    }
    if (attempt.error) {
      const message = attempt.error instanceof Error
        ? attempt.error.message
        : t('email.compose.send_cancel_failed')
      const storedDraftId = activeJob.current?.draftId
      if (storedDraftId) persistActiveJob(storedDraftId, jobId, current.status)
      updateNotice({ ...current, message, busy: false })
      return
    }
    showUnresolved(draftId, jobId, result?.status ?? 'unknown')
  }

  const checkStatus = async (jobId: string): Promise<void> => {
    const current = noticeRef.current
    if (!current || current.jobId !== jobId || current.busy) return
    updateNotice({ ...current, busy: true })
    const draftId = activeJob.current?.draftId ?? ''
    try {
      const result = await composeService.scheduledSendState(account.id, jobId)
      if (result.status === 'cancelled') {
        clearActiveJob()
        toast(t('email.compose.send_cancelled'))
        return
      }
      if (result.status === 'sent') {
        clearActiveJob()
        if (mounted.current) markSent()
        return
      }
      showUnresolved(draftId, jobId, result.status)
    } catch (error) {
      if (noticeRef.current?.jobId !== jobId) return
      updateNotice({
        ...current,
        message: error instanceof Error ? error.message : current.message,
        busy: false,
      })
    }
  }

  const restorePendingSend = async (stored: StoredComposePendingSend): Promise<void> => {
    activeJob.current = stored
    const status = stored.status === 'queued' ? 'unknown' : stored.status
    updateNotice({
      jobId: stored.jobId,
      status,
      message: t('email.compose.pending_cancel_failed'),
      busy: false,
    })
    try {
      const result = await composeService.scheduledSendState(account.id, stored.jobId)
      if (activeJob.current?.jobId !== stored.jobId) return
      if (result.status === 'cancelled') {
        clearActiveJob()
        return
      }
      if (result.status === 'sent') {
        clearActiveJob()
        if (mounted.current) markSent()
        return
      }
      showUnresolved(stored.draftId, stored.jobId, result.status)
    } catch {
      // Keep the persisted job and the banner: cancellation is still unconfirmed and the job may send.
    }
  }

  useEffect(() => {
    const stored = readComposePendingSend(pendingKey)
    if (stored) void restorePendingSend(stored)
  }, [pendingKey])

  const forgetPendingSend = (): void => {
    clearUndoTimers()
    if (pendingSend.current && !pendingSend.current.jobId) pendingSend.current = null
    else if (pendingSend.current) pendingSend.current.settled = true
    if (mounted.current) setUndoSeconds(null)
  }

  const cancelPendingSend = (pending: PendingSend): void => {
    if (pending.settled) return
    pending.settled = true
    clearUndoTimers()
    if (mounted.current) {
      setUndoSeconds(null)
      setSending(false)
    }
    if (!pending.jobId) {
      if (pendingSend.current === pending) pendingSend.current = null
      return
    }
    const jobId = pending.jobId
    // Keep the job reference and the persisted record until the server confirms cancelled or sent.
    void (async () => {
      const attempt = await attemptCancel(jobId)
      const result = attempt.result
      if (result?.status === 'cancelled') {
        clearActiveJob()
        toast(t('email.compose.send_cancelled'))
        return
      }
      if (result?.status === 'sent') {
        clearActiveJob()
        if (mounted.current) markSent()
        return
      }
      showUnresolved(pending.id, jobId, result?.status ?? 'unknown')
      toast(t('email.compose.send_cancel_failed'), 'danger')
    })()
  }

  const deliverPendingSend = async (pending: PendingSend): Promise<void> => {
    if (pending.settled) return
    pending.settled = true
    clearUndoTimers()
    if (mounted.current) setUndoSeconds(null)
    // Once the editor is gone the server's queued job is the delivery. Starting a tab-local send here
    // would race that job, and the undo toast must remain free to cancel it until its window ends.
    if (!mounted.current) return
    try {
      // Cancel the queued job first: only a confirmed cancel means this tab should send it now, so
      // the two paths can never both deliver. A job the sweep already claimed answers with its state.
      if (pending.jobId) {
        const attempt = await attemptCancel(pending.jobId)
        const result = attempt.result
        if (result?.status === 'sent') {
          clearActiveJob()
          markSent()
          return
        }
        if (!result || result.status !== 'cancelled') {
          showUnresolved(pending.id, pending.jobId, result?.status ?? 'unknown')
          return
        }
        clearActiveJob()
      }
      await composeService.sendDraft(account.id, pending.id, pending.input)
      markSent()
    } catch (reason) {
      const message = (reason as Error).message
      setError(message)
      toast(message, 'danger')
    } finally {
      if (mounted.current) setSending(false)
    }
  }

  const send = async (): Promise<void> => {
    if (!draftReady || sending || scheduling) return
    if (!fields.to.trim()) {
      setError(t('email.compose.error_no_recipient'))
      return
    }
    if (!fields.body.trim()) {
      setError(t('email.compose.error_empty'))
      return
    }
    clearAutoSaveTimer()
    setSending(true)
    setError(null)
    // The queued job must start from the fields shown now, even when this draft already existed and the
    // autosave pause has not fired yet. Save first so scheduling does not read an older revision.
    const id = await saveDraft(true)
    if (!id) {
      setSending(false)
      return
    }
    const input: EmailSendInput = {
      to: recipientAddresses(fields.to),
      cc: recipientAddresses(fields.cc) || undefined,
      bcc: recipientAddresses(fields.bcc) || undefined,
      subject: fields.subject,
      body: fields.body,
      bodyHtml: emailMarkdownToHtml(fields.body),
      attachmentIds: attachments.map((entry) => entry.id),
      operationId: crypto.randomUUID(),
    }
    const pending: PendingSend = { id, input, jobId: null, settled: false }
    pendingSend.current = pending
    const undoWindowMs = normalizeEmailInbox(account.settings).undoSeconds * 1000
    if (undoWindowMs === 0) {
      // The account asked for no undo window: send now instead of queueing a job nobody can cancel.
      await deliverPendingSend(pending)
      return
    }
    // The undo window is a server-side queued send, not a timer that dies with the tab: closing the
    // page inside the window must still deliver, and undo is a cancel of that job.
    try {
      const job = await composeService.scheduleDraftSend(account.id, id, {
        sendAt: new Date(Date.now() + undoWindowMs).toISOString(),
        operationId: crypto.randomUUID(),
      })
      pending.jobId = job.id
      persistActiveJob(id, job.id, 'queued')
    } catch (reason) {
      const message = (reason as Error).message || t('email.compose.schedule_failed')
      pending.settled = true
      pendingSend.current = null
      if (mounted.current) {
        setSending(false)
        setError(message)
      }
      toast(message, 'danger')
      return
    }
    // Capture the job itself rather than looking it up through component state: this toast outlives the
    // editor when the reader follows a link or switches accounts during the undo window.
    toastWithUndo(t('email.compose.sending_toast'), () => cancelPendingSend(pending), { duration: undoWindowMs })
    if (!mounted.current) return
    setUndoSeconds(Math.ceil(undoWindowMs / UNDO_TICK_MS))
    undoInterval.current = window.setInterval(() => {
      setUndoSeconds((current) => (current === null ? null : Math.max(0, current - 1)))
    }, UNDO_TICK_MS)
    undoTimerRef.current = window.setTimeout(() => { void deliverPendingSend(pending) }, undoWindowMs)
  }

  const schedule = async (preset: SchedulePreset | Date): Promise<void> => {
    if (!draftReady || sending || scheduling) return
    if (!fields.to.trim()) {
      setError(t('email.compose.error_no_recipient'))
      return
    }
    if (!fields.body.trim()) {
      setError(t('email.compose.error_empty'))
      return
    }
    clearAutoSaveTimer()
    setScheduling(true)
    setError(null)
    try {
      const id = await saveDraft(true)
      if (!id) {
        setError(t('email.compose.schedule_save_failed'))
        return
      }
      const job = await composeService.scheduleDraftSend(account.id, id, {
        sendAt: (preset instanceof Date ? preset : scheduledTime(preset)).toISOString(),
        operationId: crypto.randomUUID(),
      })
      sent.current = true
      toast(t('email.compose.schedule_sent', { time: fullTime(Date.parse(job.sendAt)) }))
      onSent()
    } catch (reason) {
      const message = (reason as Error).message || t('email.compose.schedule_failed')
      setError(message)
      toast(message, 'danger')
    } finally {
      setScheduling(false)
    }
  }

  const notice = pendingNotice
    ? {
        jobId: pendingNotice.jobId,
        message: pendingNotice.message,
        statusLabel: scheduledStatusLabel(pendingNotice.status),
        busy: pendingNotice.busy,
        retryCancel: () => { void retryCancel(pendingNotice.jobId) },
        checkStatus: () => { void checkStatus(pendingNotice.jobId) },
      }
    : null

  return { send, schedule, forgetPendingSend, pendingNotice: notice }
}