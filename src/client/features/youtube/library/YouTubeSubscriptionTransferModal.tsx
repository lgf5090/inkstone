import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { Download, Upload } from 'lucide-react'
import type { MessageKey } from '@shared/locales/en-US'
import { t } from '../../../lib/i18n'
import { Button } from '../../../components/primitives'
import { Field } from '../../../components/form'
import { Modal } from '../../../components/overlay'
import { downloadTextFile } from '../../../lib/export-note'
import { useUi } from '../../../store/ui'
import {
  exportYouTubeOpml,
  MAX_TRANSFER_CHANNELS,
  previewYouTubeSubscriptionTransfer,
  summarizeYouTubeSubscriptionTransferImport,
  TRANSFER_PREVIEW_LIMIT,
  validateYouTubeSubscriptionTransferFile,
  YOUTUBE_CHANNEL_IMPORT_UNITS,
  YOUTUBE_LIBRARY_CHANNEL_LIMIT,
  YOUTUBE_SUBSCRIPTION_TRANSFER_ACCEPT,
  YOUTUBE_SUBSCRIPTION_TRANSFER_MAX_BYTES,
  type YouTubeSubscriptionTransferChannel,
  type YouTubeSubscriptionTransferFormat,
  type YouTubeSubscriptionTransferImportOutcome,
  type YouTubeSubscriptionTransferImportResult,
  type YouTubeSubscriptionTransferIssueReason,
  type YouTubeSubscriptionTransferPreview,
} from './subscription-transfer'

export interface YouTubeSubscriptionTransferModalProps {
  open: boolean
  onClose: () => void
  channels: readonly YouTubeSubscriptionTransferChannel[]
  existingChannelIds?: ReadonlySet<string>
  remainingChannelSlots?: number
  onImport: (
    channels: readonly YouTubeSubscriptionTransferChannel[],
    onProgress?: (completed: number, total: number) => void,
  ) => Promise<readonly YouTubeSubscriptionTransferImportOutcome[]>
}

interface Selection {
  fileName: string
  format: YouTubeSubscriptionTransferFormat
  text: string
}

const ISSUE_LABELS: Record<YouTubeSubscriptionTransferIssueReason, MessageKey> = {
  empty_file: 'youtube.transfer.issue_empty_file',
  invalid_document: 'youtube.transfer.issue_invalid_document',
  missing_channel_id_column: 'youtube.transfer.issue_missing_channel_id_column',
  invalid_feed_url: 'youtube.transfer.issue_invalid_feed_url',
  not_youtube_feed: 'youtube.transfer.issue_not_youtube_feed',
  invalid_channel_id: 'youtube.transfer.issue_invalid_channel_id',
  invalid_channel_url: 'youtube.transfer.issue_invalid_channel_url',
  duplicate: 'youtube.transfer.issue_duplicate',
  already_subscribed: 'youtube.transfer.issue_already_subscribed',
  empty_row: 'youtube.transfer.issue_empty_row',
  too_many_channels: 'youtube.transfer.issue_too_many_channels',
}

const FILE_ERRORS: Record<'unsupported_type' | 'too_large' | 'empty_file' | 'invalid_size' | 'read_failed', MessageKey> = {
  unsupported_type: 'youtube.transfer.file_unsupported_type',
  too_large: 'youtube.transfer.file_too_large',
  empty_file: 'youtube.transfer.file_empty_file',
  invalid_size: 'youtube.transfer.file_invalid_size',
  read_failed: 'youtube.transfer.file_read_failed',
}

