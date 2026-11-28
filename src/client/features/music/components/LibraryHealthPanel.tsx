import { useMemo, useState, type ReactElement } from 'react'
import { ScanSearch } from 'lucide-react'
import type { MusicTrack } from '@shared/music/model'
import { Button } from '../../../components/primitives'
import { musicTrackDisplayTitle, scanMusicLibrary } from '../library-health'
import { musicText } from '../components/labels'

export function LibraryHealthPanel({ tracks }: { tracks: readonly MusicTrack[] }): ReactElement | null {
  const [scanned, setScanned] = useState(false)
  const result = useMemo(() => scanned ? scanMusicLibrary(tracks) : null, [scanned, tracks])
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
