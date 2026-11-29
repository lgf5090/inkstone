import { useMemo, useState, type ReactElement } from 'react'
import { ScanSearch } from 'lucide-react'
import type { MusicTrack } from '@shared/music/model'
import { Button } from '../../../components/primitives'
import { confirm } from '../../../components/overlay'
import { useUi } from '../../../store/ui'
import { musicApi } from '../api'
import { useMusicLibrary } from '../store/library'
import { musicTrackDisplayTitle, scanMusicLibrary } from '../library-health'
import { musicText } from '../components/labels'

export function LibraryHealthPanel({ tracks, onMerged }: { tracks: readonly MusicTrack[]; onMerged?: () => void }): ReactElement | null {
  const [scanned, setScanned] = useState(false)
  const [scanRevision, setScanRevision] = useState(0)
  const [mergingKey, setMergingKey] = useState<string | null>(null)
  const result = useMemo(() => scanned ? scanMusicLibrary(tracks) : null, [scanned, tracks, scanRevision])
  const merge = async (key: string, ids: string[]): Promise<void> => {
    const keeper = ids[0]
    if (!keeper || mergingKey) return
    const approved = await confirm({
      title: musicText('music.local.health_merge_title'),
      description: musicText('music.local.health_merge_body', { count: ids.length - 1 }),
      confirmLabel: musicText('music.local.health_merge'),
      tone: 'danger',
    })
    if (!approved) return
    setMergingKey(key)
    try {
      const answer = await musicApi.mergeTracks(keeper, ids.slice(1))
      useMusicLibrary.getState().bumpTrackRevision()
      onMerged?.()
      setScanRevision((value) => value + 1)
      useUi.getState().toast({
        title: musicText('music.local.health_merged', { count: answer.removed.length }),
        tone: 'success',
      })
    } catch (error) {
      useUi.getState().toast({
        title: musicText('music.local.health_merge_failed'),
        description: error instanceof Error ? error.message : String(error),
        tone: 'danger',
      })
    } finally {
      setMergingKey(null)
    }
  }
  if (tracks.length === 0) return null
  const healthy = result !== null && result.duplicates.length === 0 && result.issues.length === 0
  return (
    <section
      aria-label={musicText('music.local.health_title')}
      className="flex flex-col gap-[var(--sp-2)] rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-[var(--sp-3)]"
    >
      <div className="flex flex-wrap items-center justify-between gap-[var(--sp-2)]">
        <div>
          <h2 className="text-[length:var(--text-13)] font-medium text-[var(--text-secondary)]">{musicText('music.local.health_title')}</h2>
          <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{musicText('music.local.health_description')}</p>
        </div>
        <Button size="sm" variant="secondary" icon={<ScanSearch size={14} />} onClick={() => setScanned(true)}>
          {musicText('music.local.health_scan')}
        </Button>
      </div>
      {result && (
        <div role="status" className="flex flex-col gap-[var(--sp-2)] text-[length:var(--text-12)]">
          {healthy && <p className="text-[var(--text-secondary)]">{musicText('music.local.health_ok')}</p>}
          {result.duplicates.map((group) => (
            <div key={group.key} className="rounded-[var(--r-sm)] bg-[var(--bg-hover)] p-[var(--sp-2)]">
              <p className="font-medium text-[var(--text-primary)]">{musicText('music.local.health_duplicate', { count: group.tracks.length })}</p>
              <ul className="m-0 list-disc ps-[var(--sp-4)] text-[var(--text-secondary)]">
                {group.tracks.map((track) => <li key={track.id}>{musicTrackDisplayTitle(track)}</li>)}
              </ul>
              <Button
                size="sm"
                variant="secondary"
                className="mt-[var(--sp-2)]"
                loading={mergingKey === group.key}
                disabled={mergingKey !== null}
                onClick={() => { void merge(group.key, group.tracks.map((track) => track.id)) }}
              >
                {musicText('music.local.health_merge')}
              </Button>
            </div>
          ))}
          {result.issues.length > 0 && (
            <div className="rounded-[var(--r-sm)] bg-[var(--bg-hover)] p-[var(--sp-2)]">
              <p className="font-medium text-[var(--text-primary)]">{musicText('music.local.health_issues', { count: result.issues.length })}</p>
              <ul className="m-0 list-disc ps-[var(--sp-4)] text-[var(--text-secondary)]">
                {result.issues.map((issue) => (
                  <li key={`${issue.trackId}-${issue.reason}`}>
                    {issue.title} — {musicText(`music.local.health_${issue.reason}`)}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  )
}