export function YouTubeSubscriptionTransferModal({
  open,
  onClose,
  channels,
  existingChannelIds,
  remainingChannelSlots,
  onImport,
}: YouTubeSubscriptionTransferModalProps): ReactElement {
  const toast = useUi((state) => state.toast)
  const inputRef = useRef<HTMLInputElement>(null)
  const generationRef = useRef(0)
  const [selection, setSelection] = useState<Selection | null>(null)
  const [reading, setReading] = useState(false)
  const [importing, setImporting] = useState(false)
  const [progress, setProgress] = useState<{ completed: number; total: number } | null>(null)
  const [fileError, setFileError] = useState<string | null>(null)
  const [result, setResult] = useState<YouTubeSubscriptionTransferImportResult | null>(null)
  const remainingSlots = Math.max(
    0,
    remainingChannelSlots ?? YOUTUBE_LIBRARY_CHANNEL_LIMIT - (existingChannelIds?.size ?? 0),
  )
  const preview = useMemo(
    () => selection
      ? previewYouTubeSubscriptionTransfer(selection.format, selection.text, existingChannelIds)
      : null,
    [existingChannelIds, selection],
  )
  const overCapacity = preview ? Math.max(0, preview.channels.length - remainingSlots) : 0
  const busy = reading || importing

  useEffect(() => {
    if (open) return
    generationRef.current++
    setSelection(null)
    setReading(false)
    setImporting(false)
    setProgress(null)
    setFileError(null)
    setResult(null)
  }, [open])

  useEffect(() => () => { generationRef.current++ }, [])

  const close = (): void => {
    if (busy) return
    onClose()
  }

  const chooseFile = async (file: File | undefined): Promise<void> => {
    if (!file || busy) return
    const generation = ++generationRef.current
    setSelection(null)
    setResult(null)
    setFileError(null)
    const validation = validateYouTubeSubscriptionTransferFile(file)
    if (!validation.ok) {
      setFileError(t(FILE_ERRORS[validation.reason]))
      return
    }
    setReading(true)
    try {
      const text = await file.text()
      if (generation !== generationRef.current) return
      setSelection({ fileName: file.name, format: validation.format, text })
    }
    catch {
      if (generation === generationRef.current) setFileError(t(FILE_ERRORS.read_failed))
    }
    finally {
      if (generation === generationRef.current) setReading(false)
    }
  }

  const runImport = async (): Promise<void> => {
    if (!preview?.channels.length || importing || overCapacity > 0) return
    const generation = ++generationRef.current
    setImporting(true)
    setProgress({ completed: 0, total: preview.channels.length })
    setFileError(null)
    try {
      const outcomes = await onImport(preview.channels, (completed, total) => {
        if (generation === generationRef.current) setProgress({ completed, total })
      })
      if (generation !== generationRef.current) return
      const next = summarizeYouTubeSubscriptionTransferImport(preview, outcomes)
      setResult(next)
      const hasFailures = next.failed.length > 0
      toast({
        title: next.imported.length > 0
          ? t('youtube.transfer.toast_imported', { imported: next.imported.length, failed: next.failed.length })
          : t('youtube.transfer.toast_failed'),
        description: hasFailures ? t('youtube.transfer.toast_report') : undefined,
        tone: next.imported.length === 0 ? 'danger' : hasFailures ? 'warning' : 'success',
      })
    }
    catch (cause) {
      if (generation === generationRef.current) {
        toast({
          title: t('youtube.transfer.toast_failed'),
          description: cause instanceof Error ? cause.message : String(cause),
          tone: 'danger',
        })
      }
    }
    finally {
      if (generation === generationRef.current) {
        setImporting(false)
        setProgress(null)
      }
    }
  }

  const exportChannels = (): void => {
    if (!channels.length) return
    try {
      const xml = exportYouTubeOpml(channels)
      downloadTextFile(`youtube-subscriptions-${new Date().toISOString().slice(0, 10)}.opml`, xml, 'text/x-opml')
      toast({ title: t('youtube.transfer.toast_exported'), tone: 'success' })
    }
    catch (cause) {
      toast({
        title: t('youtube.transfer.toast_export_failed'),
        description: cause instanceof Error ? cause.message : String(cause),
        tone: 'danger',
      })
    }
  }

  return (
    <Modal
      open={open}
      onClose={close}
      title={t('youtube.transfer.title')}
      description={t('youtube.transfer.description')}
      width={680}
      dismissible={!busy}
      footer={(
        <>
          <Button variant="secondary" disabled={busy} onClick={close}>{t('common.close')}</Button>
          <Button
            variant="primary"
            loading={importing}
            disabled={!preview?.channels.length || Boolean(result) || overCapacity > 0}
            onClick={() => void runImport()}
          >
            {t('youtube.transfer.confirm')}
          </Button>
        </>
      )}
    >
      <div className="space-y-[var(--sp-4)]">
        <section aria-label={t('youtube.transfer.import_title')} className="space-y-[var(--sp-3)]">
          <div className="flex flex-wrap items-start justify-between gap-[var(--sp-3)]">
            <div className="min-w-0 flex-1">
              <h3 className="text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">{t('youtube.transfer.import_title')}</h3>
              <p className="mt-1 text-[length:var(--text-11-5)] leading-relaxed text-[var(--text-tertiary)]">
                {t('youtube.transfer.import_hint')}
              </p>
            </div>
            <Button
              size="sm"
              icon={<Download size={13} aria-hidden="true" />}
              disabled={!channels.length || busy}
              onClick={exportChannels}
            >
              {t('youtube.transfer.export')}
            </Button>
          </div>
          <Field
            label={t('youtube.transfer.file_label')}
            hint={t('youtube.transfer.file_hint', { mb: Math.floor(YOUTUBE_SUBSCRIPTION_TRANSFER_MAX_BYTES / (1024 * 1024)) })}
          >
            <div className="flex min-w-0 flex-wrap items-center gap-[var(--sp-2)]">
              <input
                ref={inputRef}
                hidden
                type="file"
                accept={YOUTUBE_SUBSCRIPTION_TRANSFER_ACCEPT}
                disabled={busy}
                onChange={(event) => {
                  void chooseFile(event.target.files?.[0])
                  event.target.value = ''
                }}
              />
              <Button
                size="sm"
                icon={<Upload size={13} aria-hidden="true" />}
                loading={reading}
                disabled={importing}
                onClick={() => inputRef.current?.click()}
              >
                {t('youtube.transfer.choose')}
              </Button>
              {selection && (
                <span className="min-w-0 truncate text-[length:var(--text-12)] text-[var(--text-secondary)]" title={selection.fileName}>
                  {selection.fileName}
                </span>
              )}
            </div>
          </Field>
          {fileError && <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{fileError}</p>}
        </section>

        {preview && (
          <PreviewReport
            preview={preview}
            fileName={selection?.fileName ?? ''}
            remainingSlots={remainingSlots}
            overCapacity={overCapacity}
            progress={importing ? progress : null}
          />
        )}
        {result && <ImportResultReport result={result} />}
      </div>
    </Modal>
  )
}

