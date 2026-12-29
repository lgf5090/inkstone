/** Shared labels, toast helpers and batch limits for the cloud drive page. */
import type { MusicDriveSkipReason } from '@shared/music/api'
import { navigateToAddress } from '../../../lib/app-history'
import { useUi } from '../../../store/ui'
import { musicPathFor } from '../music-address'
import { musicText, type MusicMessageKey } from '../components/labels'

export const LIBRARY_ADDRESS = musicPathFor({ kind: 'favorites' })
export const R2_DELETE_BATCH = 100

export function skipReasonKey(reason: MusicDriveSkipReason): MusicMessageKey {
  return `music.cloud.skip.${reason}`
}

export function batchSkipLabel(reason: string): string {
  if (reason === 'missing' || reason === 'referenced' || reason === 'failed') return musicText(`music.cloud.skip.${reason}`)
  if (reason === 'conflict') return musicText('music.cloud.move_skip.conflict')
  return musicText('music.cloud.move_skip.failed')
}

export function moveSkipLabel(reason: string): string {
  if (reason === 'missing' || reason === 'conflict' || reason === 'failed') return musicText(`music.cloud.move_skip.${reason}`)
  return musicText('music.cloud.move_skip.failed')
}

export function toastImported(count: number): void {
  useUi.getState().toast({
    title: musicText('music.cloud.imported', { count }),
    tone: 'success',
    action: {
      label: musicText('music.cloud.go_library'),
      run: () => navigateToAddress(LIBRARY_ADDRESS),
    },
  })
}
