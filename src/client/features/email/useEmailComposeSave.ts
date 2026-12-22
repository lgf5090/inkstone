import { useEffect, useRef, useState } from 'react'
import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { EmailAccount } from '@shared/email/model'
import { stripEmailHtmlToText } from '@shared/email/format'
import { t } from '../../lib/i18n'
import { ApiError, composeService } from './compose-service'
import type { ComposeAttachment, ComposeFields, DraftConflict } from './compose-fields'
import { AUTO_SAVE_DELAY_MS, AUTO_SAVE_RETRY_BASE_MS, AUTO_SAVE_RETRY_MAX_MS, isOfflineFailure, isRetryableSaveFailure, recipientAddresses } from './compose-fields'
import { emailMarkdownToHtml } from './email-markdown'
import { removeEmailOfflineDraft, saveEmailOfflineDraft, type EmailOfflineDraft } from './offline-outbox'

export type ComposeSaveState = 'idle' | 'saving' | 'saved' | 'offline' | 'error'

type ComposeThreading = { inReplyTo: string | null, threadId: string | null }

type ComposeFieldSetters = {
  to: (value: string) => void
  cc: (value: string) => void
  bcc: (value: string) => void
  subject: (value: string) => void
  body: (value: string) => void
}

interface ComposeSaveOptions {
  account: EmailAccount
  draftId: string | null
  fields: ComposeFields
  initialFields: ComposeFields
  baseInitialFields: ComposeFields
  offlineDraft: EmailOfflineDraft | null
  attachments: ComposeAttachment[]
  attachmentKey: string
  sending: boolean
  scheduling: boolean
  threading: ComposeThreading
  setField: ComposeFieldSetters
  setShowCc: Dispatch<SetStateAction<boolean>>
  setAttachments: Dispatch<SetStateAction<ComposeAttachment[]>>
  mounted: RefObject<boolean>
  sent: RefObject<boolean>
  discarded: RefObject<boolean>
  offlineKey: RefObject<string>
  setError: (message: string | null) => void
  toast: (title: string, tone?: 'default' | 'danger') => void
}

export interface ComposeSave {
  draft: string | null
  dirty: boolean
  saving: boolean
  saveState: ComposeSaveState
  saveError: string | null
  /** True when the last automatic save failed with a retryable status and a retry timer is running. */
  saveRetryable: boolean
  draftLoadState: 'loading' | 'ready' | 'error'
  draftReady: boolean
  draftConflict: DraftConflict | null
  saveFailed: RefObject<boolean>
  saveDraft: (silent?: boolean) => Promise<string | null>
  noteDraftRevision: (updatedAt: number) => void
  keepMyDraft: () => Promise<void>
  useServerDraft: () => void
  clearAutoSaveTimer: () => void
}

function mapLoadedAttachments(entries: ComposeAttachment[]): ComposeAttachment[] {
  return (entries ?? []).map((entry) => ({
    id: entry.id,
    filename: entry.filename,
    mime: entry.mime,
    size: entry.size,
    contentId: entry.contentId,
    disposition: entry.disposition,
    version: entry.version,
  }))
}

function normalizeConflict(server: DraftConflict): DraftConflict {
  return {
    ...server,
    attachments: Array.isArray(server.attachments) ? mapLoadedAttachments(server.attachments) : [],
  }
}