function PreviewReport({
  preview,
  fileName,
  remainingSlots,
  overCapacity,
  progress,
}: {
  preview: YouTubeSubscriptionTransferPreview
  fileName: string
  remainingSlots: number
  overCapacity: number
  progress: { completed: number; total: number } | null
}): ReactElement {
  const ignored = preview.issues.filter((issue) => issue.severity === 'ignored').length
  const errors = preview.issues.filter((issue) => issue.severity === 'error').length
  const warnings = preview.issues.filter((issue) => issue.severity === 'warning').length
  const visibleChannels = preview.channels.slice(0, TRANSFER_PREVIEW_LIMIT)
  const hiddenChannels = preview.channels.length - visibleChannels.length
  const units = preview.channels.length * YOUTUBE_CHANNEL_IMPORT_UNITS
  return (
    <section aria-label={t('youtube.transfer.preview')} className="space-y-[var(--sp-2)] border-t border-[var(--border-subtle)] pt-[var(--sp-3)]">
      <h3 className="text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">{t('youtube.transfer.preview')}</h3>
      <p role="status" className="text-[length:var(--text-11-5)] leading-relaxed text-[var(--text-secondary)]">
        {t('youtube.transfer.summary', { file: fileName, total: preview.total, imported: preview.channels.length, ignored, errors, warnings })}
      </p>
      {preview.channels.length > 0 && (
        <p className="text-[length:var(--text-11-5)] leading-relaxed text-[var(--text-tertiary)]">
          {t('youtube.transfer.cost_estimate', { units, count: preview.channels.length })}
        </p>
      )}
      {overCapacity > 0 && (
        <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">
          {t('youtube.transfer.capacity_exceeded', {
            imported: preview.channels.length,
            remaining: remainingSlots,
            over: overCapacity,
          })}
        </p>
      )}
      {progress && (
        <p role="status" className="text-[length:var(--text-11-5)] text-[var(--text-secondary)]">
          {t('youtube.transfer.import_progress', progress)}
        </p>
      )}
      {preview.channels.length > 0 && (
        <>
          <ul className="max-h-52 divide-y divide-[var(--border-subtle)] overflow-y-auto rounded-[var(--r-md)] border border-[var(--border-subtle)]">
            {visibleChannels.map((channel) => (
              <li key={channel.id} className="flex min-w-0 items-center gap-[var(--sp-2)] px-[var(--sp-3)] py-[var(--sp-2)]">
                <span className="min-w-0 flex-1 truncate text-[length:var(--text-12)] text-[var(--text-primary)]">{channel.title}</span>
                <span className="shrink-0 font-mono text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{channel.id}</span>
              </li>
            ))}
          </ul>
          {hiddenChannels > 0 && (
            <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
              {t('youtube.transfer.more_channels', { count: hiddenChannels, limit: TRANSFER_PREVIEW_LIMIT, max: MAX_TRANSFER_CHANNELS })}
            </p>
          )}
        </>
      )}
      <IssueList issues={preview.issues} />
    </section>
  )
}

