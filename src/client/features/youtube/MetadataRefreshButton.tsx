import { useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Button } from '../../components/primitives'
import { t } from '../../lib/i18n'
import { useYoutubeStore, type MetadataRefreshState } from './store'

export function MetadataRefreshButton({
  videoIds,
  batch = false,
  all = false,
}: {
  videoIds: readonly string[]
  batch?: boolean
  all?: boolean
}) {
  const refreshMetadata = useYoutubeStore((state) => state.refreshMetadata)
  const refreshAllMetadata = useYoutubeStore((state) => state.refreshAllMetadata)
  const active = useYoutubeStore((state) => state.metadataRefresh.status === 'loading')
  const progress = useYoutubeStore((state) => state.metadataRefresh)
  const [running, setRunning] = useState(false)
  const [summary, setSummary] = useState<MetadataRefreshState | null>(null)
  const label = batch ? t('youtube.metadata.refresh_library') : t('youtube.metadata.refresh')

  const run = async () => {
    if (running || active) return
    setRunning(true)
    setSummary(null)
    try {
      await (all ? refreshAllMetadata() : refreshMetadata(videoIds))
      setSummary(useYoutubeStore.getState().metadataRefresh)
    } catch (error) {
      setSummary({
        ...useYoutubeStore.getState().metadataRefresh,
        status: 'error',
        error: error instanceof Error ? error.message : String(error),
      })
    } finally {
      setRunning(false)
    }
  }

  const status = running ? progress : summary
  const message = status ? statusMessage(status) : ''

  return (
    <div className="flex min-w-0 flex-col items-start gap-[var(--sp-1)]">
      <Button
        size="sm"
        variant={batch ? 'ghost' : 'secondary'}
        icon={<RefreshCw size={13} />}
        loading={running}
        disabled={active && !running}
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

function statusMessage(status: MetadataRefreshState): string {
  if (status.status === 'loading') {
    return t('youtube.metadata.loading', { completed: status.completed, total: status.total })
  }
  if (status.status === 'success') {
    return t('youtube.metadata.success', { succeeded: status.succeeded, total: status.total })
  }
  if (status.status === 'partial') {
    return t('youtube.metadata.partial', {
      succeeded: status.succeeded,
      total: status.total,
      failed: status.failed,
    })
  }
  return status.error ? `${t('youtube.metadata.failed')}: ${status.error}` : t('youtube.metadata.failed')
}