export function useEmailComposeSave(options: ComposeSaveOptions): ComposeSave {
  const {
    account,
    draftId,
    fields,
    initialFields,
    baseInitialFields,
    offlineDraft,
    attachments,
    attachmentKey,
    sending,
    scheduling,
    threading: initialThreading,
    setField,
    setShowCc,
    setAttachments,
    mounted,
    sent,
    discarded,
    offlineKey,
    setError,
    toast,
  } = options
  const [draft, setDraft] = useState(draftId)
  const [baseline, setBaseline] = useState<ComposeFields>(() => ({
    to: baseInitialFields.to,
    cc: baseInitialFields.cc,
    bcc: baseInitialFields.bcc,
    subject: baseInitialFields.subject,
    body: baseInitialFields.body,
  }))
  const [saving, setSaving] = useState(false)
  const [saveState, setSaveState] = useState<ComposeSaveState>('idle')
  const [saveError, setSaveError] = useState<string | null>(null)
  const [saveRetryable, setSaveRetryable] = useState(false)
  const [retryCount, setRetryCount] = useState(0)
  const failedKeyRef = useRef<string | null>(null)
  const [draftLoadState, setDraftLoadState] = useState<'loading' | 'ready' | 'error'>(draftId ? 'loading' : 'ready')
  const [threading, setThreading] = useState<ComposeThreading>(initialThreading)
  const [draftConflict, setDraftConflict] = useState<DraftConflict | null>(null)
  const draftReady = draftLoadState === 'ready'
  const dirty = fields.to !== baseline.to
    || fields.cc !== baseline.cc
    || fields.bcc !== baseline.bcc
    || fields.subject !== baseline.subject
    || fields.body !== baseline.body
  const saveInFlight = useRef(false)
  const saveFailed = useRef(false)
  const autoSaveTimer = useRef<number | null>(null)
  const initialFieldsRef = useRef(initialFields)
  const baseInitialFieldsRef = useRef(baseInitialFields)
  const offlineDraftRef = useRef(offlineDraft)
  const latestFields = useRef(fields)
  latestFields.current = fields
  const attachmentsRef = useRef(attachments)
  attachmentsRef.current = attachments
  /** The draft write this save is typed on; a mismatch means another device saved after it. */
  const draftUpdatedAt = useRef<number | null>(null)
  /** True while the conflict dialog is up: auto-save stays still until the reader chooses. */
  const conflictOpen = useRef(false)
  const autoSave = useRef<(silent: boolean) => Promise<string | null>>(async () => null)
  const baselineRef = useRef<ComposeFields>(initialFields)
  const draftRef = useRef(draft)
  baselineRef.current = baseline
  draftRef.current = draft
  const threadingRef = useRef(threading)
  threadingRef.current = threading

  useEffect(() => {
    if (!draftId) return
    let cancelled = false
    setDraftLoadState('loading')
    setError(null)
    void composeService.getEmail(account.id, draftId).then((message) => {
      if (cancelled) return
      const loaded = {
        to: message.recipient ?? '',
        cc: message.cc ?? '',
        bcc: message.bcc ?? '',
        subject: message.subject,
        body: message.bodySource ?? message.body,
      }
      const initial = initialFieldsRef.current
      const savedOffline = offlineDraftRef.current
      let conflict = false
      for (const key of Object.keys(loaded) as (keyof typeof loaded)[]) {
        const current = latestFields.current[key]
        if (savedOffline) {
          const localBase = savedOffline.base ?? baseInitialFieldsRef.current
          const localChanged = initial[key] !== localBase[key]
          const remoteChanged = loaded[key] !== localBase[key]
          const untouchedSinceOpen = current === initial[key]
          if (!untouchedSinceOpen) {
            // Typed after opening: keep the reader's edit, and flag a conflict when the server also moved.
            if (remoteChanged) conflict = true
            continue
          }
          if (localChanged) {
            // An offline edit outranks the server copy. When the server also moved this field, keep the
            // local text and let the conflict dialog decide which side wins instead of overwriting it.
            if (remoteChanged && loaded[key] !== initial[key]) conflict = true
            continue
          }
          if (!savedOffline.base) {
            // Legacy offline records have no base. Keep their text unless the server copy is identical.
            if (loaded[key] !== initial[key]) conflict = true
            continue
          }
          if (!remoteChanged) continue
          // Local field matched the saved base and only the server changed it: safe three-way merge.
          setField[key](loaded[key])
          continue
        }
        // The reader can type while the draft is in flight. Only untouched fields may be replaced by
        // the late response; the server copy still becomes the baseline for the next save.
        if (current === initial[key]) setField[key](loaded[key])
      }
      setBaseline(loaded)
      setDraftLoadState('ready')
      draftUpdatedAt.current = typeof message.updatedAt === 'number' ? message.updatedAt : null
      if (conflict && typeof message.updatedAt === 'number') {
        conflictOpen.current = true
        saveFailed.current = true
        setDraftConflict({
          subject: loaded.subject,
          recipient: loaded.to,
          cc: loaded.cc || null,
          bcc: loaded.bcc || null,
          body: message.body,
          bodySource: message.bodySource,
          updatedAt: message.updatedAt,
          attachments: mapLoadedAttachments(message.attachments.map((entry) => ({
            id: entry.id,
            filename: entry.filename,
            mime: entry.mime,
            size: entry.size,
            contentId: entry.contentId,
            disposition: entry.disposition,
            version: entry.createdAt,
          }))),
        })
        setSaveState('error')
        setSaveError(t('email.compose.draft_conflict_title'))
      }
      setShowCc((current) => current || Boolean(message.cc || message.bcc))
      setThreading({ inReplyTo: message.inReplyTo, threadId: message.threadId })
      setAttachments(message.attachments.map((entry) => ({
        id: entry.id,
        filename: entry.filename,
        mime: entry.mime,
        size: entry.size,
        contentId: entry.contentId,
        disposition: entry.disposition,
        version: entry.createdAt,
      })))
    }).catch((reason) => {
      if (cancelled) return
      setDraftLoadState('error')
      setError((reason as Error).message)
    })
    return () => { cancelled = true }
  }, [account.id, draftId])

  const clearAutoSaveTimer = () => {
    if (autoSaveTimer.current === null) return
    window.clearTimeout(autoSaveTimer.current)
    autoSaveTimer.current = null
  }

  /**
   * The copy that survives this component: whichever way the editor goes away, the text the reader
   * typed is written to this device before the DOM node is gone. A server save runs too, but it can
   * lose the race against navigation, so the local copy is the guarantee.
   */
  const persistLocalDraft = (): boolean => {
    if (discarded.current) return true
    const latest = latestFields.current
    const base = baselineRef.current
    const changed = latest.to !== base.to || latest.cc !== base.cc || latest.bcc !== base.bcc
      || latest.subject !== base.subject || latest.body !== base.body
    const hasContent = [latest.to, latest.cc, latest.bcc, latest.subject, latest.body].some((value) => value.trim())
    if (!hasContent) return true
    if (!changed && !draftRef.current) return true
    try {
      saveEmailOfflineDraft(offlineKey.current, latest, threadingRef.current, base, draftUpdatedAt.current)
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
      // The undo toast owns its queued job after this editor goes away; clearing it here would make
      // the action silently do nothing while the server still sends the message.
      if (sent.current || discarded.current) return
      persistLocalDraft()
    }
  }, [])

  const saveDraft = async (silent = false): Promise<string | null> => {
    if (!draftReady || saveInFlight.current || conflictOpen.current) return null
    clearAutoSaveTimer()
    saveInFlight.current = true
    const snapshot = { ...fields }
    const snapshotAttachments = attachmentsRef.current
    const attachmentSnapshot = snapshotAttachments.map((entry) => ({
      id: entry.id,
      ...(entry.version ? { version: entry.version } : {}),
    }))
    const snapshotKey = [
      snapshot.to, snapshot.cc, snapshot.bcc, snapshot.subject, snapshot.body,
      ...snapshotAttachments.map((entry) => entry.id),
    ].join('\u001f')
    setSaving(true)
    setSaveState('saving')
    setSaveError(null)
    if (!silent) setError(null)
    try {
      const saved = await composeService.saveDraft(account.id, {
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
        ...(draft ? { expectedAttachments: attachmentSnapshot } : {}),
      })
      setDraft(saved.draftId)
      saveFailed.current = false
      removeEmailOfflineDraft(offlineKey.current)
      offlineKey.current = `draft:${account.id}:${saved.draftId}`
      removeEmailOfflineDraft(offlineKey.current)
      if (typeof saved.updatedAt === 'number') draftUpdatedAt.current = saved.updatedAt
      setBaseline(snapshot)
      setSaveState('saved')
      failedKeyRef.current = null
      setSaveRetryable(false)
      setRetryCount(0)
      if (saved.scheduledInvalidated) {
        toast(t('email.compose.schedule_invalidated'), 'danger')
      } else if (!silent) toast(t('email.compose.draft_saved'))
      return saved.draftId
    } catch (reason) {
      if (isOfflineFailure(reason)) {
        setSaveRetryable(false)
        setRetryCount(0)
        try {
          saveEmailOfflineDraft(offlineKey.current, snapshot, threading, baselineRef.current, draftUpdatedAt.current)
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
          setDraftConflict(normalizeConflict(server))
          setSaveState('error')
          setSaveError(t('email.compose.draft_conflict_title'))
          setSaveRetryable(false)
          setRetryCount(0)
          return null
        }
      }
      const message = (reason as Error).message
      saveFailed.current = true
      failedKeyRef.current = snapshotKey
      const retryable = isRetryableSaveFailure(reason)
      setSaveRetryable(retryable)
      if (retryable) setRetryCount((count) => count + 1)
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

  const noteDraftRevision = (updatedAt: number): void => {
    if (Number.isSafeInteger(updatedAt) && updatedAt > 0) draftUpdatedAt.current = updatedAt
  }

  /** Keep the text in front of the reader, accepting the other device's newer timestamp and attachments as the base. */
  const keepMyDraft = async (): Promise<void> => {
    const server = draftConflict
    if (!server) return
    const serverAttachments = server.attachments ?? []
    setAttachments(serverAttachments)
    attachmentsRef.current = serverAttachments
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
    const serverAttachments = server.attachments ?? []
    conflictOpen.current = false
    draftUpdatedAt.current = server.updatedAt
    setDraftConflict(null)
    setField.to(loaded.to)
    setField.cc(loaded.cc)
    setField.bcc(loaded.bcc)
    setShowCc(Boolean(server.cc || server.bcc))
    setField.subject(loaded.subject)
    setField.body(loaded.body)
    setBaseline(loaded)
    setAttachments(serverAttachments)
    attachmentsRef.current = serverAttachments
    removeEmailOfflineDraft(offlineKey.current)
    saveFailed.current = false
    setSaveState('saved')
    setSaveError(null)
    setError(null)
  }

  useEffect(() => {
    autoSave.current = saveDraft
  })

  useEffect(() => {
    const replay = () => {
      if (!navigator.onLine) return
      const latest = latestFields.current
      if (![latest.to, latest.cc, latest.bcc, latest.subject, latest.body].some((value) => value.trim())) return
      void autoSave.current(true)
    }
    window.addEventListener('online', replay)
    return () => window.removeEventListener('online', replay)
  }, [])

  useEffect(() => {
    clearAutoSaveTimer()
    const hasComposeContent = fields.to.trim() !== '' || fields.cc.trim() !== '' || fields.bcc.trim() !== ''
      || fields.subject.trim() !== '' || fields.body.trim() !== ''
    if (!draftReady || sending || scheduling || sent.current || saveInFlight.current
      || conflictOpen.current || !(dirty && hasComposeContent)) return
    const currentKey = [
      fields.to, fields.cc, fields.bcc, fields.subject, fields.body,
      ...attachmentsRef.current.map((entry) => entry.id),
    ].join('\u001f')
    if (saveState === 'error' && !saveRetryable && failedKeyRef.current === currentKey) return
    const delay = saveState === 'error' && saveRetryable
      ? Math.min(AUTO_SAVE_RETRY_MAX_MS, AUTO_SAVE_RETRY_BASE_MS * 2 ** Math.max(0, retryCount - 1))
      : AUTO_SAVE_DELAY_MS
    const scheduleNext = () => {
      autoSaveTimer.current = window.setTimeout(() => {
        autoSaveTimer.current = null
        if (saveInFlight.current) {
          scheduleNext()
          return
        }
        void autoSave.current(true)
      }, delay)
    }
    scheduleNext()
    return clearAutoSaveTimer
  }, [
    fields.to, fields.cc, fields.bcc, fields.subject, fields.body, attachmentKey, dirty, draftReady,
    sending, scheduling, saveState, saveRetryable, retryCount, draftConflict,
  ])

  return {
    draft,
    dirty,
    saving,
    saveState,
    saveError,
    saveRetryable,
    draftLoadState,
    draftReady,
    draftConflict,
    saveFailed,
    saveDraft,
    noteDraftRevision,
    keepMyDraft,
    useServerDraft,
    clearAutoSaveTimer,
  }
}
