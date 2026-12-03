import { useEffect, useMemo, useRef, useState } from 'react'
import type { EditorView } from '@codemirror/view'
import { ChevronDown, FileText, Image as ImageIcon, Paperclip, PenLine, X } from 'lucide-react'
import type { EmailAccount, EmailMessage, EmailSendInput, EmailSignature } from '@shared/email/model'
import { EMAIL_ATTACHMENT_MAX_BYTES, EMAIL_ATTACHMENT_TOTAL_MAX_BYTES, normalizeEmailInbox, normalizeEmailSignatures } from '@shared/email/model'
import type { EmailTemplate } from '@shared/email/templates'
import { buildEmailQuoteMarkdown, formatEmailQuotedDate, splitEmailList, stripEmailHtmlToText } from '@shared/email/format'
import { Button, IconButton } from '../../components/primitives'
import { Field, Input, Segmented } from '../../components/form'
import { DatePicker } from '../../components/date-picker'
import { confirm, Menu, Modal, type MenuItem } from '../../components/overlay'
import { toastWithUndo, useUi } from '../../store/ui'
import { t } from '../../lib/i18n'
import { cn } from '../../lib/cn'
import { formatBytes, fullTime } from '../../lib/time'
import { api, ApiError } from '../../lib/api'
import { attachmentHubApi } from '../attachment-hub/api'
import { FilePreviewModal } from '../file-preview'
import { FormatToolbar, ToolButton } from '../../editor/FormatToolbar'
import { insertLink } from '../../editor/commands'
import { prompt } from '../../components/overlay'
import { emailMarkdownToHtml } from './email-markdown'
import { EmailComposer } from './EmailComposer'
import { RecipientField } from './RecipientField'
import { rewriteEmailCidSources } from './format'
import type { EmailComposeMode } from './email-address'
import { readEmailOfflineDraft, removeEmailOfflineDraft, saveEmailOfflineDraft } from './offline-outbox'

interface ComposeAttachment {
  id: string
  filename: string
  mime: string
  size: number
  contentId?: string | null
  disposition?: string | null
}

/** The other device's copy of this draft, as a save refused it. */
interface DraftConflict {
  subject: string
  recipient: string
  cc: string | null
  bcc: string | null
  body: string
  bodySource: string | null
  updatedAt: number
}

interface PendingSend {
  id: string
  input: EmailSendInput
  jobId: string | null
  settled: boolean
}

type SaveState = 'idle' | 'saving' | 'saved' | 'offline' | 'error'
type SchedulePreset = 'hour' | 'tomorrow' | 'week'

const AUTO_SAVE_DELAY_MS = 1600
const UNDO_TICK_MS = 1000
const HOUR_MS = 60 * 60 * 1000
const SCHEDULE_HOUR = 8
const INLINE_IMAGE_ACCEPT = 'image/png,image/jpeg,image/gif,image/webp'
const INLINE_IMAGE_TYPES = new Set(INLINE_IMAGE_ACCEPT.split(','))

function isOfflineFailure(reason: unknown): boolean {
  return reason instanceof ApiError && reason.isOffline || reason instanceof TypeError
}

/** A drag carrying files, as opposed to a dragged message row or a text selection. */
function hasDroppedFiles(event: { dataTransfer: DataTransfer | null }): boolean {
  return event.dataTransfer?.types.includes('Files') === true
}

function inlineImageAlt(filename: string): string {
  return filename.replace(/[\r\n\\[\]]/g, ' ').trim() || t('email.compose.insert_image')
}

function scheduledTime(preset: SchedulePreset, now = new Date()): Date {
  if (preset === 'hour') return new Date(now.getTime() + HOUR_MS)
  const next = new Date(now)
  next.setDate(next.getDate() + (preset === 'tomorrow' ? 1 : 7))
  next.setHours(SCHEDULE_HOUR, 0, 0, 0)
  return next
}

