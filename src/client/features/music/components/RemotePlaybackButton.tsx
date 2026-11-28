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

  useEffect(() => {
    setAvailable(musicAudioEngine.remotePlaybackAvailable())
  }, [current?.id, status])

  if (!available) return null
  return (
    <IconButton
      label={musicText('music.player.remote_playback')}
      onClick={() => {
        void musicAudioEngine.promptRemotePlayback().catch((error: unknown) => {
          useUi.getState().toast({
            title: musicText('music.player.remote_playback_failed'),
            description: error instanceof Error ? error.message : String(error),
            tone: 'danger',
          })
        })
      }}
    >
      <Cast size={15} />
    </IconButton>
  )
}
