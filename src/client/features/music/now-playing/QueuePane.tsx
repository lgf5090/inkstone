/**
 * The queue pane of Now Playing, shared with the full-screen layer.
 *
 * The rows are the player's own tracks rather than a second queue store: pressing one moves the same
 * queue the bar walks, and the active row is marked with `aria-current`.
 */
import type { ReactElement } from 'react'
import { ListMusic } from 'lucide-react'
import { musicText } from '../components/labels'
import { VirtualQueue } from '../components/VirtualQueue'
import { useMusicPlayer } from '../store/player'

export function QueuePane(): ReactElement {
  const queue = useMusicPlayer((state) => state.queue)
  const playTrack = useMusicPlayer((state) => state.playTrack)
  if (queue.tracks.length === 0) {
    return (
      <div className="music-np__pane-body music-np__empty">
        <ListMusic size={24} aria-hidden="true" />
        <p>{musicText('music.queue.empty')}</p>
      </div>
    )
  }
  return (
    <VirtualQueue
      tracks={queue.tracks}
      currentIndex={queue.index}
      onPlay={(track) => { void playTrack(track) }}
      className="music-np__pane-body music-np__queue"
    />
  )
}
