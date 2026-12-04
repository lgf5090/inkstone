import { useEffect, useRef } from 'react'
import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { EmailAccount, EmailSendInput } from '@shared/email/model'
import { normalizeEmailInbox } from '@shared/email/model'
import { t } from '../../lib/i18n'
import { toastWithUndo } from '../../store/ui'
import { fullTime } from '../../lib/time'
import { ApiError, composeService } from './compose-service'
import type { ComposeAttachment, ComposeFields, SchedulePreset } from './compose-fields'
import { UNDO_TICK_MS, recipientAddresses, scheduledTime } from './compose-fields'
import { emailMarkdownToHtml } from './email-markdown'

interface PendingSend {
  id: string
  input: EmailSendInput
  jobId: string | null
  settled: boolean
}

interface ComposeSendOptions {
  account: EmailAccount
  fields: ComposeFields
  attachments: ComposeAttachment[]
  draftReady: boolean
  sending: boolean
  scheduling: boolean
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
}

export function useEmailComposeSend(options: ComposeSendOptions): ComposeSend {
  const {
    account,
    fields,
    attachments,
    draftReady,
    sending,
    scheduling,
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
  const undoTimer = useRef<number | null>(null)
  const undoInterval = useRef<number | null>(null)
  const pendingSend = useRef<PendingSend | null>(null)

  const clearUndoTimers = () => {
    if (undoTimer.current !== null) {
      window.clearTimeout(undoTimer.current)
      undoTimer.current = null
    }
    if (undoInterval.current !== null) {
      window.clearInterval(undoInterval.current)
      undoInterval.current = null
    }
  }

  useEffect(() => clearUndoTimers, [])

  const forgetPendingSend = (): void => {
    clearUndoTimers()
    pendingSend.current = null
    setUndoSeconds(null)
  }

  const cancelPendingSend = (pending: PendingSend) => {
    if (pending.settled) return
    pending.settled = true
    if (pendingSend.current === pending) pendingSend.current = null
    clearUndoTimers()
    if (mounted.current) {
      setUndoSeconds(null)
      setSending(false)
    }
    if (pending.jobId) {
      // The send itself was handed to the server as a queued job; undo is its cancel, not a timer in
      // this tab. A job the sweep already claimed answers 404, which means the mail is on its way and
      // there is nothing left to take back. Any other failure is said out loud: the reader pressed
      // undo believing it would work, and a silent no-op would let the mail go out unannounced.
      const jobId = pending.jobId
      void composeService.cancelScheduledSend(account.id, jobId)
        .then(() => toast(t('email.compose.send_cancelled')))
        .catch(() => toast(t('email.compose.send_cancel_failed'), 'danger'))
    }
  }

  const deliverPendingSend = async (pending: PendingSend) => {
    if (pending.settled) return
    pending.settled = true
    if (pendingSend.current === pending) pendingSend.current = null
    clearUndoTimers()
    if (mounted.current) setUndoSeconds(null)
    // Once the editor is gone the server's queued job is the delivery. Starting a tab-local send here
    // would race that job, and the undo toast must remain free to cancel it until its window ends.
    if (!mounted.current) return
    try {
      // Cancel the queued job first: if the sweep already claimed it, this answers 404 and the server
      // sends the one copy that exists. Only a successful cancel means this tab must send it now, so
      // the two paths can never both deliver.
      if (pending.jobId) {
        try {
          await composeService.cancelScheduledSend(account.id, pending.jobId)
        } catch (error) {
          if (error instanceof ApiError && error.status === 404) {
            sent.current = true
            clearAutoSaveTimer()
            toast(t('email.compose.sent'))
            onSent()
            return
          }
          throw error
        }
      }
      await composeService.sendDraft(account.id, pending.id, pending.input)
      sent.current = true
      clearAutoSaveTimer()
      toast(t('email.compose.sent'))
      onSent()
    } catch (reason) {
      const message = (reason as Error).message
      setError(message)
      toast(message, 'danger')
    } finally {
      setSending(false)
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
    undoTimer.current = window.setTimeout(() => { void deliverPendingSend(pending) }, undoWindowMs)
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

  return { send, schedule, forgetPendingSend }
}
