import { useEffect, useState, type ReactElement } from 'react'
import { Cast } from 'lucide-react'
import { IconButton } from '../../../components/primitives'
import { useUi } from '../../../store/ui'
import { musicAudioEngine } from '../player/engine'
import { selectCurrentTrack, useMusicPlayer } from '../store/player'
import { musicText } from './labels'

export function RemotePlaybackButton(): ReactElement | null {
  const current = useMusicPlayer(selectCurrentTrack)
  const status = useMusicPlayer((state) => state.status)
  const [available, setAvailable] = useState(false)
  const [remoteState, setRemoteState] = useState<RemotePlaybackState>('disconnected')
  const [pending, setPending] = useState(false)

  useEffect(() => {
    const sync = (state?: RemotePlaybackState): void => {
      setAvailable(musicAudioEngine.remotePlaybackAvailable())
      setRemoteState(state ?? musicAudioEngine.remotePlaybackState())
    }
    sync()
    return musicAudioEngine.subscribe('remoteplaybackchange', sync)
  }, [current?.id, status])

  if (!available) return null
  const busy = pending || remoteState === 'connecting'
  const label = musicText(remoteState === 'connected'
    ? 'music.player.remote_playback_active'
    : remoteState === 'connecting'
      ? 'music.player.remote_playback_connecting'
      : 'music.player.remote_playback')
  return (
    <IconButton
      label={label}
      active={remoteState !== 'disconnected'}
      disabled={busy}
      aria-busy={busy}
      onClick={() => {
        setPending(true)
        void musicAudioEngine.promptRemotePlayback().catch((error: unknown) => {
          if (error !== null && typeof error === 'object' && 'name' in error && error.name === 'NotAllowedError') return
          useUi.getState().toast({
            title: musicText('music.player.remote_playback_failed'),
            description: musicText('music.player.remote_playback_failed_hint'),
            tone: 'danger',
          })
        }).finally(() => {
          setRemoteState(musicAudioEngine.remotePlaybackState())
          setPending(false)
        })
      }}
    >
      <Cast size={15} />
    </IconButton>
  )
}
