import type { ReactElement } from 'react'
import type { MusicMount, MusicTrack } from '@shared/music/model'
import { AlistPanel } from '../../components/AlistPanel'
import { musicText } from '../../components/labels'
import { CloudPane, ImportedTracks } from './CloudDriveParts'

export function AlistDrivePane({ mounts, tracks, filter, onChanged, onMovedTrack, onMatchesChange, onEditTrack, onRemoveTrack }: {
  mounts: MusicMount[]
  tracks: readonly MusicTrack[]
  filter: string
  onChanged: () => void
  onMovedTrack: (track: MusicTrack) => void
  onMatchesChange: (count: number) => void
  onEditTrack: (track: MusicTrack) => void
  onRemoveTrack: () => void
}): ReactElement {
  return (
    <div className="grid h-full min-h-0 grid-rows-2 gap-3 lg:grid-cols-2 lg:grid-rows-1" aria-label={musicText('music.cloud.source.alist')}>
      <CloudPane title={musicText('music.cloud.imported_tracks')} count={tracks.length}>
        <ImportedTracks
          heading={false}
          tracks={tracks}
          emptyTitle={filter
            ? musicText('music.cloud.no_match')
            : musicText('music.cloud.no_imported', { source: musicText('music.cloud.source.alist') })}
          emptyHint={filter
            ? musicText('music.cloud.no_match_hint')
            : musicText('music.cloud.no_imported_hint', { source: musicText('music.cloud.source.alist') })}
          onEditTrack={onEditTrack}
          onRemoveTrack={onRemoveTrack}
        />
      </CloudPane>
      <CloudPane title={musicText('music.cloud.all_files')}>
        <AlistPanel mounts={mounts} tracks={tracks} onChanged={onChanged} onMovedTrack={onMovedTrack} filter={filter} onMatchesChange={onMatchesChange} />
      </CloudPane>
    </div>
  )
}
