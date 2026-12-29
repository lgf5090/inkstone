import { useMemo, useState, type ReactElement } from 'react'
import { ScanSearch, Wifi } from 'lucide-react'
import type { MusicTrack } from '@shared/music/model'
import { Button } from '../../../components/primitives'
import { confirm } from '../../../components/overlay'
import { useUi } from '../../../store/ui'
import { musicApi } from '../api'
import { useMusicLibrary } from '../store/library'
import { fetchAllLibraryTracks, musicTrackDisplayTitle, scanMusicLibrary } from '../library-health'
import { logger } from '../logger'
import { musicText } from '../components/labels'

const PAGE_STEP = 20
const CONNECTIVITY_CONCURRENCY = 4
const CONNECTIVITY_TIMEOUT_MS = 8_000

interface ConnectivityFailure {
  trackId: string
  title: string
  detail: string
}

async function probeTrackConnectivity(track: MusicTrack): Promise<ConnectivityFailure | null> {
  try {
    const response = await musicApi.mediaProbe(musicApi.streamUrl(track.id), {
      headers: { Range: 'bytes=0-0' },
      signal: AbortSignal.timeout(CONNECTIVITY_TIMEOUT_MS),
    })
    const alive = response.ok || response.status === 206
    await response.body?.cancel().catch((error: unknown) => {
      // Best-effort cleanup of the one-byte probe body; the status already decided the result.
      logger.debug('music/LibraryHealthPanel', '[inkstone] Connectivity probe body cancel failed:', error)
    })
    return alive
      ? null
      : { trackId: track.id, title: track.title, detail: String(response.status) }
  } catch (error) {
    return {
      trackId: track.id,
      title: track.title,
      detail: error instanceof Error ? error.message : String(error),
    }
  }
}

async function probeTracksInBatches(
  tracks: readonly MusicTrack[],
  onProgress: (checked: number, total: number) => void,
): Promise<ConnectivityFailure[]> {
  const failures: ConnectivityFailure[] = []
  let checked = 0
  let next = 0
  const worker = async (): Promise<void> => {
    while (true) {
      const index = next
      next += 1
      if (index >= tracks.length) return
      const track = tracks[index] as MusicTrack
      const failure = await probeTrackConnectivity(track)
      if (failure) failures.push(failure)
      checked += 1
      onProgress(checked, tracks.length)
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONNECTIVITY_CONCURRENCY, tracks.length) }, () => worker()))
  return failures
}

