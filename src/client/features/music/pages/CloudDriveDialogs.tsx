import type { ReactElement } from 'react'
import type { MusicTrack } from '@shared/music/model'
import { Button } from '../../../components/primitives'
import { Input } from '../../../components/form'
import { Modal } from '../../../components/overlay'
import { EditTrackDialog } from '../components/EditTrackDialog'
import { musicText } from '../components/labels'
import { BatchReportDialog, PlaylistPickerDialog, UploadPreflightDialog, type BatchReport } from '../components/CloudBatchDialogs'
import type { UploadConflictStrategy } from '../upload-preflight'

export function CloudDriveDialogs({
  editingTrack,
  onCloseEdit,
  onSavedEdit,
  preflight,
  existingNames,
  capacityRemainingBytes,
  onCancelPreflight,
  onConfirmPreflight,
  playlistKeys,
  onClosePlaylist,
  onConfirmPlaylist,
  batchReport,
  onCloseReport,
  webdavBatchMoveOpen,
  webdavBatchBusy,
  webdavBatchTarget,
  onWebdavBatchTargetChange,
  onCloseWebdavBatchMove,
  onMoveWebdavBatch,
}: {
  editingTrack: MusicTrack | null
  onCloseEdit: () => void
  onSavedEdit: () => void
  preflight: { files: File[]; kind: 'r2' | 'webdav'; initialDir: string } | null
  existingNames: string[]
  capacityRemainingBytes: number | null
  onCancelPreflight: () => void
  onConfirmPreflight: (files: File[], targetDir: string, strategy: UploadConflictStrategy, sidecars: readonly File[]) => void
  playlistKeys: string[] | null
  onClosePlaylist: () => void
  onConfirmPlaylist: (playlistId: string) => void | Promise<void>
  batchReport: BatchReport | null
  onCloseReport: () => void
  webdavBatchMoveOpen: boolean
  webdavBatchBusy: boolean
  webdavBatchTarget: string
  onWebdavBatchTargetChange: (value: string) => void
  onCloseWebdavBatchMove: () => void
  onMoveWebdavBatch: () => void
}): ReactElement {
  return (
    <>
      <EditTrackDialog
        track={editingTrack}
        open={editingTrack !== null}
        onClose={onCloseEdit}
        onSaved={onSavedEdit}
      />
      <UploadPreflightDialog
        open={preflight !== null}
        files={preflight?.files ?? []}
        existingNames={existingNames}
        capacityRemainingBytes={capacityRemainingBytes}
        initialTargetDir={preflight?.initialDir ?? ''}
        allowTargetDir
        onCancel={onCancelPreflight}
        onConfirm={onConfirmPreflight}
      />
      <PlaylistPickerDialog
        open={playlistKeys !== null}
        onClose={onClosePlaylist}
        onConfirm={async (playlistId) => { await onConfirmPlaylist(playlistId) }}
      />
      <BatchReportDialog report={batchReport} onClose={onCloseReport} />
      <Modal
        open={webdavBatchMoveOpen}
        onClose={() => { if (!webdavBatchBusy) onCloseWebdavBatchMove() }}
        title={musicText('music.cloud.move_to_folder')}
        footer={(
          <>
            <Button variant="ghost" size="sm" disabled={webdavBatchBusy} onClick={onCloseWebdavBatchMove}>{musicText('common.cancel')}</Button>
            <Button variant="primary" size="sm" loading={webdavBatchBusy} onClick={onMoveWebdavBatch}>{musicText('music.cloud.move_submit')}</Button>
          </>
        )}
      >
        <label className="flex flex-col gap-2 text-sm">
          {musicText('music.cloud.folder_path')}
          <Input value={webdavBatchTarget} maxLength={1024} onChange={(event) => onWebdavBatchTargetChange(event.target.value)} />
        </label>
      </Modal>
    </>
  )
}
