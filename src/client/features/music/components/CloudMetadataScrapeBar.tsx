/**
 * Manual batch scrape action for imported WebDAV/Alist references.
 *
 * It re-reads embedded tags, pairs remote `.lrc` and cover sidecars from the current folder listing
 * and reports live progress until the batch finishes. Only imported cloud references participate.
 */
import { useMemo, useState, type ReactElement } from 'react'
import { RefreshCw } from 'lucide-react'
import type { MusicTrack } from '@shared/music/model'
import { Button } from '../../../components/primitives'
import { useUi } from '../../../store/ui'
import { enrichImportedTracks } from '../cloud-metadata'
import { musicText } from './labels'
import type { RemoteSidecarEntry } from '../remote-sidecars'

export function CloudMetadataScrapeBar({
  tracks,
  listing,
  onDone,
}: {
  tracks: readonly MusicTrack[]
  listing: readonly RemoteSidecarEntry[]
  onDone: () => void
}): ReactElement | null {
  const importedTracks = useMemo(
    () => tracks.filter((track) => track.provider === 'webdav' || track.provider === 'alist'),
    [tracks],
  )
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)

  if (importedTracks.length === 0) return null

  const scrape = async (): Promise<void> => {
    if (progress) return
    setProgress({ done: 0, total: importedTracks.length })
    try {
      const updated = await enrichImportedTracks(importedTracks, {
        force: true,
        limit: importedTracks.length,
        listing,
        onProgress: (done, total) => setProgress({ done, total }),
      })
      useUi.getState().toast({
        title: musicText('music.cloud.scrape_done', { count: updated }),
        tone: updated > 0 ? 'success' : 'default',
      })
      if (updated > 0) onDone()
    } catch (error) {
      useUi.getState().toast({
        title: musicText('music.cloud.scrape_failed'),
        description: error instanceof Error ? error.message : String(error),
        tone: 'danger',
      })
    } finally {
      setProgress(null)
    }
  }

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-[var(--sp-2)]">
      <Button
        size="sm"
        variant="secondary"
        icon={<RefreshCw size={14} aria-hidden="true" />}
        loading={progress !== null}
        onClick={() => { void scrape() }}
      >
        {musicText('music.cloud.scrape_batch')}
      </Button>
      {progress && (
        <>
          <span role="status" className="text-[length:var(--text-11)] tabular-nums text-[var(--text-tertiary)]">
            {musicText('music.cloud.scrape_running', { done: progress.done, total: progress.total })}
          </span>
          <progress
            className="h-1.5 w-24"
            value={progress.done}
            max={Math.max(1, progress.total)}
            aria-label={musicText('music.cloud.scrape_running', { done: progress.done, total: progress.total })}
          />
        </>
      )}
    </div>
  )
}
