import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactElement } from 'react'
import { CalendarClock, Eye, EyeOff, Lock, MapPin, Maximize2, Mic, Minimize2, Paperclip, Square, X } from 'lucide-react'
import {
  MEMO_CONTENT_MAX_BYTES,
  MEMO_ENCRYPTED_CONTENT_MAX_BYTES,
} from '@shared/memos/constants'
import { scanMemoTags } from '@shared/memos/markdown'
import {
  MEMO_VISIBILITIES,
  type Memo,
  type MemoCreateInput,
  type MemoLocation,
  type MemoPatchInput,
  type MemoVisibility,
} from '@shared/memos/types'
import { DatePicker, TimeField } from '../../../components/date-picker'
import { Modal } from '../../../components/overlay'
import { Button, Spinner } from '../../../components/primitives'
import { TooltipIconButton } from '../../../components/tooltip-icon-button'
import { Select } from '../../../components/form'
import { cn } from '../../../lib/cn'
import { t, type MessageKey } from '../../../lib/i18n'
import { fullTime } from '../../../lib/time'
import { useSession } from '../../../store/session'
import { useUi } from '../../../store/ui'
import { memosApi } from '../api'
import { memoErrorMessage } from '../errors'
import { memoPlaceLabel } from '../location'
import { formatMediaDuration } from '../media'
import {
  createMemoSeal,
  memoHasSession,
  sealMemoBody,
  useMemoLock,
  type MemoSeal,
} from '../memo-lock'
import { loadMemoDraft, useMemos } from '../state'
import { memoTagCounts } from '../tag-suggestions'
import { useMemoDraft } from '../use-memo-draft'
import { useMemoPreferences } from '../use-memo-preferences'
import { useMemoRecorder } from '../use-memo-recorder'
import { useMemoSpaces } from '../use-memo-spaces'
import { memoDateValue, memoLocalTimestamp, memoTimeValue } from './memo-time'
import { LocationPicker } from './LocationPicker'
import { MemoBody } from './MemoBody'
import { MemoEditor, type MemoEditorHandle } from './MemoEditor'
import { MemoPassphraseDialog } from './MemoPassphraseDialog'
import { discardComposerAttachments, useMemoComposerUploads, type ComposerAttachment, type UploadTask } from './use-memo-composer-uploads'
import { useMemoComposerVoice } from './use-memo-composer-voice'
import { MemoComposerAttachments } from './MemoComposerAttachments'

const VISIBILITY_KEYS: Record<MemoVisibility, MessageKey> = {
  private: 'memos.visibility.private',
  protected: 'memos.visibility.protected',
  public: 'memos.visibility.public',
}

const INBOX_DRAFT_SCOPE = 'inbox'

function sameLocation(first: MemoLocation | null, second: MemoLocation | null): boolean {
  if (!first || !second) return first === second
  return first.latitude === second.latitude
    && first.longitude === second.longitude
    && first.placeholder === second.placeholder
}

export function memoComposerDraftScope(spaceId: string | null | undefined): string {
  return `new:${spaceId ?? INBOX_DRAFT_SCOPE}`
}

export interface MemoComposerProps {
  memo?: Memo
  /** The revealed body of a sealed memo; `memo.content` is empty on the server. */
  initialContent?: string
  spaceId?: string | null
  initialCreatedAt?: number
  initialLocation?: MemoLocation | null
  onSaved?: (memo: Memo) => void
  onCancel?: () => void
}