export function LibraryHealthPanel({ tracks, onMerged }: { tracks: readonly MusicTrack[]; onMerged?: () => void }): ReactElement | null {
  const [scanned, setScanned] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [scanTracks, setScanTracks] = useState<readonly MusicTrack[]>(tracks)
  const [scanError, setScanError] = useState<string | null>(null)
  const [scanRevision, setScanRevision] = useState(0)
  const [renderLimit, setRenderLimit] = useState(PAGE_STEP)
  const [mergingKey, setMergingKey] = useState<string | null>(null)
  const [probing, setProbing] = useState(false)
  const [probeProgress, setProbeProgress] = useState<{ checked: number; total: number } | null>(null)
  const [probeResult, setProbeResult] = useState<ConnectivityFailure[] | null>(null)
  const result = useMemo(
    () => scanned ? scanMusicLibrary(scanTracks) : null,
    [scanned, scanTracks, scanRevision],
  )
  const remoteTracks = useMemo(() => {
    const unique = new Map<string, MusicTrack>()
    for (const track of scanTracks) {
      if (track.provider !== 'webdav' && track.provider !== 'alist') continue
      const key = `${track.provider}:${track.providerId}`
      if (!unique.has(key)) unique.set(key, track)
    }
    return [...unique.values()]
  }, [scanTracks])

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

  const scan = async (): Promise<void> => {
    if (scanning) return
    setScanning(true)
    setScanError(null)
    setRenderLimit(PAGE_STEP)
    try {
      const all = await fetchAllLibraryTracks(tracks)
      setScanTracks(all)
    } catch (error) {
      logger.warn('music/LibraryHealthPanel', '[inkstone] Full library scan page fetch failed; scanning loaded rows:', error)
      setScanTracks(tracks)
      setScanError(musicText('music.local.health_scan_partial'))
    } finally {
      setScanned(true)
      setScanning(false)
    }
  }

  const checkConnectivity = async (): Promise<void> => {
    if (probing || remoteTracks.length === 0) return
    setProbing(true)
    setProbeResult(null)
    setProbeProgress({ checked: 0, total: remoteTracks.length })
    try {
      const failures = await probeTracksInBatches(remoteTracks, (checked, total) => {
        setProbeProgress({ checked, total })
      })
      setProbeResult(failures)
    } catch (error) {
      logger.warn('music/LibraryHealthPanel', '[inkstone] Connectivity probe run failed:', error)
      setProbeResult(remoteTracks.map((track) => ({
        trackId: track.id,
        title: track.title,
        detail: error instanceof Error ? error.message : String(error),
      })))
    } finally {
      setProbing(false)
    }
  }

  if (tracks.length === 0) return null
  const healthy = result !== null
    && result.duplicates.length === 0
    && result.suspected.length === 0
    && result.issues.length === 0
  const shownDuplicates = result?.duplicates.slice(0, renderLimit) ?? []
  const shownSuspected = result?.suspected.slice(0, renderLimit) ?? []
  const shownIssues = result?.issues.slice(0, renderLimit) ?? []
  const hasMore = result !== null
    && (result.duplicates.length > renderLimit || result.suspected.length > renderLimit || result.issues.length > renderLimit)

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
        <div className="flex flex-wrap items-center gap-[var(--sp-2)]">
          {remoteTracks.length > 0 && (
            <Button
              size="sm"
              variant="secondary"
              icon={<Wifi size={14} />}
              loading={probing}
              disabled={probing || scanning}
              onClick={() => { void checkConnectivity() }}
            >
              {musicText(probing ? 'music.local.health_connectivity_running' : 'music.local.health_connectivity')}
            </Button>
          )}
          <Button size="sm" variant="secondary" icon={<ScanSearch size={14} />} loading={scanning} disabled={scanning} onClick={() => { void scan() }}>
            {musicText('music.local.health_scan')}
          </Button>
        </div>
      </div>
      {scanError && <p role="alert" className="text-[length:var(--text-12)] text-[var(--warning)]">{scanError}</p>}
      {probeProgress && probing && (
        <p role="status" className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
          {musicText('music.local.health_progress', { checked: probeProgress.checked, total: probeProgress.total })}
        </p>
      )}
      {probeResult && (
        <div role="status" className="rounded-[var(--r-sm)] bg-[var(--bg-hover)] p-[var(--sp-2)] text-[length:var(--text-12)]">
          {probeResult.length === 0
            ? <p className="text-[var(--text-secondary)]">{musicText('music.local.health_connectivity_ok', { count: remoteTracks.length })}</p>
            : (
              <>
                <p className="font-medium text-[var(--text-primary)]">{musicText('music.local.health_connectivity_failed', { count: probeResult.length })}</p>
                <ul className="m-0 list-disc ps-[var(--sp-4)] text-[var(--text-secondary)]">
                  {probeResult.map((failure) => (
                    <li key={failure.trackId}>{failure.title} — {failure.detail}</li>
                  ))}
                </ul>
              </>
            )}
        </div>
      )}
      {result && (
        <div role="status" className="flex flex-col gap-[var(--sp-2)] text-[length:var(--text-12)]">
          {healthy && <p className="text-[var(--text-secondary)]">{musicText('music.local.health_ok')}</p>}
          {shownDuplicates.map((group) => {
            const titleMismatch = new Set(group.tracks.map((track) => track.title.trim().toLowerCase())).size > 1
            return (
              <div key={group.key} className="rounded-[var(--r-sm)] bg-[var(--bg-hover)] p-[var(--sp-2)]">
                <p className="font-medium text-[var(--text-primary)]">{musicText('music.local.health_duplicate', { count: group.tracks.length })}</p>
                {titleMismatch && <p className="text-[var(--warning)]">{musicText('music.local.health_title_mismatch')}</p>}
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
            )
          })}
          {shownSuspected.length > 0 && (
            <div className="flex flex-col gap-[var(--sp-2)] rounded-[var(--r-sm)] bg-[var(--bg-hover)] p-[var(--sp-2)]">
              <p className="font-medium text-[var(--text-primary)]">{musicText('music.local.health_suspected', { count: result.suspected.length })}</p>
              <p className="text-[var(--text-tertiary)]">{musicText('music.local.health_suspected_hint')}</p>
              {shownSuspected.map((group) => (
                <div key={group.key}>
                  <p className="font-medium text-[var(--text-secondary)]">
                    {musicText(group.reason === 'same_reference' ? 'music.local.health_suspect_reference' : 'music.local.health_suspect_similar', { count: group.tracks.length })}
                  </p>
                  <ul className="m-0 list-disc ps-[var(--sp-4)] text-[var(--text-secondary)]">
                    {group.tracks.map((track) => <li key={track.id}>{musicTrackDisplayTitle(track)}</li>)}
                  </ul>
                </div>
              ))}
            </div>
          )}
          {shownIssues.length > 0 && (
            <div className="rounded-[var(--r-sm)] bg-[var(--bg-hover)] p-[var(--sp-2)]">
              <p className="font-medium text-[var(--text-primary)]">{musicText('music.local.health_issues', { count: result.issues.length })}</p>
              <ul className="m-0 list-disc ps-[var(--sp-4)] text-[var(--text-secondary)]">
                {shownIssues.map((issue) => (
                  <li key={`${issue.trackId}-${issue.reason}`}>
                    {issue.title} — {musicText(`music.local.health_${issue.reason}`)}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {hasMore && (
            <div>
              <Button size="sm" variant="ghost" onClick={() => setRenderLimit((value) => value + PAGE_STEP)}>
                {musicText('music.local.health_show_more')}
              </Button>
            </div>
          )}
        </div>
      )}
    </section>
  )
}
