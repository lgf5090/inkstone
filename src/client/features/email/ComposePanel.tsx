import { useMemo, useRef, useState } from 'react'
import type { EditorView } from '@codemirror/view'
import { ChevronDown, FileText, Image as ImageIcon, Paperclip, PenLine, X } from 'lucide-react'
import type { EmailAccount, EmailMessage, EmailSignature } from '@shared/email/model'
import { normalizeEmailSignatures } from '@shared/email/model'
import type { EmailTemplate } from '@shared/email/templates'
import { Button, IconButton } from '../../components/primitives'
import { Field, Input, Segmented } from '../../components/form'
import { DatePicker } from '../../components/date-picker'
import { confirm, Menu, Modal, type MenuItem } from '../../components/overlay'
import { useUi } from '../../store/ui'
import { t } from '../../lib/i18n'
import { cn } from '../../lib/cn'
import { formatBytes } from '../../lib/time'
import { composeService } from './compose-service'
import { FilePreviewModal } from "@/features/file-preview/index"
import { FormatToolbar, ToolButton } from "@/editor/FormatToolbar"
import { insertLink } from "@/editor/commands"
import { prompt } from '../../components/overlay'
import { emailMarkdownToHtml } from './email-markdown'
import { EmailComposer } from './EmailComposer'
import { RecipientField } from './RecipientField'
import { rewriteEmailCidSources } from './format'
import type { EmailComposeMode } from './email-address'
import { readEmailOfflineDraft, removeEmailOfflineDraft } from './offline-outbox'
import type { ComposeAttachment, ComposedSignature, SchedulePreset } from './compose-fields'
import {
  INLINE_IMAGE_ACCEPT,
  INLINE_IMAGE_TYPES,
  hasDroppedFiles,
  initialFields,
  insertSignatureBlock,
  localDateTimeValue,
  scheduledTime,
  signatureBlock,
  signatureName,
} from './compose-fields'
import { useEmailComposeSave } from './useEmailComposeSave'
import { useEmailComposeSend } from './useEmailComposeSend'
import { useEmailComposeAttachments } from './useEmailComposeAttachments'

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
  const [showCc, setShowCc] = useState(initial.showCc)
  const [viewMode, setViewMode] = useState<'edit' | 'preview'>('edit')
  const [sending, setSending] = useState(false)
  const [scheduling, setScheduling] = useState(false)
  const [undoSeconds, setUndoSeconds] = useState<number | null>(null)
  const sendLocked = sending || scheduling || undoSeconds !== null
  const [scheduleOpen, setScheduleOpen] = useState(false)
  const [customScheduleOpen, setCustomScheduleOpen] = useState(false)
  const [customScheduleDate, setCustomScheduleDate] = useState('')
  const [error, setError] = useState<string | null>(null)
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
  const mounted = useRef(true)
  const sent = useRef(false)
  const discarded = useRef(false)
  const offlineKeyRef = useRef(composeKey)
  const fields = { to, cc, bcc, subject, body }
  const attachmentKey = attachments.map((entry) => entry.id).join(',')
  const toast = (title: string, tone: 'default' | 'danger' = 'default') => useUi.getState().toast({ title, tone })

  const {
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
  } = useEmailComposeSave({
    account,
    draftId,
    fields,
    initialFields: { to: initial.to, cc: initial.cc, bcc: initial.bcc, subject: initial.subject, body: initial.body },
    baseInitialFields: baseInitial,
    offlineDraft,
    attachments,
    attachmentKey,
    sending,
    scheduling,
    threading: offlineDraft?.threading ?? (draftId || !original || mode === 'forward'
      ? { inReplyTo: null, threadId: null }
      : { inReplyTo: original.id, threadId: original.threadId }),
    setField: { to: setTo, cc: setCc, bcc: setBcc, subject: setSubject, body: setBody },
    setShowCc,
    setAttachments,
    mounted,
    sent,
    discarded,
    offlineKey: offlineKeyRef,
    setError,
    toast,
  })

  const { send, schedule, forgetPendingSend, pendingNotice } = useEmailComposeSend({
    account,
    fields,
    attachments,
    draftReady,
    sending,
    scheduling,
    pendingKey: composeKey,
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
  })

  const attachmentsBusy = !draftReady || saving || sendLocked || Boolean(draftConflict)
  const { addFiles, insertImage, removeAttachment } = useEmailComposeAttachments({
    account,
    draft,
    busy: attachmentsBusy,
    attachments,
    setAttachments,
    saveDraft,
    noteDraftRevision,
    setError,
    setBody,
    view: viewRef,
    toast,
  })

  const previewHtml = useMemo(() => {
    if (viewMode !== 'preview') return ''
    const sources = attachments.map((entry) => ({
      contentId: entry.contentId ?? null,
      url: composeService.attachmentUrl(entry.id),
    }))
    return rewriteEmailCidSources(emailMarkdownToHtml(body), sources)
  }, [attachments, body, viewMode])

  const runSchedule = (preset: SchedulePreset | Date): void => {
    setScheduleOpen(false)
    setCustomScheduleOpen(false)
    void schedule(preset)
  }

  const scheduleItems = [
    { id: 'hour', label: t('email.compose.schedule_in_hour'), onSelect: () => { runSchedule('hour') } },
    { id: 'tomorrow', label: t('email.compose.schedule_tomorrow'), onSelect: () => { runSchedule('tomorrow') } },
    { id: 'week', label: t('email.compose.schedule_next_week'), onSelect: () => { runSchedule('week') } },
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
    forgetPendingSend()
    discarded.current = true
    if (draft) {
      try {
        await composeService.deleteEmail(account.id, draft, true)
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
    void composeService.listTemplates(account.id).then((rows) => {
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
        ? saveRetryable
          ? t('email.compose.save_failed_retrying')
          : t('email.compose.save_failed_click_retry')
        : ''

  return (
    <section
      className="relative flex h-full min-h-0 min-w-0 flex-col bg-[var(--bg-base)]"
      aria-label={t(titleKey)}
      aria-busy={sendLocked}
      onDragOver={(event) => {
        if (!hasDroppedFiles(event)) return
        event.preventDefault()
        if (attachmentsBusy) return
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
        if (attachmentsBusy) {
          toast(t('email.compose.attachments_busy'))
          return
        }
        void addFiles(event.dataTransfer?.files ?? null)
      }}
    >
      {dropActive && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-2 z-[var(--z-sticky)] rounded-[var(--r-md)] border-2 border-dashed border-[var(--accent)] bg-[var(--accent-softer)] opacity-80"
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
            if (!files?.length) return
            event.preventDefault()
            if (attachmentsBusy) {
              toast(t('email.compose.attachments_busy'))
              return
            }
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
                  onClick={() => {
                    if (attachmentsBusy) {
                      toast(t('email.compose.attachments_busy'))
                      return
                    }
                    imageInput.current?.click()
                  }}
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
              disabled={attachmentsBusy}
              onChange={(event) => {
                const files = event.target.files
                event.target.value = ''
                if (attachmentsBusy) {
                  if (files?.length) toast(t('email.compose.attachments_busy'))
                  return
                }
                void addFiles(files)
              }}
            />
            <input
              ref={imageInput}
              type="file"
              accept={INLINE_IMAGE_ACCEPT}
              className="hidden"
              aria-label={t('email.compose.insert_image')}
              disabled={attachmentsBusy}
              onChange={(event) => {
                const file = event.target.files?.[0]
                event.target.value = ''
                if (file) {
                  if (attachmentsBusy) toast(t('email.compose.attachments_busy'))
                  else void insertImage(file)
                }
              }}
            />
            <Button size="sm" variant="secondary" icon={<Paperclip size={14} />} onClick={() => fileInput.current?.click()} disabled={attachmentsBusy} title={attachmentsBusy ? t('email.compose.attachments_busy') : undefined}>
              {t('email.compose.add_attachment')}
            </Button>
            <span className={cn('text-[length:var(--text-11)]', attachmentsBusy ? 'text-[var(--warning)]' : 'text-[var(--text-quaternary)]')}>
              {attachmentsBusy ? t('email.compose.attachments_busy') : t('email.compose.attachment_hint')}
            </span>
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
                  <IconButton label={t('email.compose.remove_attachment')} size="xs" disabled={attachmentsBusy} onClick={() => { void removeAttachment(attachment) }}>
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
        {pendingNotice && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--r-sm)] border border-[var(--warning)] bg-[var(--warning-soft)] px-3 py-2 text-[length:var(--text-12)] text-[var(--warning)]"
          >
            <span className="min-w-0 flex-1">
              {pendingNotice.message}
              <span className="ml-1 opacity-80">
                {t('email.compose.pending_status', { status: pendingNotice.statusLabel })}
              </span>
            </span>
            <span className="flex shrink-0 items-center gap-1">
              <Button
                size="sm"
                variant="secondary"
                loading={pendingNotice.busy}
                onClick={pendingNotice.retryCancel}
              >
                {t('email.compose.retry_cancel')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={pendingNotice.busy}
                onClick={pendingNotice.checkStatus}
              >
                {t('email.compose.view_status')}
              </Button>
            </span>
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
              onClick={() => { if (customScheduleValid && customScheduleAt) runSchedule(customScheduleAt) }}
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
          file={{ url: composeService.attachmentUrl(preview.id), filename: preview.filename, mime: preview.mime, size: preview.size }}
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