function ImportResultReport({ result }: { result: YouTubeSubscriptionTransferImportResult }): ReactElement {
  return (
    <section aria-label={t('youtube.transfer.result')} className="space-y-[var(--sp-2)] border-t border-[var(--border-subtle)] pt-[var(--sp-3)]">
      <h3 className="text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">{t('youtube.transfer.result')}</h3>
      <p role="status" className="text-[length:var(--text-11-5)] text-[var(--text-secondary)]">
        {t('youtube.transfer.result_summary', { imported: result.imported.length, failed: result.failed.length })}
      </p>
      {result.imported.length > 0 && (
        <ul aria-label={t('youtube.transfer.imported')} className="space-y-1">
          {result.imported.map((channel) => (
            <li key={channel.id} className="text-[length:var(--text-11-5)] text-[var(--success)]">
              {t('youtube.transfer.imported_item', { title: channel.title, id: channel.id })}
            </li>
          ))}
        </ul>
      )}
      {result.failed.length > 0 && (
        <ul aria-label={t('youtube.transfer.failed')} className="space-y-1">
          {result.failed.map(({ channel, error }) => (
            <li key={channel.id} className="text-[length:var(--text-11-5)] text-[var(--danger)]">
              {t('youtube.transfer.failed_item', { title: channel.title, id: channel.id, error: error === 'missing_result' ? t('youtube.transfer.missing_result') : error })}
            </li>
          ))}
        </ul>
      )}
      <IssueList issues={result.issues} />
    </section>
  )
}

function IssueList({ issues }: { issues: YouTubeSubscriptionTransferPreview['issues'] }): ReactElement | null {
  if (!issues.length) return null
  const visible = issues.slice(0, TRANSFER_PREVIEW_LIMIT)
  const hidden = issues.length - visible.length
  return (
    <div>
      <h4 className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">{t('youtube.transfer.issues')}</h4>
      <ul className="mt-1 max-h-52 space-y-1 overflow-y-auto text-[length:var(--text-11)]">
        {visible.map((issue, index) => (
          <li
            key={`${issue.row ?? 'file'}:${issue.reason}:${index}`}
            className={issue.severity === 'error'
              ? 'text-[var(--danger)]'
              : issue.severity === 'warning'
                ? 'text-[var(--warning)]'
                : 'text-[var(--text-tertiary)]'}
          >
            {t('youtube.transfer.issue_row', { row: issue.row ?? '—', label: issue.label || issue.reference || t('youtube.transfer.file'), reason: t(ISSUE_LABELS[issue.reason]) })}
          </li>
        ))}
      </ul>
      {hidden > 0 && (
        <p className="mt-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
          {t('youtube.transfer.more_issues', { count: hidden })}
        </p>
      )}
    </div>
  )
}
