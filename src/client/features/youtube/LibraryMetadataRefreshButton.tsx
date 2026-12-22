import { useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Button } from '../../components/primitives'
import { confirm } from '../../components/overlay'
import { t } from '../../lib/i18n'
import { useYoutubeStore, type MetadataRefreshState } from './store'
import { errorSummary, metadataRefreshMessage } from './MetadataRefreshButton'

/**
 * Library-wide refresh lives beside the library list instead of the video detail panel: it can spend
 * one API unit per saved item, so the reader sees the exact counts first and confirms the batch.
 */
export function LibraryMetadataRefreshButton() {
  const videoCount = useYoutubeStore((state) => state.library.videos.length)
  const channelCount = useYoutubeStore((state) => state.library.channels.length)
  const playlistCount = useYoutubeStore((state) => state.library.playlists.length)
  const refreshAllMetadata = useYoutubeStore((state) => state.refreshAllMetadata)
  const active = useYoutubeStore((state) => state.metadataRefresh.status === 'loading')
  const progress = useYoutubeStore((state) => state.metadataRefresh)
  const [running, setRunning] = useState(false)
  const [summary, setSummary] = useState<MetadataRefreshState | null>(null)
  const total = videoCount + channelCount + playlistCount
  const label = t('youtube.metadata.refresh_library_count', { count: total })

  const run = async () => {
    if (running || active || total === 0) return
    const confirmed = await confirm({
      title: t('youtube.metadata.refresh_library_title'),
      description: t('youtube.metadata.refresh_library_desc', {
        videos: videoCount,
        channels: channelCount,
        playlists: playlistCount,
        units: total,
      }),
      confirmLabel: t('youtube.metadata.refresh_library_confirm'),
    })
    if (!confirmed) return
    setRunning(true)
    setSummary(null)
    try {
      await refreshAllMetadata()
      setSummary(useYoutubeStore.getState().metadataRefresh)
    } catch (error) {
      setSummary(errorSummary(error))
    } finally {
      setRunning(false)
    }
  }

  const status = running ? progress : summary
  const message = status ? metadataRefreshMessage(status) : ''

  return (
    <div className="flex min-w-0 flex-col items-start gap-[var(--sp-1)]">
      <Button
        size="sm"
        variant="ghost"
        icon={<RefreshCw size={13} />}
        loading={running}
        disabled={total === 0 || (active && !running)}
        title={label}
        onClick={() => void run()}
      >
        {label}
      </Button>
      {message && (
        <p
          role={status?.status === 'error' || status?.status === 'partial' ? 'alert' : 'status'}
          aria-live={status?.status === 'error' || status?.status === 'partial' ? 'assertive' : 'polite'}
          className="text-[length:var(--text-11)] text-[var(--text-tertiary)]"
        >
          {message}
        </p>
      )}
    </div>
  )
}