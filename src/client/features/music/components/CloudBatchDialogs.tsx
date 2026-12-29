import { useEffect, useMemo, useState, type ReactElement } from 'react'
import type { MusicPlaylist } from '@shared/music/model'
import { Button } from '../../../components/primitives'
import { Field, Input, Select } from '../../../components/form'
import { Modal } from '../../../components/overlay'
import { formatBytes } from '@shared/music/format'
import { MUSIC_DRIVE_UPLOAD_MAX_BYTES } from '@shared/music/api'
import { normalizeFolderPath } from '@shared/music/folder-path'
import { musicApi } from '../api'
import { musicText } from './labels'
import {
  planBatchUpload,
  summarizeSkippedReasons,
  type UploadConflictStrategy,
  type UploadPreflightReason,
  type UploadPreflightSkip,
} from '../upload-preflight'

export interface BatchReportItem {
  path: string
  reasonLabel: string
}

export interface BatchReport {
  title: string
  succeeded: number
  failed?: number
  items: BatchReportItem[]
}

/** Shows partial results after batch actions so skipped or failed rows never disappear silently. */
export function BatchReportDialog({ report, onClose }: {
  report: BatchReport | null
  onClose: () => void
}): ReactElement {
  return (
    <Modal
      open={report !== null}
      onClose={onClose}
      title={report?.title ?? musicText('music.cloud.batch_report_title')}
      footer={<Button variant="secondary" onClick={onClose}>{musicText('common.close')}</Button>}
    >
      <div className="space-y-3 text-sm">
        <p aria-live="polite">
          {musicText('music.cloud.batch_succeeded', { count: report?.succeeded ?? 0 })}
          {typeof report?.failed === 'number' && report.failed > 0 ? ` · ${musicText('music.cloud.batch_failed', { count: report.failed })}` : ''}
          {report?.items.length ? ` · ${musicText('music.cloud.batch_skipped', { count: report.items.length })}` : ''}
        </p>
        {report?.items.length ? (
          <ul className="max-h-72 overflow-y-auto rounded-md border border-[var(--border-subtle)] divide-y divide-[var(--border-subtle)]">
            {report.items.map((item, index) => (
              <li key={`${item.path}-${index}`} className="px-3 py-2">
                <p className="break-all font-medium text-[var(--text-primary)]">{item.path}</p>
                <p className="text-xs text-[var(--text-secondary)]">{item.reasonLabel}</p>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </Modal>
  )
}

export function preflightReasonText(reason: UploadPreflightReason): string {
  return musicText(`music.cloud.skip_reason.${reason}`)
}

export function UploadPreflightDialog({ open, files, existingNames, capacityRemainingBytes, initialTargetDir = '', allowTargetDir = false, maxFileBytes = MUSIC_DRIVE_UPLOAD_MAX_BYTES, onCancel, onConfirm }: {
  open: boolean
  files: readonly File[]
  existingNames: readonly string[]
  capacityRemainingBytes?: number | null
  initialTargetDir?: string
  allowTargetDir?: boolean
  maxFileBytes?: number
  onCancel: () => void
  onConfirm: (files: File[], targetDir: string, strategy: UploadConflictStrategy, sidecars: readonly File[]) => void
}): ReactElement {
  const [strategy, setStrategy] = useState<UploadConflictStrategy>('rename')
  const [targetDir, setTargetDir] = useState(initialTargetDir)
  useEffect(() => {
    if (open) {
      setStrategy('rename')
      setTargetDir(initialTargetDir)
    }
  }, [open, initialTargetDir])

  const plan = useMemo(() => planBatchUpload({
    files,
    maxFileBytes,
    existingNames,
    conflictStrategy: strategy,
    capacityRemainingBytes: capacityRemainingBytes ?? null,
  }), [files, maxFileBytes, existingNames, strategy, capacityRemainingBytes])

  const reasonCounts = summarizeSkippedReasons(plan.skipped)
  const skipGroups = Object.entries(reasonCounts).filter((entry): entry is [UploadPreflightReason, number] => typeof entry[1] === 'number')
  const normalizedTargetDir = allowTargetDir ? normalizeFolderPath(targetDir, true) : targetDir.trim()
  const targetDirInvalid = normalizedTargetDir === null
  const sidecarOnly = plan.accepted.length === 0 && plan.sidecars.files.length > 0

  return (
    <Modal
      open={open}
      onClose={onCancel}
      title={musicText('music.cloud.preflight_title')}
      footer={(
        <>
          <Button variant="secondary" onClick={onCancel}>{musicText('music.common.cancel')}</Button>
          <Button
            disabled={plan.accepted.length === 0 || targetDirInvalid}
            onClick={() => onConfirm(plan.accepted, normalizedTargetDir ?? targetDir.trim(), strategy, plan.sidecars.files)}
          >
            {musicText('music.cloud.preflight_confirm', { count: plan.accepted.length })}
          </Button>
        </>
      )}
    >
      <div className="space-y-4 text-sm">
        <p>
          {musicText('music.cloud.preflight_summary', { count: plan.accepted.length, size: formatBytes(plan.totalBytes) })}
        </p>
        <p className="text-xs text-[var(--text-tertiary)]">{musicText('music.cloud.preflight_upload_hint')}</p>
        {sidecarOnly ? (
          <p role="alert" className="rounded-[var(--r-md)] border border-[var(--warning)]/30 bg-[var(--warning)]/8 px-3 py-2 text-xs text-[var(--warning)]">
            {musicText('music.cloud.preflight_sidecar_only')}
          </p>
        ) : null}
        {plan.sidecars.files.length > 0 ? (
          <p className="text-xs text-[var(--text-secondary)]">
            {musicText('music.cloud.preflight_sidecars', { count: plan.sidecars.files.length })}
          </p>
        ) : null}
        {typeof capacityRemainingBytes === 'number' ? (
          <p className="text-xs text-[var(--text-secondary)]">
            {musicText('music.cloud.preflight_quota_hint', { quota: formatBytes(capacityRemainingBytes), size: formatBytes(plan.totalBytes) })}
          </p>
        ) : null}
        {allowTargetDir ? (
          <Field
            label={musicText('music.cloud.preflight_target_dir')}
            error={targetDirInvalid ? musicText('music.upload.target_dir_invalid') : undefined}
          >
            <Input
              value={targetDir}
              invalid={targetDirInvalid}
              onChange={(event) => setTargetDir(event.target.value)}
              placeholder={musicText('music.cloud.r2_root')}
            />
          </Field>
        ) : null}
        <fieldset className="space-y-2">
          <legend className="text-xs font-medium text-[var(--text-secondary)]">{musicText('music.cloud.preflight_conflict')}</legend>
          <label className="flex items-center gap-2 min-h-9">
            <input type="radio" name="upload-conflict-strategy" checked={strategy === 'rename'} onChange={() => setStrategy('rename')} />
            <span>{musicText('music.cloud.preflight_conflict_rename')}</span>
          </label>
          <label className="flex items-center gap-2 min-h-9">
            <input type="radio" name="upload-conflict-strategy" checked={strategy === 'skip'} onChange={() => setStrategy('skip')} />
            <span>{musicText('music.cloud.preflight_conflict_skip')}</span>
          </label>
        </fieldset>
        {plan.conflictsRenamed > 0 ? (
          <p className="text-xs text-[var(--text-secondary)]">{musicText('music.cloud.preflight_renamed', { count: plan.conflictsRenamed })}</p>
        ) : null}
        {plan.skipped.length > 0 ? (
          <div className="space-y-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-raised)] p-3" role="status">
            <p className="font-medium">{musicText('music.cloud.preflight_skipped', { count: plan.skipped.length })}</p>
            <ul className="flex flex-wrap gap-2">
              {skipGroups.map(([reason, count]) => (
                <li key={reason} className="rounded bg-[var(--bg-surface)] px-2 py-1 text-xs">
                  {preflightReasonText(reason)}: {count}
                </li>
              ))}
            </ul>
            <details className="text-xs">
              <summary className="cursor-pointer min-h-9 flex items-center">{musicText('music.cloud.preflight_detail_toggle')}</summary>
              <ul className="max-h-44 overflow-y-auto space-y-1 pt-2">
                {plan.skipped.map((item: UploadPreflightSkip, index) => (
                  <li key={`${item.name}-${index}`} className="break-all">
                    {item.name} — {preflightReasonText(item.reason)}
                  </li>
                ))}
              </ul>
            </details>
          </div>
        ) : null}
      </div>
    </Modal>
  )
}

export function PlaylistPickerDialog({ open, onClose, onConfirm }: {
  open: boolean
  onClose: () => void
  onConfirm: (playlistId: string) => Promise<void>
}): ReactElement {
  const [playlists, setPlaylists] = useState<MusicPlaylist[]>([])
  const [playlistId, setPlaylistId] = useState('')
  const [newName, setNewName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setNewName('')
    setError(null)
    let cancelled = false
    void musicApi.playlists().then((answer) => {
      if (cancelled) return
      setPlaylists(answer.items)
      setPlaylistId(answer.items[0]?.id ?? '')
    }).catch((reason: unknown) => {
      if (!cancelled) setError(reason instanceof Error ? reason.message : String(reason))
    })
    return () => { cancelled = true }
  }, [open])

  const submit = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      let id = playlistId
      if (newName.trim()) {
        const created = await musicApi.createPlaylist(newName.trim())
        id = created.id
      }
      if (!id) throw new Error(musicText('music.cloud.add_to_playlist_choose'))
      await onConfirm(id)
      onClose()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={musicText('music.cloud.add_to_playlist')}
      footer={(
        <>
          <Button variant="ghost" size="sm" disabled={busy} onClick={onClose}>{musicText('common.cancel')}</Button>
          <Button variant="primary" size="sm" loading={busy} disabled={!newName.trim() && !playlistId} onClick={() => { void submit() }}>{musicText('music.cloud.add_to_playlist')}</Button>
        </>
      )}
    >
      <div className="space-y-3 text-sm">
        {playlists.length > 0 ? (
          <label className="block space-y-1">
            <span className="text-xs text-[var(--text-secondary)]">{musicText('music.cloud.add_to_playlist_choose')}</span>
            <Select value={playlistId} onChange={(event) => setPlaylistId(event.target.value)} className="w-full">
              {playlists.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </Select>
          </label>
        ) : null}
        <label className="block space-y-1">
          <span className="text-xs text-[var(--text-secondary)]">{musicText('music.cloud.preflight_new_playlist')}</span>
          <Input value={newName} onChange={(event) => setNewName(event.target.value)} maxLength={120} />
        </label>
        {error ? <p role="alert" className="text-xs text-[var(--danger)]">{error}</p> : null}
      </div>
    </Modal>
  )
}