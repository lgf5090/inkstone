import type { ReactElement } from 'react'
import type { MusicPlaylist, MusicTrack } from '@shared/music/model'
import { Button } from '../../../components/primitives'
import { Modal } from '../../../components/overlay'
import { LyricExportDialog } from './LyricExportDialog'
import { musicText } from './labels'

export function SongRowDialogs({
  track,
  lyricOpen,
  onCloseLyric,
  playlistOpen,
  onClosePlaylist,
  playlists,
  onPickPlaylist,
}: {
  track: MusicTrack
  lyricOpen: boolean
  onCloseLyric: () => void
  playlistOpen: boolean
  onClosePlaylist: () => void
  playlists: readonly MusicPlaylist[]
  onPickPlaylist: (playlistId: string) => void
}): ReactElement {
  return (
    <>
      <LyricExportDialog track={track} open={lyricOpen} onClose={onCloseLyric} />
      <Modal
        open={playlistOpen}
        onClose={onClosePlaylist}
        title={musicText('music.song.add_to_playlist')}
        width={420}
      >
        {playlists.length === 0 ? (
          <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{musicText('music.song.playlist_empty')}</p>
        ) : (
          <div className="flex flex-col gap-1">
            {playlists.map((playlist) => (
              <Button key={playlist.id} variant="ghost" className="justify-start" onClick={() => onPickPlaylist(playlist.id)}>
                {playlist.name}
              </Button>
            ))}
          </div>
        )}
      </Modal>
    </>
  )
}
