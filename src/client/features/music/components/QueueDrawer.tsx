/**
 * The playback queue, in the shared right-hand drawer.
 *
 * Rows keep the drawer's own shape rather than reusing `SongRow`: this list is about position, so it
 * carries move and remove controls that a library row does not, and it has no favourite or overflow
 * menu to offer. The current row is tinted with the accent wash and its title switches to the accent
 * text colour, the same "current" signal the rows use.
 *
 * Reordering writes the queue through the store's public state. It deliberately does not call
 * `setQueue`: that builds a new queue and stops the audio element, while a move only changes slots.
 * The current track keeps sounding, its index is recomputed by id, and the snapshot written on
 * `pagehide` persists the new order.
 */
import { useState, type FormEvent, type ReactElement } from 'react'
import { ChevronDown, ChevronUp, ListMusic, Save, X } from 'lucide-react'
import type { MusicTrack } from '@shared/music/model'
import { Button, IconButton } from '../../../components/primitives'
import { Input } from '../../../components/form'
import { Drawer } from '../../../components/overlay'
import { Z_INDEX } from '../../../lib/z-index'
import { Empty } from '../../../components/feedback'
import { navigateToAddress } from '../../../lib/app-history'
import { useUi } from '../../../store/ui'
import { musicApi } from '../api'
import { useMusicPlayer } from '../store/player'
import { useMusicUi } from '../store/ui'
import { musicText } from './labels'
import { VirtualQueue } from './VirtualQueue'

/** Swap one entry with its neighbour, keeping every other position. */
function moveWithin(list: readonly MusicTrack[], trackId: string, offset: number): MusicTrack[] {
  const from = list.findIndex((track) => track.id === trackId)
  const to = from + offset
  if (from < 0 || to < 0 || to >= list.length) return [...list]
  const next = [...list]
  const [moved] = next.splice(from, 1)
  if (!moved) return next
  next.splice(to, 0, moved)
  return next
}

function moveQueueTrack(trackId: string, offset: number): void {
  const state = useMusicPlayer.getState()
  const { tracks, original, index } = state.queue
  const from = tracks.findIndex((track) => track.id === trackId)
  const to = from + offset
  if (from < 0 || to < 0 || to >= tracks.length) return
  const currentId = tracks[index]?.id
  const nextTracks = moveWithin(tracks, trackId, offset)
  const nextIndex = currentId ? nextTracks.findIndex((track) => track.id === currentId) : 0
  useMusicPlayer.setState({
    queue: {
      ...state.queue,
      tracks: nextTracks,
      index: nextIndex < 0 ? 0 : nextIndex,
      // Shuffle keeps the pre-shuffle order beside the walking order; both have to agree on the move.
      original: original ? moveWithin(original, trackId, offset) : null,
    },
  })
}

export function QueueDrawer(): ReactElement {
  const open = useMusicUi((state) => state.queueOpen)
  const setQueueOpen = useMusicUi((state) => state.setQueueOpen)
  const queue = useMusicPlayer((state) => state.queue)
  const playTrack = useMusicPlayer((state) => state.playTrack)
  const removeFromQueue = useMusicPlayer((state) => state.removeFromQueue)
  const [saving, setSaving] = useState(false)
  const [saveOpen, setSaveOpen] = useState(false)
  const [name, setName] = useState('')

  const close = (): void => setQueueOpen(false)
  const discover = (): void => {
    setQueueOpen(false)
    navigateToAddress('/music')
  }
  const savePlaylist = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const trimmed = name.trim()
    if (!trimmed || saving) return
    setSaving(true)
    try {
      const playlist = await musicApi.createPlaylist(trimmed)
      const seen = new Set<string>()
      const unique = queue.tracks.filter((track) => {
        const key = `${track.provider}:${track.providerId}`
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })
      await musicApi.addPlaylistItems(playlist.id, unique)
      useUi.getState().toast({ title: musicText('music.queue.save_playlist_done'), tone: 'success' })
      setSaveOpen(false)
      setName('')
    } catch {
      useUi.getState().toast({ title: musicText('music.queue.save_playlist_failed'), tone: 'danger' })
    } finally {
      setSaving(false)
    }
  }

  return (
    <Drawer
      open={open}
      onClose={close}
      side="right"
      width={320}
      title={musicText('music.queue.title')}
      zIndex={Z_INDEX.workspace}
      bodyClassName="music-queue-drawer__body"
    >
      {queue.tracks.length === 0 ? (
        <Empty
          art="notes"
          compact
          title={musicText('music.queue.empty')}
          description={musicText('music.queue.empty_hint')}
          action={
            <Button variant="secondary" size="sm" onClick={discover}>
              {musicText('music.queue.discover')}
            </Button>
          }
        />
      ) : (
        <VirtualQueue
          tracks={queue.tracks}
          currentIndex={queue.index}
          active={open}
          onPlay={(track) => { void playTrack(track) }}
          className="music-queue--drawer"
          actions={(track, index) => (
            <span className="music-queue__actions">
              <IconButton
                label={musicText('music.queue.move_up')}
                size="xs"
                disabled={index === 0}
                onClick={() => moveQueueTrack(track.id, -1)}
              >
                <ChevronUp size={13} />
              </IconButton>
              <IconButton
                label={musicText('music.queue.move_down')}
                size="xs"
                disabled={index === queue.tracks.length - 1}
                onClick={() => moveQueueTrack(track.id, 1)}
              >
                <ChevronDown size={13} />
              </IconButton>
              <IconButton
                label={musicText('music.queue.remove')}
                size="xs"
                onClick={() => {
                  void removeFromQueue(track.id)
                }}
              >
                <X size={13} />
              </IconButton>
            </span>
          )}
        />
      )}
      {queue.tracks.length > 0 && (
        <>
          {saveOpen && (
            <form onSubmit={(event) => { void savePlaylist(event) }} className="flex flex-col gap-2 px-3 pb-2">
              <Input
                aria-label={musicText('music.queue.save_playlist_placeholder')}
                placeholder={musicText('music.queue.save_playlist_placeholder')}
                value={name}
                maxLength={200}
                autoFocus
                onChange={(event) => setName(event.target.value)}
              />
              <div className="flex gap-1.5">
                <Button type="submit" size="sm" variant="primary" disabled={!name.trim() || saving}>
                  {musicText('music.queue.save_playlist_confirm')}
                </Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => setSaveOpen(false)}>
                  {musicText('music.sleep.cancel')}
                </Button>
              </div>
            </form>
          )}
          <div className="music-queue__footer">
            <p>
              <ListMusic size={13} aria-hidden="true" />
              <span>{musicText('music.queue.count', { count: queue.tracks.length })}</span>
            </p>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              icon={<Save size={12} />}
              onClick={() => setSaveOpen((value) => !value)}
            >
              {musicText('music.queue.save_playlist')}
            </Button>
          </div>
        </>
      )}
    </Drawer>
  )
}
