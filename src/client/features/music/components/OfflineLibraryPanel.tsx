import { useEffect, useId, useMemo, useState, type ReactElement } from 'react'
import { Download, Pin, PinOff, Play, ShieldCheck, Trash2 } from 'lucide-react'
import { formatBytes, musicArtistNames, sanitizeMusicFilename } from '@shared/music/format'
import { Button, IconButton } from '../../../components/primitives'
import { Empty, Skeleton } from '../../../components/feedback'
import { confirm } from '../../../components/overlay'
import { useUi } from '../../../store/ui'
import { musicText } from './labels'
import { useMusicQuery } from '../query'
import { useMusicSettings } from '../store/settings'
import { useMusicPlayer } from '../store/player'
import {
  getOfflineBlob,
  listOfflineTracks,
  offlineStorageEstimate,
  offlineUsage,
  removeOfflineTrack,
  requestPersistentStorage,
  setOfflinePinned,
} from '../offline/store'
import { Cover } from './Cover'
import { SectionHeader } from './SectionHeader'
import { QueryError, toastFailure } from '../pages/parts/P2QueryState'
import { logger } from '../logger'

export function OfflineLibraryPanel({
  userId,
  revision,
  onChange,
}: {
  userId: string | null
  revision: number
  onChange: () => void
}): ReactElement {
  const limitMb = useMusicSettings((state) => state.local.offlineLimitMb)
  const headingId = useId()
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set())
  const [persistent, setPersistent] = useState(false)
  const [estimate, setEstimate] = useState<StorageEstimate | null>(null)
  const query = useMusicQuery(() => listOfflineTracks(userId ?? ''), [userId, revision])
  const items = useMemo(() => query.data ?? [], [query.data])
  const used = offlineUsage(items)

  useEffect(() => {
    let active = true
    void Promise.all([
      offlineStorageEstimate(),
      typeof navigator !== 'undefined' && navigator.storage?.persisted
        ? navigator.storage.persisted()
        : Promise.resolve(false),
    ]).then(([nextEstimate, nextPersistent]) => {
      if (!active) return
      setEstimate(nextEstimate)
      setPersistent(nextPersistent)
    }).catch((error: unknown) => {
      if (active) logger.warn('music/components/OfflineLibraryPanel', '[inkstone] Offline storage status could not be read:', error)
    })
    return () => { active = false }
  }, [items, revision])

  const run = async (trackId: string, action: () => Promise<void>): Promise<void> => {
    setBusy((current) => new Set(current).add(trackId))
    try {
      await action()
      onChange()
    } catch (error) {
      toastFailure(musicText('music.offline.failed'), error)
    } finally {
      setBusy((current) => {
        const next = new Set(current)
        next.delete(trackId)
        return next
      })
    }
  }

  const exportTrack = async (trackId: string): Promise<void> => {
    const item = items.find((entry) => entry.trackId === trackId)
    if (!item) return
    const blob = await getOfflineBlob(userId ?? '', trackId)
    if (!blob) throw new Error('The offline audio file is missing')
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `${sanitizeMusicFilename(item.track.title)}.${item.track.format || 'audio'}`
    anchor.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 0)
    useUi.getState().toast({ title: musicText('music.offline.exported'), tone: 'success' })
  }

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-[var(--sp-3)] rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-[var(--sp-4)] py-[var(--sp-4)]">
      <SectionHeader id={headingId} title={musicText('music.offline.title')} description={musicText('music.offline.description')} />
      <div className="flex flex-wrap items-center gap-[var(--sp-2)] text-[length:var(--text-12)] text-[var(--text-secondary)]">
        <span>{musicText('music.offline.usage', { used: formatBytes(used), limit: formatBytes(limitMb * 1024 * 1024) })}</span>
        {estimate?.quota != null && (
          <span>{musicText('music.offline.browser_usage', { used: formatBytes(estimate.usage ?? 0), limit: formatBytes(estimate.quota) })}</span>
        )}
        <Button
          size="sm"
          variant="secondary"
          icon={<ShieldCheck size={14} aria-hidden="true" />}
          title={musicText('music.offline.persistent_hint')}
          disabled={persistent}
          onClick={() => {
            void requestPersistentStorage().then((granted) => {
              setPersistent(granted)
              useUi.getState().toast({
                title: musicText(granted ? 'music.offline.persisted' : 'music.offline.not_persisted'),
                tone: granted ? 'success' : 'warning',
              })
            }).catch((error: unknown) => toastFailure(musicText('music.offline.failed'), error))
          }}
        >
          {musicText('music.offline.persistent')}
        </Button>
      </div>
      {query.status === 'error' ? (
        <QueryError title={musicText('music.offline.failed')} detail={query.error} onRetry={query.reload} />
      ) : query.status === 'loading' && !query.data ? (
        <div role="status" aria-label={musicText('common.loading')} className="flex flex-col gap-[var(--sp-2)]">
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      ) : items.length === 0 ? (
        <Empty art="folder" compact title={musicText('music.offline.empty')} description={musicText('music.offline.empty_hint')} />
      ) : (
        <ul className="flex flex-col gap-[var(--sp-2)]">
          {items.map((item) => (
            <li key={item.key} className="flex items-center gap-[var(--sp-3)] rounded-[var(--r-md)] border border-[var(--border-subtle)] px-[var(--sp-3)] py-[var(--sp-2)]">
              <Cover trackId={item.track.id} src={item.track.coverUrl || undefined} size="sm" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[length:var(--text-13)] font-medium text-[var(--text-primary)]">{item.track.title}</p>
                <p className="truncate text-[length:var(--text-11)] text-[var(--text-tertiary)]">{[musicArtistNames(item.track), formatBytes(item.size)].filter(Boolean).join(' · ')}</p>
              </div>
              <IconButton
                size="sm"
                variant="primary"
                label={musicText('music.common.play')}
                onClick={() => { void useMusicPlayer.getState().playTrack(item.track) }}
              >
                <Play size={14} aria-hidden="true" />
              </IconButton>
              <IconButton
                size="sm"
                label={musicText(item.pinned ? 'music.offline.unpin' : 'music.offline.pin')}
                disabled={busy.has(item.trackId)}
                onClick={() => { void run(item.trackId, () => setOfflinePinned(userId ?? '', item.trackId, !item.pinned)) }}
              >
                {item.pinned ? <PinOff size={14} aria-hidden="true" /> : <Pin size={14} aria-hidden="true" />}
              </IconButton>
              <IconButton
                size="sm"
                label={musicText('music.offline.export')}
                disabled={busy.has(item.trackId)}
                onClick={() => { void run(item.trackId, () => exportTrack(item.trackId)) }}
              >
                <Download size={14} aria-hidden="true" />
              </IconButton>
              <IconButton
                size="sm"
                variant="danger"
                label={musicText('music.offline.remove')}
                disabled={busy.has(item.trackId)}
                onClick={() => {
                  void (async () => {
                    const approved = await confirm({
                      title: musicText('music.offline.remove'),
                      description: musicText('music.offline.remove_body', { name: item.track.title }),
                      confirmLabel: musicText('music.offline.remove'),
                      tone: 'danger',
                    })
                    if (!approved) return
                    await run(item.trackId, async () => {
                      await removeOfflineTrack(userId ?? '', item.trackId)
                      useUi.getState().toast({ title: musicText('music.offline.removed'), tone: 'success' })
                    })
                  })().catch((error: unknown) => toastFailure(musicText('music.offline.failed'), error))
                }}
              >
                <Trash2 size={14} aria-hidden="true" />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
