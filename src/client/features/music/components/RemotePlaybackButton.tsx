import { useEffect, useState, type ReactElement } from 'react'
import { Cast } from 'lucide-react'
import { IconButton } from '../../../components/primitives'
import { useUi } from '../../../store/ui'
import { musicAudioEngine } from '../player/engine'
import { selectCurrentTrack, useMusicPlayer } from '../store/player'
import { musicText } from './labels'

export interface RemotePlaybackControl {
  available: boolean
  active: boolean
  busy: boolean
  label: string
  prompt: () => void
}

/** Shared state and action for the browser Remote Playback API, used by the bar and its menu. */
export function useRemotePlayback(): RemotePlaybackControl {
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

  const busy = pending || remoteState === 'connecting'
  const label = musicText(remoteState === 'connected'
    ? 'music.player.remote_playback_active'
    : remoteState === 'connecting'
      ? 'music.player.remote_playback_connecting'
      : 'music.player.remote_playback')

  const prompt = (): void => {
    if (busy) return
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
  }

  return { available, active: remoteState !== 'disconnected', busy, label, prompt }
}

export function RemotePlaybackButton(): ReactElement | null {
  const remote = useRemotePlayback()
  if (!remote.available) return null
  return (
    <IconButton
      label={remote.label}
      active={remote.active}
      disabled={remote.busy}
      aria-busy={remote.busy}
      onClick={remote.prompt}
    >
      <Cast size={15} />
    </IconButton>
  )
}