function localDateTimeValue(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

interface ComposedSignature {
  id: string | null
  block: string
}

const NO_SIGNATURE: ComposedSignature = { id: null, block: '' }

function signatureBlock(signature: EmailSignature | null): string {
  if (!signature || signature.enabled === false || !signature.text.trim()) return ''
  return `\n\n--\n${signature.text.trim()}`
}

function signatureName(signature: EmailSignature): string {
  return signature.name.trim() || t('email.signatures.untitled')
}

function initialSignature(account: EmailAccount): ComposedSignature {
  const { signatures, defaultId } = normalizeEmailSignatures(account.settings)
  const selected = signatures.find((signature) => signature.id === defaultId && signature.enabled !== false && signature.text.trim())
    ?? signatures.find((signature) => signature.enabled !== false && signature.text.trim())
    ?? null
  return selected ? { id: selected.id, block: signatureBlock(selected) } : NO_SIGNATURE
}

function insertSignatureBlock(body: string, block: string): string {
  const match = /\n\n(?:> On [^\n]*wrote:|---------- Forwarded message ----------)/.exec(body)
  if (!match) {
    if (!body.trim()) return block.trimStart()
    return `${body}${body.endsWith('\n') ? '\n' : '\n\n'}${block.trim()}`
  }
  const before = body.slice(0, match.index)
  const quote = body.slice(match.index + 2)
  return before ? `${before}${block}\n\n${quote}` : `${block.trimStart()}\n\n${quote}`
}

function recipientAddresses(value: string): string {
  return splitEmailList(value)
    .map((entry) => {
      const match = /^(.*?)<([^<>]+)>$/.exec(entry)
      return (match?.[2] ?? entry).trim()
    })
    .filter(Boolean)
    .join(', ')
}

function replyAllRecipients(original: EmailMessage, self: string): { to: string; cc: string } {
  const selfAddress = self.toLowerCase()
  const to: string[] = []
  const seen = new Set<string>()
  const push = (address: string) => {
    const normalized = address.trim().toLowerCase()
    if (!normalized || normalized === selfAddress || seen.has(normalized)) return
    seen.add(normalized)
    to.push(address.trim())
  }
  push(original.sender)
  for (const address of splitEmailList(original.recipient)) push(address)
  const cc: string[] = []
  for (const address of splitEmailList(original.cc)) {
    const normalized = address.trim().toLowerCase()
    if (!normalized || normalized === selfAddress || seen.has(normalized)) continue
    seen.add(normalized)
    cc.push(address.trim())
  }
  return { to: to.join(', '), cc: cc.join(', ') }
}

function initialFields(account: EmailAccount, mode: EmailComposeMode, original: EmailMessage | null): {
  to: string
  cc: string
  bcc: string
  subject: string
  body: string
  showCc: boolean
  signature: ComposedSignature
} {
  const selected = initialSignature(account)
  const signature = selected.block
  if (!original || mode === 'new') {
    return { to: '', cc: '', bcc: '', subject: '', body: signature.trimStart(), showCc: false, signature: selected }
  }
  const quote = buildEmailQuoteMarkdown(original.date, original.sender, original.body)
  if (mode === 'forward') {
    const forwarded = `\n\n---------- Forwarded message ----------\nFrom: ${original.sender}\nDate: ${formatEmailQuotedDate(original.date)}\nSubject: ${original.subject}\n\n${stripEmailHtmlToText(original.body)}`
    return { to: '', cc: '', bcc: '', subject: original.subject.startsWith('Fwd:') ? original.subject : `Fwd: ${original.subject}`, body: `${signature}${forwarded}`.trimStart(), showCc: false, signature: selected }
  }
  const subject = original.subject.startsWith('Re:') ? original.subject : `Re: ${original.subject}`
  const body = `${signature}${quote}`.trimStart()
  if (mode === 'reply-all') {
    const recipients = replyAllRecipients(original, account.address)
    return { to: recipients.to, cc: recipients.cc, bcc: '', subject, body, showCc: Boolean(recipients.cc), signature: selected }
  }
  return { to: original.sender, cc: '', bcc: '', subject, body, showCc: false, signature: selected }
}

export function ComposePanel({
  account,
  mode,
  draftId,
  original,
  onClose,
  onSent,
}: {
  account: EmailAccount
  mode: EmailComposeMode
  draftId: string | null
  original: EmailMessage | null
  onClose: () => void
  onSent: () => void
}) {
  const composeKey = draftId
    ? `draft:${account.id}:${draftId}`
    : `new:${account.id}:${mode}:${original?.id ?? 'none'}`
  const offlineDraft = useMemo(() => readEmailOfflineDraft(composeKey), [composeKey])
  const baseInitial = useMemo(() => initialFields(account, mode, original), [account, mode, original])
  const initial = useMemo(() => {
    if (!offlineDraft) return baseInitial
    return {
      ...baseInitial,
      ...offlineDraft.fields,
      showCc: baseInitial.showCc || Boolean(offlineDraft.fields.cc || offlineDraft.fields.bcc),
    }
  }, [baseInitial, offlineDraft])
  const [to, setTo] = useState(initial.to)
  const [cc, setCc] = useState(initial.cc)
  const [bcc, setBcc] = useState(initial.bcc)
  const [subject, setSubject] = useState(initial.subject)
  const [body, setBody] = useState(initial.body)
  const [baseline, setBaseline] = useState(() => ({
    to: baseInitial.to,
    cc: baseInitial.cc,
    bcc: baseInitial.bcc,
    subject: baseInitial.subject,
    body: baseInitial.body,
  }))
  const [showCc, setShowCc] = useState(initial.showCc)
  const [viewMode, setViewMode] = useState<'edit' | 'preview'>('edit')
  const [saving, setSaving] = useState(false)
  const [saveState, setSaveState] = useState<SaveState>('idle')
  const [saveError, setSaveError] = useState<string | null>(null)
  const [draftLoadState, setDraftLoadState] = useState<'loading' | 'ready' | 'error'>(draftId ? 'loading' : 'ready')
  const draftReady = draftLoadState === 'ready'
  const [sending, setSending] = useState(false)
  const [scheduling, setScheduling] = useState(false)
  const [undoSeconds, setUndoSeconds] = useState<number | null>(null)
  const sendLocked = sending || scheduling || undoSeconds !== null
  const [scheduleOpen, setScheduleOpen] = useState(false)
  const [customScheduleOpen, setCustomScheduleOpen] = useState(false)
  const [customScheduleDate, setCustomScheduleDate] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [draft, setDraft] = useState(draftId)
  const offlineKeyRef = useRef(composeKey)
  const [threading, setThreading] = useState<{ inReplyTo: string | null, threadId: string | null }>(() => (
    offlineDraft?.threading ?? (draftId || !original || mode === 'forward'
      ? { inReplyTo: null, threadId: null }
      : { inReplyTo: original.id, threadId: original.threadId })
  ))
  const [attachments, setAttachments] = useState<ComposeAttachment[]>([])
  const [preview, setPreview] = useState<ComposeAttachment | null>(null)
  const [dropActive, setDropActive] = useState(false)
  const [signature, setSignature] = useState<ComposedSignature>(initial.signature)
  const [signatureOpen, setSignatureOpen] = useState(false)
  const signatureOptions = useMemo(() => {
    const { signatures } = normalizeEmailSignatures(account.settings)
    return signatures.filter((entry) => entry.enabled !== false && entry.text.trim())
  }, [account.settings])
  const [templatesOpen, setTemplatesOpen] = useState(false)
  const [templates, setTemplates] = useState<EmailTemplate[] | null>(null)
  const [templatesLoading, setTemplatesLoading] = useState(false)
  const [templatesError, setTemplatesError] = useState<string | null>(null)
  const viewRef = useRef<EditorView | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const imageInput = useRef<HTMLInputElement>(null)
  const scheduleAnchor = useRef<HTMLButtonElement>(null)
  const templateAnchor = useRef<HTMLButtonElement>(null)
  const signatureAnchor = useRef<HTMLButtonElement>(null)
  const saveInFlight = useRef(false)
  const saveFailed = useRef(false)
  const autoSaveTimer = useRef<number | null>(null)
  const undoTimer = useRef<number | null>(null)
  const undoInterval = useRef<number | null>(null)
  const pendingSend = useRef<PendingSend | null>(null)
  const mounted = useRef(true)
  const initialFieldsRef = useRef({ to: initial.to, cc: initial.cc, bcc: initial.bcc, subject: initial.subject, body: initial.body })
  const latestFields = useRef({ to, cc, bcc, subject, body })
  latestFields.current = { to, cc, bcc, subject, body }
  /** The draft write this save is typed on; a mismatch means another device saved after it. */
  const draftUpdatedAt = useRef<number | null>(null)
  /** True while the conflict dialog is up: auto-save stays still until the reader chooses. */
  const conflictOpen = useRef(false)
  const [draftConflict, setDraftConflict] = useState<DraftConflict | null>(null)
  const autoSave = useRef<(silent: boolean) => Promise<string | null>>(async () => null)
  const sent = useRef(false)
  const discarded = useRef(false)
  const baselineRef = useRef({ to: initial.to, cc: initial.cc, bcc: initial.bcc, subject: initial.subject, body: initial.body })
  const threadingRef = useRef(threading)
  const undoSecondsRef = useRef<number | null>(null)
  const draftRef = useRef(draftId)
  const dirty = to !== baseline.to || cc !== baseline.cc || bcc !== baseline.bcc || subject !== baseline.subject || body !== baseline.body
  baselineRef.current = baseline
  threadingRef.current = threading
  undoSecondsRef.current = undoSeconds
  draftRef.current = draft
  const hasComposeContent = to.trim() !== '' || cc.trim() !== '' || bcc.trim() !== '' || subject.trim() !== '' || body.trim() !== ''
  const canAutoSave = draftReady && dirty && hasComposeContent
  const attachmentKey = attachments.map((entry) => entry.id).join(',')
  const previewHtml = useMemo(() => {
    if (viewMode !== 'preview') return ''
    const sources = attachments.map((entry) => ({
      contentId: entry.contentId ?? null,
      url: api.email.attachmentUrl(entry.id),
    }))
    return rewriteEmailCidSources(emailMarkdownToHtml(body), sources)
  }, [attachments, body, viewMode])

  useEffect(() => {
    if (!draftId) return
    let cancelled = false
    setDraftLoadState('loading')
    setError(null)
    void api.email.getEmail(account.id, draftId).then((message) => {
      if (cancelled) return
      const loaded = {
        to: message.recipient ?? '',
        cc: message.cc ?? '',
        bcc: message.bcc ?? '',
        subject: message.subject,
        body: message.bodySource ?? message.body,
      }
      const initialFields = initialFieldsRef.current
      const setters = { to: setTo, cc: setCc, bcc: setBcc, subject: setSubject, body: setBody }
      for (const key of Object.keys(loaded) as (keyof typeof loaded)[]) {
        // The reader can type while the draft is in flight. Only untouched fields may be replaced by
        // the late response; the server copy still becomes the baseline for the next save.
        if (latestFields.current[key] === initialFields[key]) setters[key](loaded[key])
      }
      setBaseline(loaded)
      setDraftLoadState('ready')
      draftUpdatedAt.current = typeof message.updatedAt === 'number' ? message.updatedAt : null
      setShowCc((current) => current || Boolean(message.cc || message.bcc))
      setThreading({ inReplyTo: message.inReplyTo, threadId: message.threadId })
      setAttachments(message.attachments.map((entry) => ({
        id: entry.id,
        filename: entry.filename,
        mime: entry.mime,
        size: entry.size,
        contentId: entry.contentId,
        disposition: entry.disposition,
      })))
    }).catch((reason) => {
      if (cancelled) return
      setDraftLoadState('error')
      setError((reason as Error).message)
    })
    return () => { cancelled = true }
  }, [account.id, draftId])

  const toast = (title: string, tone: 'default' | 'danger' = 'default') => useUi.getState().toast({ title, tone })
  const bodyHtml = () => emailMarkdownToHtml(body)

  const clearAutoSaveTimer = () => {
    if (autoSaveTimer.current === null) return
    window.clearTimeout(autoSaveTimer.current)
    autoSaveTimer.current = null
  }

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

  /**
   * The copy that survives this component: whichever way the editor goes away, the text the reader
   * typed is written to this device before the DOM node is gone. A server save runs too, but it can
   * lose the race against navigation, so the local copy is the guarantee.
   */
  const persistLocalDraft = (): boolean => {
    if (discarded.current) return true
    const fields = latestFields.current
    const base = baselineRef.current
    const changed = fields.to !== base.to || fields.cc !== base.cc || fields.bcc !== base.bcc
      || fields.subject !== base.subject || fields.body !== base.body
    const hasContent = [fields.to, fields.cc, fields.bcc, fields.subject, fields.body].some((value) => value.trim())
    if (!hasContent) return true
    if (!changed && !draftRef.current) return true
    try {
      saveEmailOfflineDraft(offlineKeyRef.current, fields, threadingRef.current)
      return true
    } catch (error) {
      console.error('[inkstone] Email draft could not be kept on this device', error)
      return false
    }
  }

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      clearAutoSaveTimer()
      clearUndoTimers()
      // The undo toast owns its queued job after this editor goes away; clearing it here would make
      // the action silently do nothing while the server still sends the message.
      if (sent.current || discarded.current) return
      persistLocalDraft()
    }
  }, [])

  const saveDraft = async (silent = false): Promise<string | null> => {
    if (!draftReady || saveInFlight.current || conflictOpen.current) return null
    saveInFlight.current = true
    const snapshot = { to, cc, bcc, subject, body }
    setSaving(true)
    setSaveState('saving')
    setSaveError(null)
    if (!silent) setError(null)
    try {
      const saved = await api.email.saveDraft(account.id, {
        to: recipientAddresses(snapshot.to),
        cc: recipientAddresses(snapshot.cc) || undefined,
        bcc: recipientAddresses(snapshot.bcc) || undefined,
        subject: snapshot.subject,
        body: snapshot.body,
        bodyHtml: emailMarkdownToHtml(snapshot.body),
        inReplyTo: threading.inReplyTo ?? undefined,
        threadId: threading.threadId ?? undefined,
        draftId: draft ?? undefined,
        ...(draft && draftUpdatedAt.current !== null ? { expectedUpdatedAt: draftUpdatedAt.current } : {}),
      })
      setDraft(saved.draftId)
      saveFailed.current = false
      removeEmailOfflineDraft(offlineKeyRef.current)
      offlineKeyRef.current = `draft:${account.id}:${saved.draftId}`
      removeEmailOfflineDraft(offlineKeyRef.current)
      if (typeof saved.updatedAt === 'number') draftUpdatedAt.current = saved.updatedAt
      setBaseline(snapshot)
      setSaveState('saved')
      if (!silent) toast(t('email.compose.draft_saved'))
      return saved.draftId
    } catch (reason) {
      if (isOfflineFailure(reason)) {
        try {
          saveEmailOfflineDraft(offlineKeyRef.current, snapshot, threading)
          saveFailed.current = false
          setSaveState('offline')
          setSaveError(null)
          if (!silent) toast(t('email.compose.offline_saved'))
        } catch (offlineError) {
          const key = offlineError instanceof Error && offlineError.message === 'email_offline_draft_too_large'
            ? 'email.compose.offline_too_large'
            : 'email.compose.offline_save_failed'
          const message = t(key)
          saveFailed.current = true
          setSaveState('error')
          setSaveError(message)
          setError(message)
          toast(message, 'danger')
        }
        return null
      }
      if (reason instanceof ApiError && reason.isConflict) {
        const server = (reason.details as { server?: DraftConflict } | undefined)?.server
        if (server) {
          conflictOpen.current = true
          saveFailed.current = true
          setDraftConflict(server)
          setSaveState('error')
          setSaveError(t('email.compose.draft_conflict_title'))
          return null
        }
      }
      const message = (reason as Error).message
      saveFailed.current = true
      setSaveState('error')
      setSaveError(message)
      if (!silent) {
        setError(message)
        toast(message, 'danger')
      }
      return null
    } finally {
      saveInFlight.current = false
      setSaving(false)
    }
  }

  /** Keep the text in front of the reader, accepting the other device's newer timestamp as the base. */
  const keepMyDraft = async (): Promise<void> => {
    const server = draftConflict
    if (!server) return
    draftUpdatedAt.current = server.updatedAt
    conflictOpen.current = false
    setDraftConflict(null)
    await saveDraft()
  }

  /** Take the other device's copy into this form and drop what was typed here. */
  const useServerDraft = (): void => {
    const server = draftConflict
    if (!server) return
    const loaded = {
      to: server.recipient ?? '',
      cc: server.cc ?? '',
      bcc: server.bcc ?? '',
      subject: server.subject,
      body: server.bodySource ?? stripEmailHtmlToText(server.body),
    }
    conflictOpen.current = false
    draftUpdatedAt.current = server.updatedAt
    setDraftConflict(null)
    setTo(loaded.to)
    setCc(loaded.cc)
    setBcc(loaded.bcc)
    setShowCc(Boolean(server.cc || server.bcc))
    setSubject(loaded.subject)
    setBody(loaded.body)
    setBaseline(loaded)
    setSaveState('saved')
    setSaveError(null)
  }

  useEffect(() => {
    autoSave.current = saveDraft
  })

  useEffect(() => {
    const replay = () => {
      if (!navigator.onLine) return
      const fields = latestFields.current
      if (![fields.to, fields.cc, fields.bcc, fields.subject, fields.body].some((value) => value.trim())) return
      void autoSave.current(true)
    }
    window.addEventListener('online', replay)
    return () => window.removeEventListener('online', replay)
  }, [])

  useEffect(() => {
    clearAutoSaveTimer()
    if (!draftReady || sending || scheduling || sent.current || !canAutoSave) return
    const schedule = () => {
      autoSaveTimer.current = window.setTimeout(() => {
        autoSaveTimer.current = null
        if (saveInFlight.current) {
          schedule()
          return
        }
        void autoSave.current(true)
      }, AUTO_SAVE_DELAY_MS)
    }
    schedule()
    return clearAutoSaveTimer
  }, [to, cc, bcc, subject, body, attachmentKey, canAutoSave, draftReady, sending, scheduling])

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
      void api.email.cancelScheduledSend(account.id, jobId)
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
          await api.email.cancelScheduledSend(account.id, pending.jobId)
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
      await api.email.sendDraft(account.id, pending.id, pending.input)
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

  const send = async () => {
    if (!draftReady || sending || scheduling) return
    if (!to.trim()) {
      setError(t('email.compose.error_no_recipient'))
      return
    }
    if (!body.trim()) {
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
      to: recipientAddresses(to),
      cc: recipientAddresses(cc) || undefined,
      bcc: recipientAddresses(bcc) || undefined,
      subject,
      body,
      bodyHtml: bodyHtml(),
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
      const job = await api.email.scheduleDraftSend(account.id, id, {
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

  const schedule = async (preset: SchedulePreset | Date) => {
    setScheduleOpen(false)
    setCustomScheduleOpen(false)
    if (!draftReady || sending || scheduling) return
    if (!to.trim()) {
      setError(t('email.compose.error_no_recipient'))
      return
    }
    if (!body.trim()) {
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
      const job = await api.email.scheduleDraftSend(account.id, id, {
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

  const scheduleItems = [
    { id: 'hour', label: t('email.compose.schedule_in_hour'), onSelect: () => { void schedule('hour') } },
    { id: 'tomorrow', label: t('email.compose.schedule_tomorrow'), onSelect: () => { void schedule('tomorrow') } },
    { id: 'week', label: t('email.compose.schedule_next_week'), onSelect: () => { void schedule('week') } },
    {
      id: 'custom',
      label: t('preview.kanban_select_date'),
      onSelect: () => {
        setCustomScheduleDate(localDateTimeValue(scheduledTime('hour')))
        setCustomScheduleOpen(true)
      },
    },
  ]

  const customScheduleAt = customScheduleDate ? new Date(customScheduleDate) : null
  const customScheduleValid = customScheduleAt !== null
    && Number.isFinite(customScheduleAt.getTime())
    && customScheduleAt.getTime() > Date.now()

  const discard = async () => {
    if (dirty || draft) {
      const confirmed = await confirm({
        title: t('email.compose.unsaved_title'),
        description: t('email.compose.unsaved_hint'),
        confirmLabel: t('email.compose.unsaved_discard'),
        cancelLabel: t('common.cancel'),
        tone: 'danger',
      })
      if (!confirmed) return
    }
    clearUndoTimers()
    pendingSend.current = null
    setUndoSeconds(null)
    discarded.current = true
    if (draft) {
      try {
        await api.email.deleteEmail(account.id, draft, true)
      } catch (reason) {
        discarded.current = false
        toast((reason as Error).message, 'danger')
        return
      }
    }
    removeEmailOfflineDraft(offlineKeyRef.current)
    onClose()
  }

  /**
   * Leaving through the close button keeps the draft: the reader typed it, so the default action must
   * not destroy it. Discarding is the explicit, confirmed action on the footer.
   */
  const close = async () => {
    if (sending || scheduling) return
    if (!dirty && !draft) {
      removeEmailOfflineDraft(offlineKeyRef.current)
      onClose()
      return
    }
    if (dirty) {
      const id = await saveDraft(true)
      if (!id && saveFailed.current) {
        setError(t('email.compose.save_failed'))
        return
      }
    }
    onClose()
  }

  const addFiles = async (files: FileList | readonly File[] | null) => {
    if (!files?.length) return
    setError(null)
    let activeDraft = draft
    let total = attachments.reduce((sum, entry) => sum + entry.size, 0)
    for (const file of Array.from(files)) {
      if (file.size > EMAIL_ATTACHMENT_MAX_BYTES) {
        toast(t('email.compose.attachment_too_large'), 'danger')
        continue
      }
      if (total + file.size > EMAIL_ATTACHMENT_TOTAL_MAX_BYTES) {
        toast(t('email.compose.attachments_total_too_large'), 'danger')
        break
      }
      try {
        if (!activeDraft) {
          activeDraft = await saveDraft()
          if (!activeDraft) return
        }
        const uploaded = await attachmentHubApi.upload('email', file)
        const linked = await api.email.linkAttachment(account.id, activeDraft, uploaded.id)
        total += uploaded.size
        setAttachments((current) => [...current, {
          id: uploaded.id,
          filename: uploaded.filename,
          mime: uploaded.mime,
          size: uploaded.size,
          contentId: linked.contentId,
          disposition: linked.disposition,
        }])
      } catch (reason) {
        toast((reason as Error).message, 'danger')
      }
    }
  }

  const insertImage = async (file: File) => {
    if (!INLINE_IMAGE_TYPES.has(file.type)) {
      toast(t('email.compose.image_type_invalid'), 'danger')
      return
    }
    if (file.size > EMAIL_ATTACHMENT_MAX_BYTES) {
      toast(t('email.compose.attachment_too_large'), 'danger')
      return
    }
    const total = attachments.reduce((sum, entry) => sum + entry.size, 0)
    if (total + file.size > EMAIL_ATTACHMENT_TOTAL_MAX_BYTES) {
      toast(t('email.compose.attachments_total_too_large'), 'danger')
      return
    }
    setError(null)
    let activeDraft = draft
    try {
      if (!activeDraft) {
        activeDraft = await saveDraft()
        if (!activeDraft) return
      }
      const uploaded = await attachmentHubApi.upload('email', file)
      const linked = await api.email.linkAttachment(account.id, activeDraft, uploaded.id, { inline: true })
      if (!linked.contentId) {
        toast(t('email.compose.image_failed'), 'danger')
        return
      }
      const markdown = `![${inlineImageAlt(uploaded.filename)}](cid:${linked.contentId})`
      const view = viewRef.current
      if (view) {
        const range = view.state.selection.main
        const before = view.state.sliceDoc(0, range.from)
        const after = view.state.sliceDoc(range.to)
        const prefix = before && !before.endsWith('\n') ? '\n\n' : ''
        const suffix = after && !after.startsWith('\n') ? '\n\n' : ''
        const insert = `${prefix}${markdown}${suffix}`
        view.dispatch({
          changes: { from: range.from, to: range.to, insert },
          selection: { anchor: range.from + insert.length },
        })
        view.focus()
      } else {
        setBody((current) => `${current}${current.endsWith('\n') ? '' : '\n\n'}${markdown}`)
      }
      setAttachments((current) => [...current, {
        id: uploaded.id,
        filename: uploaded.filename,
        mime: uploaded.mime,
        size: uploaded.size,
        contentId: linked.contentId,
        disposition: linked.disposition,
      }])
    } catch (reason) {
      toast((reason as Error).message, 'danger')
    }
  }

  const removeAttachment = async (attachment: ComposeAttachment) => {
    if (!draft) return
    try {
      await api.email.unlinkAttachment(account.id, draft, attachment.id)
      setAttachments((current) => current.filter((entry) => entry.id !== attachment.id))
    } catch (reason) {
      toast((reason as Error).message, 'danger')
    }
  }

  const run = (command: (target: EditorView) => boolean) => {
    const view = viewRef.current
    if (!view) return
    command(view)
    view.focus()
  }

  const insertEmailLink = () => {
    void prompt({
      title: t('email.compose.link_title'),
      description: t('email.compose.link_hint'),
      placeholder: 'https://',
    }).then((url) => {
      if (!url) return
      if (!/^(https?:|mailto:)/i.test(url.trim())) {
        toast(t('email.compose.link_invalid'), 'danger')
        return
      }
      run(insertLink(url.trim()))
    })
  }

  const align = (align: 'left' | 'center' | 'right' | 'justify') => {
    const view = viewRef.current
    if (!view) return
    const range = view.state.selection.main
    const start = view.state.doc.lineAt(range.from).from
    const end = view.state.doc.lineAt(range.to).to
    const text = view.state.doc.sliceString(start, end)
    view.dispatch({
      changes: { from: start, to: end, insert: `<div align="${align}">\n${text}\n</div>` },
      selection: { anchor: start + `<div align="${align}">\n`.length },
    })
    view.focus()
  }

  const openTemplatesMenu = (): void => {
    if (templatesOpen) {
      setTemplatesOpen(false)
      return
    }
    setTemplatesOpen(true)
    if (templates || templatesLoading) return
    setTemplatesLoading(true)
    void api.email.listTemplates(account.id).then((rows) => {
      setTemplates(rows)
      setTemplatesError(null)
    }).catch((reason) => {
      const message = (reason as Error).message
      setTemplatesError(message)
      toast(message, 'danger')
    }).finally(() => {
      setTemplatesLoading(false)
    })
  }

  const insertTemplate = (template: EmailTemplate): void => {
    setTemplatesOpen(false)
    if (subject.trim() === '') setSubject(template.subject)
    const view = viewRef.current
    if (!body.trim()) {
      setBody(template.body)
    } else if (view) {
      const range = view.state.selection.main
      const before = view.state.sliceDoc(0, range.from)
      const after = view.state.sliceDoc(range.to)
      const prefix = before && !before.endsWith('\n') ? '\n\n' : ''
      const suffix = after && !after.startsWith('\n') ? '\n\n' : ''
      const insert = `${prefix}${template.body}${suffix}`
      view.dispatch({
        changes: { from: range.from, to: range.to, insert },
        selection: { anchor: range.from + insert.length },
      })
      view.focus()
    } else {
      setBody((current) => `${current}${current.endsWith('\n') ? '' : '\n\n'}${template.body}`)
    }
    toast(t('email.templates.inserted', { name: template.name }))
  }

  const templateItems: MenuItem[] = templatesLoading
    ? [{ id: 'templates-loading', label: t('email.templates.loading'), disabled: true }]
    : templatesError
      ? [{ id: 'templates-error', label: t('email.templates.menu_error'), disabled: true }]
      : !templates || templates.length === 0
        ? [{ id: 'templates-empty', label: t('email.templates.empty'), disabled: true }]
        : templates.map((template) => ({
            id: template.id,
            label: template.name,
            icon: <FileText size={13} />,
            onSelect: () => insertTemplate(template),
          }))

  const applySignature = (next: EmailSignature): void => {
    setSignatureOpen(false)
    const nextBlock = signatureBlock(next)
    if (!nextBlock) return
    const currentBlock = [signature.block, ...signatureOptions.map(signatureBlock)]
      .map((block) => block.trim())
      .find((block) => block && body.includes(block)) ?? ''
    const index = currentBlock ? body.indexOf(currentBlock) : -1
    setBody(index >= 0
      ? `${body.slice(0, index)}${nextBlock.trim()}${body.slice(index + currentBlock.length)}`
      : insertSignatureBlock(body, nextBlock))
    setSignature({ id: next.id, block: nextBlock })
  }

  const signatureItems: MenuItem[] = signatureOptions.map((option) => ({
    id: option.id,
    label: signatureName(option),
    checked: signature.id === option.id,
    onSelect: () => applySignature(option),
  }))

  const titleKey = draft
    ? 'email.compose.title_edit_draft'
    : mode === 'reply'
      ? 'email.compose.title_reply'
      : mode === 'reply-all'
        ? 'email.compose.title_reply_all'
        : mode === 'forward'
          ? 'email.compose.title_forward'
          : 'email.compose.title_new'

  const saveStatus = saveState === 'saved' && !dirty
    ? t('email.compose.saved')
    : saveState === 'saving'
      ? t('email.compose.saving')
      : saveState === 'offline'
        ? t('email.compose.offline_saved')
        : saveState === 'error'
        ? t('email.compose.save_failed')
        : ''

  return (
    <section
      className="relative flex h-full min-h-0 min-w-0 flex-col bg-[var(--bg-base)]"
      aria-label={t(titleKey)}
      aria-busy={sendLocked}
      onDragOver={(event) => {
        if (!hasDroppedFiles(event) || sendLocked) return
        event.preventDefault()
        setDropActive(true)
      }}
      onDragLeave={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
        setDropActive(false)
      }}
      onDrop={(event) => {
        if (!hasDroppedFiles(event)) return
        event.preventDefault()
        setDropActive(false)
        if (sendLocked) return
        void addFiles(event.dataTransfer?.files ?? null)
      }}
    >
      {dropActive && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-2 z-[1] rounded-[var(--r-md)] border-2 border-dashed border-[var(--accent)] bg-[var(--accent-softer)] opacity-80"
        />
      )}
      <header className="flex h-11 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-3">
        <h2 className="text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">{t(titleKey)}</h2>
        <IconButton label={t('common.close')} size="sm" onClick={() => { void close() }} disabled={sending || scheduling || draftLoadState === 'loading'}>
          <X size={15} />
        </IconButton>
      </header>
      <fieldset disabled={sendLocked} className="min-h-0 min-w-0 flex-1 space-y-3 overflow-y-auto p-3 md:p-4">
        <Field label={t('email.compose.to')} required>
          <RecipientField value={to} onChange={setTo} placeholder={t('email.compose.recipient_placeholder')} />
        </Field>
        {!showCc && (
          <Button size="sm" variant="ghost" onClick={() => setShowCc(true)}>{t('email.compose.show_cc')}</Button>
        )}
        {showCc && (
          <>
            <Field label={t('email.compose.cc')}>
              <RecipientField value={cc} onChange={setCc} placeholder={t('email.compose.recipient_placeholder')} />
            </Field>
            <Field label={t('email.compose.bcc')}>
              <RecipientField value={bcc} onChange={setBcc} placeholder={t('email.compose.recipient_placeholder')} />
            </Field>
          </>
        )}
        <Field label={t('email.compose.subject')} required>
          <Input value={subject} onChange={(event) => setSubject(event.target.value)} />
        </Field>
        <div
          className="overflow-hidden rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
          onPasteCapture={(event) => {
            const files = event.clipboardData?.files
            if (!files?.length || sendLocked) return
            event.preventDefault()
            const list = [...files]
            for (const image of list.filter((file) => INLINE_IMAGE_TYPES.has(file.type))) {
              void insertImage(image)
            }
            const others = list.filter((file) => !INLINE_IMAGE_TYPES.has(file.type))
            if (others.length > 0) void addFiles(others)
          }}
        >
          <div className="flex min-w-0 flex-wrap items-center gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-1.5 py-1">
            <Segmented
              value={viewMode}
              onChange={setViewMode}
              size="sm"
              options={[
                { value: 'edit', label: t('email.compose.edit') },
                { value: 'preview', label: t('email.compose.preview') },
              ]}
            />
            {viewMode === 'edit' && (
              <>
                <div className="min-w-0 flex-1 overflow-x-auto no-scrollbar">
                  <FormatToolbar
                    run={run}
                    variant="email"
                    onInsertLink={insertEmailLink}
                    onAlign={align}
                    showHistory
                  />
                </div>
                <ToolButton
                  label={t('email.compose.insert_image')}
                  onClick={() => imageInput.current?.click()}
                >
                  <ImageIcon size={14} />
                </ToolButton>
                <ToolButton
                  buttonRef={templateAnchor}
                  label={t('email.templates.insert')}
                  popup="menu"
                  expanded={templatesOpen}
                  onClick={openTemplatesMenu}
                >
                  <FileText size={14} />
                </ToolButton>
                {signatureOptions.length > 0 && (
                  <ToolButton
                    buttonRef={signatureAnchor}
                    label={t('email.compose.signature')}
                    popup="menu"
                    expanded={signatureOpen}
                    onClick={() => setSignatureOpen((open) => !open)}
                  >
                    <PenLine size={14} />
                  </ToolButton>
                )}
              </>
            )}
          </div>
          {viewMode === 'edit' ? (
            <EmailComposer
              value={body}
              onChange={setBody}
              onReady={(view) => { viewRef.current = view }}
              placeholder={t('email.compose.body_placeholder')}
              label={t('email.compose.body_label')}
              editable={!sendLocked}
            />
          ) : (
            <div
              className="ink-prose min-h-[180px] p-3 text-[length:var(--text-13)]"
              dangerouslySetInnerHTML={{ __html: previewHtml }}
            />
          )}
        </div>
        <div>
          <div className="flex items-center gap-2">
            <input
              ref={fileInput}
              type="file"
              multiple
              className="hidden"
              aria-label={t('email.compose.add_attachment')}
              onChange={(event) => { void addFiles(event.target.files); event.target.value = '' }}
            />
            <input
              ref={imageInput}
              type="file"
              accept={INLINE_IMAGE_ACCEPT}
              className="hidden"
              aria-label={t('email.compose.insert_image')}
              onChange={(event) => {
                const file = event.target.files?.[0]
                event.target.value = ''
                if (file) void insertImage(file)
              }}
            />
            <Button size="sm" variant="secondary" icon={<Paperclip size={14} />} onClick={() => fileInput.current?.click()} disabled={!draftReady || sending || saving || scheduling}>
              {t('email.compose.add_attachment')}
            </Button>
            <span className="text-[length:var(--text-11)] text-[var(--text-quaternary)]">{t('email.compose.attachment_hint')}</span>
          </div>
          {attachments.length > 0 && (
            <ul className="mt-2 space-y-1">
              {attachments.map((attachment) => (
                <li key={attachment.id} className="flex items-center gap-2 rounded-[var(--r-sm)] border border-[var(--border-subtle)] px-2 py-1.5 text-[length:var(--text-12)]">
                  <FileText size={14} className="shrink-0 text-[var(--text-tertiary)]" />
                  <button
                    type="button"
                    className="min-w-0 flex-1 truncate text-left text-[var(--text-primary)] hover:underline"
                    onClick={() => setPreview(attachment)}
                  >
                    {attachment.filename}
                  </button>
                  <span className="shrink-0 text-[var(--text-quaternary)]">{formatBytes(attachment.size)}</span>
                  <IconButton label={t('email.compose.remove_attachment')} size="xs" onClick={() => { void removeAttachment(attachment) }}>
                    <X size={12} />
                  </IconButton>
                </li>
              ))}
            </ul>
          )}
        </div>
        {error && (
          <div role="alert" className="rounded-[var(--r-sm)] border border-[var(--danger)] bg-[var(--danger-soft)] px-3 py-2 text-[length:var(--text-12)] text-[var(--danger)]">
            {error}
          </div>
        )}
      </fieldset>
      <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] px-3 py-2">
        <Button size="sm" variant="ghost" onClick={() => { void discard() }} disabled={sending || scheduling || draftLoadState === 'loading'}>
          {t('email.compose.discard')}
        </Button>
        <div className="flex min-w-0 max-w-full flex-1 flex-wrap items-center justify-end gap-2">
          {undoSeconds !== null && (
            <span className="text-[length:var(--text-11-5)] text-[var(--accent)]">
              {t('email.compose.sending_in', { seconds: undoSeconds })}
            </span>
          )}
          <span
            role="status"
            aria-live="polite"
            title={saveState === 'error' ? saveError ?? undefined : undefined}
            className={cn(
              'min-w-16 text-right text-[length:var(--text-11-5)]',
              saveState === 'error' ? 'text-[var(--danger)]' : 'text-[var(--text-tertiary)]',
            )}
          >
            {saveStatus}
            {saveState === 'error' && saveError && <span className="sr-only">: {saveError}</span>}
          </span>
          <Button size="sm" variant="secondary" onClick={() => { void saveDraft() }} loading={saving} disabled={!draftReady || sending || scheduling}>
            {t('email.compose.save_draft')}
          </Button>
          <div className="flex shrink-0 items-center">
            <Button
              size="sm"
              variant="primary"
              className="rounded-r-none"
              onClick={() => { void send() }}
              loading={sending}
              disabled={!draftReady || saving || scheduling}
            >
              {t('email.compose.send')}
            </Button>
            <Button
              ref={scheduleAnchor}
              size="sm"
              variant="primary"
              className="rounded-l-none border-l border-[var(--border-default)] px-1.5"
              icon={<ChevronDown size={14} />}
              aria-label={t('email.compose.schedule_send')}
              aria-haspopup="menu"
              aria-expanded={scheduleOpen}
              onClick={() => setScheduleOpen((open) => !open)}
              disabled={!draftReady || saving || sending || scheduling}
            />
          </div>
        </div>
      </footer>
      <Menu
        anchor={scheduleAnchor}
        open={scheduleOpen}
        onClose={() => setScheduleOpen(false)}
        items={scheduleItems}
        align="end"
        width={220}
        label={t('email.compose.schedule_send')}
      />
      <Menu
        anchor={templateAnchor}
        open={templatesOpen}
        onClose={() => setTemplatesOpen(false)}
        items={templateItems}
        width={240}
        label={t('email.templates.insert')}
      />
      <Menu
        anchor={signatureAnchor}
        open={signatureOpen}
        onClose={() => setSignatureOpen(false)}
        items={signatureItems}
        width={220}
        label={t('email.compose.signature')}
      />
      <Modal
        open={customScheduleOpen}
        onClose={() => setCustomScheduleOpen(false)}
        dismissible={!scheduling}
        width={420}
        title={t('email.compose.schedule_send')}
        footer={(
          <div className="flex w-full items-center justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setCustomScheduleOpen(false)} disabled={scheduling}>
              {t('common.cancel')}
            </Button>
            <Button
              size="sm"
              loading={scheduling}
              disabled={!customScheduleValid || !draftReady || saving || sending}
              onClick={() => { if (customScheduleValid && customScheduleAt) void schedule(customScheduleAt) }}
            >
              {t('email.compose.schedule_send')}
            </Button>
          </div>
        )}
      >
        <Field label={t('preview.kanban_select_date')} required>
          <DatePicker
            label={t('preview.kanban_select_date')}
            value={customScheduleDate}
            onChange={setCustomScheduleDate}
            withTime
            invalid={Boolean(customScheduleDate) && !customScheduleValid}
          />
        </Field>
      </Modal>
      {preview && (
        <FilePreviewModal
          open
          onClose={() => setPreview(null)}
          file={{ url: api.email.attachmentUrl(preview.id), filename: preview.filename, mime: preview.mime, size: preview.size }}
        />
      )}
      <Modal
        open={Boolean(draftConflict)}
        onClose={() => {}}
        dismissible={false}
        width={460}
        title={t('email.compose.draft_conflict_title')}
        footer={(
          <div className="flex w-full items-center justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={useServerDraft}>{t('email.compose.use_server_version')}</Button>
            <Button size="sm" onClick={() => { void keepMyDraft() }}>{t('email.compose.keep_mine')}</Button>
          </div>
        )}
      >
        <p className="text-sm text-[var(--text-secondary)]">{t('email.compose.draft_conflict_description')}</p>
      </Modal>
    </section>
  )
}