export function MemoComposer({
  memo,
  initialContent,
  spaceId = null,
  initialCreatedAt,
  initialLocation = null,
  onSaved,
  onCancel,
}: MemoComposerProps): ReactElement {
  const editing = memo !== undefined
  const userId = useSession((state) => state.user?.id ?? 'guest')
  const scope = useRef(memoComposerDraftScope(spaceId)).current
  const [restored] = useState(() => (editing ? null : loadMemoDraft(userId, scope)))
  const startingCreatedAt = useRef(
    memo?.createdAt
    ?? (typeof initialCreatedAt === 'number' && Number.isFinite(initialCreatedAt)
      ? Math.floor(initialCreatedAt)
      : Math.floor(Date.now() / 1000)),
  ).current
  const startingUpdatedAt = useRef(memo?.updatedAt ?? startingCreatedAt).current
  const revRef = useRef(memo?.rev ?? 0)
  const spaces = useMemoSpaces()
  const { preferences } = useMemoPreferences()
  const editorRef = useRef<MemoEditorHandle>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const uploadKey = useRef(0)
  const uploadingRef = useRef(0)
  const uploadControllersRef = useRef(new Set<AbortController>())
  const initialAttachmentIds = restored?.attachmentIds ?? memo?.attachments.map((attachment) => attachment.id) ?? []
  const initialAttachmentIdsRef = useRef([...initialAttachmentIds])
  const removedAttachmentIdsRef = useRef<string[]>([])
  const attachmentIdsRef = useRef<string[]>([...initialAttachmentIds])
  const newAttachmentIdsRef = useRef<Set<string>>(new Set())
  const reasonId = useId()
  const previousSpaceProp = useRef(spaceId)

  const [text, setText] = useState(initialContent ?? memo?.content ?? restored?.content ?? '')
  const [visibility, setVisibility] = useState<MemoVisibility>(
    memo?.visibility ?? restored?.visibility ?? preferences.defaultVisibility,
  )
  const [space, setSpace] = useState<string | null>(
    memo?.spaceId ?? spaceId ?? restored?.spaceId ?? null,
  )
  const [location, setLocation] = useState<MemoLocation | null>(
    initialLocation ?? memo?.location ?? restored?.location ?? null,
  )
  const [locationOpen, setLocationOpen] = useState(false)
  const [attachmentIds, setAttachmentIds] = useState<string[]>([...initialAttachmentIds])
  const [attachmentItems, setAttachmentItems] = useState<ComposerAttachment[]>(
    memo?.attachments ?? initialAttachmentIds.map((id) => ({ id, filename: t('memos.composer.attachment_fallback'), mime: 'application/octet-stream' })),
  )
  const [createdAt, setCreatedAt] = useState(startingCreatedAt)
  const [updatedAt, setUpdatedAt] = useState(startingUpdatedAt)
  const [updatedAtEdited, setUpdatedAtEdited] = useState(false)
  const [saving, setSaving] = useState(false)
  const [showPreview, setShowPreview] = useState(false)
  const [focusMode, setFocusMode] = useState(false)
  const [timeOpen, setTimeOpen] = useState(false)
  const [uploadTasks, setUploadTasks] = useState<UploadTask[]>([])
  const [dragActive, setDragActive] = useState(false)
  const [attempted, setAttempted] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [sealOpen, setSealOpen] = useState(false)
  const visibilityEditedRef = useRef(false)
  const recorder = useMemoRecorder()
  const [transcribing, setTranscribing] = useState(false)
  const transcribeAbort = useRef<AbortController | null>(null)
  const mountedRef = useRef(true)
  const conflict = useMemos((state) => state.conflict)
  const clearConflict = useMemos((state) => state.clearConflict)
  const conflictHere = editing && conflict?.memoId === memo.id ? conflict : null

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      transcribeAbort.current?.abort()
      for (const controller of uploadControllersRef.current) controller.abort()
      uploadControllersRef.current.clear()
      const leftover = [...newAttachmentIdsRef.current]
      newAttachmentIdsRef.current.clear()
      if (leftover.length > 0) void discardComposerAttachments(leftover)
    }
  }, [])

  const { error: recorderError, clearError: clearRecorderError } = recorder

  useEffect(() => {
    if (!recorderError) return
    useUi.getState().toast({ title: t(recorderError), tone: 'warning' })
    clearRecorderError()
  }, [recorderError, clearRecorderError])

  useEffect(() => {
    if (memo) revRef.current = memo.rev
  }, [memo])

  useEffect(() => {
    if (memo || previousSpaceProp.current === spaceId) return
    previousSpaceProp.current = spaceId
    setSpace(spaceId)
  }, [memo, spaceId])

  useEffect(() => {
    if (editing || restored || visibilityEditedRef.current) return
    setVisibility(preferences.defaultVisibility)
  }, [editing, preferences.defaultVisibility, restored])

  const { clearDraft } = useMemoDraft({
    userId,
    scope,
    enabled: !editing,
    value: text,
    attachmentIds,
    location,
    spaceId: space,
    visibility,
  })

  const byteLength = useMemo(() => new TextEncoder().encode(text).length, [text])
  const isEmpty = text.trim().length === 0
  const tooLarge = byteLength > MEMO_CONTENT_MAX_BYTES
  const sealTooLarge = byteLength > MEMO_ENCRYPTED_CONTENT_MAX_BYTES
  const sealedTooLarge = editing && Boolean(memo?.encrypted) && sealTooLarge
  const uploadPending = uploadTasks.some((task) => task.status === 'uploading')
  const saveDisabled = saving || uploadPending || transcribing || tooLarge || sealedTooLarge
    || isEmpty || Boolean(conflictHere)
  const sealDisabled = saveDisabled || sealTooLarge
  const disabledReason = tooLarge
    ? t('memos.composer.too_large')
    : sealedTooLarge
      ? t('memos.cipher.too_large')
      : uploadPending
      ? t('memos.composer.uploading_hint')
      : transcribing
        ? t('memos.composer.voice_transcribing')
        : isEmpty && attempted
          ? t('memos.composer.empty')
          : null

  const createdDateValue = memoDateValue(createdAt)
  const createdTimeValue = memoTimeValue(createdAt)
  const updatedDateValue = memoDateValue(updatedAt)
  const updatedTimeValue = memoTimeValue(updatedAt)

  const applyCreatedAt = (next: number): void => {
    if (!editing && !updatedAtEdited && updatedAt === createdAt) setUpdatedAt(next)
    setCreatedAt(next)
  }

  const setCreatedDate = (value: string): void => {
    if (!value) return
    const next = memoLocalTimestamp(value, createdTimeValue)
    if (next !== null) applyCreatedAt(next)
  }

  const setCreatedTime = (value: string): void => {
    const next = memoLocalTimestamp(createdDateValue, value)
    if (next !== null) applyCreatedAt(next)
  }

  const setUpdatedDate = (value: string): void => {
    if (!value) return
    const next = memoLocalTimestamp(value, updatedTimeValue)
    if (next === null) return
    setUpdatedAtEdited(true)
    setUpdatedAt(next)
  }

  const setUpdatedTime = (value: string): void => {
    const next = memoLocalTimestamp(updatedDateValue, value)
    if (next === null) return
    setUpdatedAtEdited(true)
    setUpdatedAt(next)
  }

  const appendSnippet = (snippet: string): void => {
    if (editorRef.current) {
      editorRef.current.insert(snippet)
      return
    }
    setText((current) => (current.trim() ? `${current.replace(/\s+$/, '')}\n${snippet}` : snippet))
  }

  const { toggleRecording } = useMemoComposerVoice({
    recorder, preferences, transcribeAbort, transcribing, saving, uploadPending,
    mountedRef, appendSnippet, setTranscribing,
  })

  const {
    retryUpload, cancelUpload, moveAttachment, removeAttachment, cancelComposer, uploadFiles,
  } = useMemoComposerUploads({
    mountedRef, appendSnippet, newAttachmentIdsRef, attachmentIdsRef, setAttachmentIds,
    setAttachmentItems, attachmentItems, uploadKey, uploadingRef, uploadControllersRef,
    setUploadTasks, setText, saving, editing, removedAttachmentIdsRef, onCancel, preferences,
  })

  const submit = async (sealPassphrase?: string): Promise<void> => {
    setAttempted(true)
    setSaveError(null)
    if (saving || uploadingRef.current > 0 || transcribing || tooLarge || sealedTooLarge
      || isEmpty || conflictHere) return
    if (sealPassphrase && sealTooLarge) throw new Error(t('memos.cipher.too_large'))
    setSaving(true)
    const state = useMemos.getState()
    let saved: Memo | null
    let newSeal: MemoSeal | null = null
    try {
      if (memo) {
        let input: MemoPatchInput
        if (memo.encrypted) {
          if (!memoHasSession(memo.id)) {
            setSaving(false)
            const message = t('memos.cipher.session_locked')
            setSaveError(message)
            useUi.getState().toast({ title: message, tone: 'warning' })
            return
          }
          const contentCipher = await sealMemoBody(memo.id, text)
          input = {
            rev: revRef.current,
            encrypted: true,
            contentCipher,
            tags: scanMemoTags(text),
            attachmentIds: attachmentIdsRef.current,
          }
        } else {
          input = { rev: revRef.current, content: text }
          const changed = attachmentIdsRef.current.length !== initialAttachmentIdsRef.current.length
            || attachmentIdsRef.current.some((id, index) => id !== initialAttachmentIdsRef.current[index])
          if (changed) input.attachmentIds = [...attachmentIdsRef.current]
        }
        if (visibility !== memo.visibility) input.visibility = visibility
        if (space !== memo.spaceId) input.spaceId = space
        if (createdAt !== memo.createdAt) input.createdAt = createdAt
        if (updatedAt !== memo.updatedAt) input.updatedAt = updatedAt
        if (!sameLocation(location, memo.location)) input.location = location
        saved = await state.patch(memo.id, input)
      } else {
        const input: MemoCreateInput = {
          content: text,
          visibility,
          spaceId: space,
          location,
          createdAt,
          updatedAt,
        }
        if (attachmentIdsRef.current.length > 0) input.attachmentIds = attachmentIdsRef.current
        if (sealPassphrase) {
          newSeal = await createMemoSeal(sealPassphrase, text)
          input.content = ''
          input.encrypted = true
          input.contentCipher = newSeal.contentCipher
          input.tags = scanMemoTags(text)
        }
        saved = await state.create(input)
      }
    } catch (error) {
      setSaving(false)
      const message = memoErrorMessage(error)
      setSaveError(message)
      useUi.getState().toast({
        title: t('memos.composer.failed'),
        description: message,
        tone: 'danger',
      })
      if (sealPassphrase) throw error
      return
    }
    setSaving(false)
    if (!saved) {
      const current = useMemos.getState()
      if (!(current.conflict && current.conflict.memoId === memo?.id)) {
        const message = current.mutationError ?? t('memos.composer.failed')
        setSaveError(message)
        useUi.getState().toast({
          title: t('memos.composer.failed'),
          description: message,
          tone: 'danger',
        })
        if (sealPassphrase) throw new Error(message)
      }
      return
    }
    revRef.current = saved.rev
    newAttachmentIdsRef.current.clear()
    if (editing && removedAttachmentIdsRef.current.length > 0) {
      const removed = removedAttachmentIdsRef.current
      removedAttachmentIdsRef.current = []
      await Promise.all(removed.map(async (id) => {
        try {
          await memosApi.attachments.delete(id)
        } catch (error) {
          useUi.getState().toast({
            title: t('memos.composer.attachment_cleanup_failed'),
            description: memoErrorMessage(error),
            tone: 'warning',
          })
        }
      }))
    }
    initialAttachmentIdsRef.current = saved.attachments.map((attachment) => attachment.id)
    attachmentIdsRef.current = [...initialAttachmentIdsRef.current]
    setAttachmentIds([...initialAttachmentIdsRef.current])
    setAttachmentItems(saved.attachments)
    if (memo?.encrypted) useMemoLock.getState().lock(memo.id)
    if (newSeal && sealPassphrase) {
      useMemoLock.getState().rememberMemoSession(saved.id, newSeal.session, sealPassphrase)
    }
    useUi.getState().toast({
      title: t(editing ? 'memos.composer.saved' : 'memos.composer.created'),
      tone: 'success',
    })
    if (!editing) {
      clearDraft()
      setText('')
      attachmentIdsRef.current = []
      initialAttachmentIdsRef.current = []
      setAttachmentIds([])
      setAttachmentItems([])
      setUploadTasks([])
      const now = Math.floor(Date.now() / 1000)
      setCreatedAt(now)
      setUpdatedAt(now)
      setUpdatedAtEdited(false)
      setLocation(null)
      setAttempted(false)
      setShowPreview(false)
      setSealOpen(false)
    }
    onSaved?.(saved)
  }

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    void submit()
  }

  const reloadConflict = (): void => {
    if (!conflictHere?.memo) return
    // A sealed memo's conflict row has no plaintext to load; the reader's draft stays in the editor,
    // and only the revision and the other fields move forward.
    if (!memo?.encrypted) setText(conflictHere.memo.content)
    setVisibility(conflictHere.memo.visibility)
    setSpace(conflictHere.memo.spaceId)
    setCreatedAt(conflictHere.memo.createdAt)
    setUpdatedAt(conflictHere.memo.updatedAt)
    setUpdatedAtEdited(false)
    setLocation(conflictHere.memo.location)
    revRef.current = conflictHere.memo.rev
    clearConflict()
  }

  const keepLocalConflict = (): void => {
    if (conflictHere?.memo) revRef.current = conflictHere.memo.rev
    clearConflict()
  }

  const form = (
    <form
      onSubmit={onSubmit}
      className={cn(
        'rounded-[var(--r-lg)] border bg-[var(--bg-surface)] p-2.5 shadow-[var(--shadow-sm)]',
        dragActive ? 'border-[var(--accent)]' : 'border-[var(--border-subtle)]',
      )}
      data-memo-composer=""
    >
      {showPreview ? (
        <div className="min-h-24 rounded-[var(--r-sm)] bg-[var(--bg-inset)] px-2 py-1.5">
          {text.trim() ? (
            <MemoBody content={text} className="text-[length:var(--text-12-5)]" />
          ) : (
            <p className="text-[length:var(--text-12)] text-[var(--text-quaternary)]">
              {t('memos.composer.preview_empty')}
            </p>
          )}
        </div>
      ) : (
        <MemoEditor
          ref={editorRef}
          getTags={() => memoTagCounts(useMemos.getState().items)}
          value={text}
          label={t(editing ? 'memos.composer.edit_label' : 'memos.composer.label')}
          placeholder={t('memos.composer.placeholder')}
          onChange={setText}
          onSubmit={() => void submit()}
          onFiles={(files) => void uploadFiles(files)}
          onDragActiveChange={setDragActive}
          autoFocus={focusMode || editing}
          disabled={saving}
        />
      )}
      {recorder.status !== 'idle' || transcribing ? (
        <div
          role="status"
          aria-live="polite"
          className="mt-1.5 flex min-w-0 items-center gap-1.5 text-[length:var(--text-11)] text-[var(--text-tertiary)]"
        >
          {recorder.status === 'recording' ? (
            <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-[var(--danger)]" />
          ) : (
            <Spinner size={12} />
          )}
          <span className="min-w-0 truncate">
            {recorder.status === 'starting'
              ? t('memos.composer.voice_requesting')
              : recorder.status === 'stopping'
                ? t('memos.composer.voice_stopping')
                : recorder.status === 'recording'
                  ? t('memos.composer.voice_recording')
                  : t('memos.composer.voice_transcribing')}
          </span>
          {recorder.status === 'recording' ? (
            <time
              aria-hidden="true"
              className="shrink-0 tabular-nums text-[var(--text-quaternary)]"
            >
              {formatMediaDuration(recorder.seconds)}
            </time>
          ) : null}
        </div>
      ) : null}
      <MemoComposerAttachments
        attachmentItems={attachmentItems}
        uploadTasks={uploadTasks}
        onMoveAttachment={moveAttachment}
        onRemoveAttachment={removeAttachment}
        onRetryUpload={retryUpload}
        onCancelUpload={cancelUpload}
      />
      {conflictHere ? (
        <div role="alert" className="mt-2 rounded-[var(--r-sm)] bg-[var(--danger-soft)] px-2 py-1.5">
          <p className="text-[length:var(--text-11-5)] leading-relaxed text-[var(--danger)]">
            {t('memos.composer.conflict')}
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            {conflictHere.memo ? (
              <Button size="sm" variant="ghost" className="h-7 px-1.5" onClick={reloadConflict}>
                {t('memos.composer.reload')}
              </Button>
            ) : null}
            <Button size="sm" variant="ghost" className="h-7 px-1.5" onClick={keepLocalConflict}>
              {t(conflictHere.memo ? 'memos.composer.keep_local' : 'memos.composer.dismiss')}
            </Button>
          </div>
        </div>
      ) : null}
      {saveError ? (
        <p role="alert" className="mt-2 text-[length:var(--text-11-5)] leading-relaxed text-[var(--danger)]">
          {saveError}
        </p>
      ) : null}
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <Select
          aria-label={t('memos.composer.visibility')}
          value={visibility}
          onChange={(event) => {
            visibilityEditedRef.current = true
            const next = MEMO_VISIBILITIES.find((value) => value === event.target.value)
            if (next) setVisibility(next)
          }}
          className="h-11 w-24 text-[length:var(--text-11-5)] md:h-7"
        >
          {MEMO_VISIBILITIES.map((value) => (
            <option key={value} value={value}>{t(VISIBILITY_KEYS[value])}</option>
          ))}
        </Select>
        <Select
          aria-label={t('memos.composer.space')}
          value={space ?? ''}
          onChange={(event) => setSpace(event.target.value || null)}
          className="h-11 w-28 text-[length:var(--text-11-5)] md:h-7"
        >
          <option value="">{t('memos.composer.space_none')}</option>
          {spaces.status === 'error' ? (
            <option value="__unavailable" disabled>{t('memos.composer.spaces_unavailable')}</option>
          ) : null}
          {(spaces.data ?? []).map((item) => (
            <option key={item.id} value={item.id}>{item.title}</option>
          ))}
          {space && !(spaces.data ?? []).some((item) => item.id === space) ? (
            <option value={space}>{t('memos.composer.space_unknown')}</option>
          ) : null}
        </Select>
        <span className="inline-flex min-w-0 items-center gap-1 text-[length:var(--text-11)] text-[var(--text-quaternary)]">
          <time dateTime={new Date(createdAt * 1000).toISOString()} className="truncate">
            {fullTime(createdAt * 1000)}
          </time>
          <TooltipIconButton
            label={t('memos.composer.edit_time')}
            size="xs"
            active={timeOpen}
            onClick={() => setTimeOpen((value) => !value)}
          >
            <CalendarClock size={12} />
          </TooltipIconButton>
        </span>
        {timeOpen ? (
          <div className="flex w-full min-w-0 flex-col gap-1 sm:w-auto">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <span className="w-full shrink-0 text-[length:var(--text-11)] text-[var(--text-quaternary)] sm:w-20">
                {t('memos.composer.created_at')}
              </span>
              <DatePicker
                label={t('memos.composer.created_at')}
                value={createdDateValue}
                onChange={setCreatedDate}
                className="min-w-0 flex-1 sm:flex-none sm:w-36"
              />
              <span className="block w-24 shrink-0">
                <TimeField
                  label={t('memos.composer.created_at')}
                  value={createdTimeValue}
                  onChange={setCreatedTime}
                />
              </span>
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <span className="w-full shrink-0 text-[length:var(--text-11)] text-[var(--text-quaternary)] sm:w-20">
                {t('memos.composer.updated_at')}
              </span>
              <DatePicker
                label={t('memos.composer.updated_at')}
                value={updatedDateValue}
                onChange={setUpdatedDate}
                className="min-w-0 flex-1 sm:flex-none sm:w-36"
              />
              <span className="block w-24">
                <TimeField
                  label={t('memos.composer.updated_at')}
                  value={updatedTimeValue}
                  onChange={setUpdatedTime}
                />
              </span>
            </div>
          </div>
        ) : null}
        <div
          data-memo-composer-actions=""
          className="ml-auto flex w-full min-w-0 flex-wrap items-center justify-end gap-0.5 sm:w-auto sm:flex-nowrap"
        >
          <TooltipIconButton
            label={t(
              recorder.status === 'recording' || recorder.status === 'stopping'
                ? 'memos.composer.voice_stop'
                : 'memos.composer.voice_record',
            )}
            disabledHint={t('memos.composer.voice_unavailable')}
            size="sm"
            active={recorder.status === 'recording' || recorder.status === 'stopping'}
            disabled={saving
              || uploadPending
              || transcribing
              || recorder.status === 'starting'
              || recorder.status === 'stopping'}
            onClick={() => void toggleRecording()}
          >
            {recorder.status === 'recording' || recorder.status === 'stopping'
              ? <Square size={13} />
              : <Mic size={14} />}
          </TooltipIconButton>
          <TooltipIconButton
            label={t('memos.composer.location')}
            size="sm"
            active={Boolean(location)}
            onClick={() => setLocationOpen(true)}
          >
            <MapPin size={14} />
          </TooltipIconButton>
          <TooltipIconButton
            label={t('memos.composer.attach')}
            disabledHint={t('memos.composer.save_first')}
            size="sm"
            disabled={saving}
            onClick={() => fileInputRef.current?.click()}
          >
            <Paperclip size={14} />
          </TooltipIconButton>
          <TooltipIconButton
            label={t(showPreview ? 'memos.composer.hide_preview' : 'memos.composer.show_preview')}
            size="sm"
            active={showPreview}
            onClick={() => setShowPreview((value) => !value)}
          >
            {showPreview ? <EyeOff size={14} /> : <Eye size={14} />}
          </TooltipIconButton>
          <TooltipIconButton
            label={t(focusMode ? 'memos.composer.exit_focus' : 'memos.composer.focus')}
            size="sm"
            active={focusMode}
            onClick={() => setFocusMode((value) => !value)}
          >
            {focusMode ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </TooltipIconButton>
          {!editing ? (
            <TooltipIconButton
              label={t('memos.cipher.seal')}
              disabledHint={sealTooLarge ? t('memos.cipher.too_large') : undefined}
              size="sm"
              active={sealOpen}
              disabled={sealDisabled}
              onClick={() => setSealOpen(true)}
            >
              <Lock size={14} />
            </TooltipIconButton>
          ) : null}
          {onCancel ? (
            <Button size="sm" variant="ghost" className="h-11 md:h-7" disabled={saving} onClick={cancelComposer}>
              {t('memos.composer.cancel')}
            </Button>
          ) : null}
          <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-[var(--border-subtle)]" />
          <Button
            type="submit"
            size="sm"
            variant="primary"
            className="h-11 md:h-7"
            loading={saving}
            disabled={saveDisabled}
            aria-describedby={disabledReason ? reasonId : undefined}
          >
            {saving ? t('memos.composer.saving') : t('memos.composer.save')}
          </Button>
        </div>
      </div>
      {location ? (
        <div className="mt-1 flex min-w-0 items-center gap-1 text-[length:var(--text-11)] text-[var(--text-quaternary)]">
          <MapPin size={11} aria-hidden="true" />
          <span className="min-w-0 truncate">{memoPlaceLabel(location)}</span>
          <TooltipIconButton label={t('memos.composer.location_clear')} size="xs" onClick={() => setLocation(null)}>
            <X size={11} />
          </TooltipIconButton>
        </div>
      ) : null}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        tabIndex={-1}
        aria-hidden="true"
        className="sr-only"
        onChange={(event) => {
          const files = Array.from(event.target.files ?? [])
          event.target.value = ''
          void uploadFiles(files)
        }}
      />
      {disabledReason ? (
        <p id={reasonId} className="mt-1 text-[length:var(--text-11)] text-[var(--text-quaternary)]">
          {disabledReason}
        </p>
      ) : (
        <p className="mt-1 hidden text-[length:var(--text-11)] text-[var(--text-quaternary)] sm:block">
          {t('memos.composer.hint')}
        </p>
      )}
    </form>
  )

  const locationPicker = locationOpen ? (
    <LocationPicker
      value={location}
      onChange={setLocation}
      onClose={() => setLocationOpen(false)}
      enableReverseGeocode={preferences.enableReverseGeocoding}
    />
  ) : null

  const sealDialog = !editing ? (
    <MemoPassphraseDialog
      open={sealOpen}
      mode="seal"
      onClose={() => setSealOpen(false)}
      onSubmit={(value) => submit(value)}
    />
  ) : null

  if (focusMode) {
    return (
      <Modal
        open
        onClose={() => setFocusMode(false)}
        title={t(editing ? 'memos.composer.edit_label' : 'memos.composer.label')}
        description={t('memos.composer.hint')}
        width={720}
      >
        {form}
        {locationPicker}
        {sealDialog}
      </Modal>
    )
  }
  return <>{form}{locationPicker}{sealDialog}</>
}
