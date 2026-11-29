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
  const [pending, setPending] = useState(false)

  useEffect(() => {
    setAvailable(musicAudioEngine.remotePlaybackAvailable())
  }, [current?.id, status])

  if (!available) return null
  return (
    <IconButton
      label={musicText('music.player.remote_playback')}
      disabled={pending}
      aria-busy={pending}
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
          setPending(false)
        })
      }}
    >
      <Cast size={15} />
    </IconButton>
  )
}
