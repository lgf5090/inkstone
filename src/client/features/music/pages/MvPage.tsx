/** Music videos: a card grid and a detail screen that plays the video through the same-origin stream. */
import { useEffect, useId, useRef, useState, type ReactElement } from 'react'
import { ChevronLeft, ChevronRight, Download } from 'lucide-react'
import { formatDuration, formatPlayCount, sanitizeMusicFilename } from '@shared/music/format'
import type { MusicMvDetail, MusicMvSummary } from '@shared/music/api'
import type { MusicTrack } from '@shared/music/model'
import { Empty } from '../../../components/feedback'
import { navigateToAddress } from '../../../lib/app-history'
import { cn } from '../../../lib/cn'
import { Button, buttonClass } from '../../../components/primitives'
import { musicApi } from '../api'
import { musicPathFor, type MusicPage } from '../music-address'
import { useMusicQuery } from '../query'
import { useMusicPlayer } from '../store/player'
import { Pager } from '../components/Pager'
import { SectionHeader } from '../components/SectionHeader'
import { MusicTabs, type MusicTabItem } from '../components/Tabs'
import { musicText } from '../components/labels'
import { MediaCard, MediaGridSkeleton } from './parts/P2MediaCard'
import { PAGE_STACK, QueryError, formatDate, onMusicLink } from './parts/P2QueryState'

const PAGE_SIZE = 30

const MV_AREAS = [
  { value: 'ALL', labelKey: 'music.mv.area.all' },
  { value: 'ZH', labelKey: 'music.mv.area.mainland' },
  { value: 'EA', labelKey: 'music.mv.area.hktw' },
  { value: 'US', labelKey: 'music.mv.area.western' },
  { value: 'JP', labelKey: 'music.mv.area.japan' },
  { value: 'KR', labelKey: 'music.mv.area.korea' },
] as const

type MvArea = (typeof MV_AREAS)[number]['value']

export function MvPage({ page }: { page: MusicPage }): ReactElement {
  if (page.kind === 'mvDetail') return <MvDetailPage key={page.id} id={page.id} />
  return <MvListPage />
}

function MvListPage(): ReactElement {
  const [area, setArea] = useState<MvArea>('ALL')
  const [pageIndex, setPageIndex] = useState(1)
  const headingId = useId()
  const areaTabs: MusicTabItem<MvArea>[] = MV_AREAS.map((item) => ({
    value: item.value,
    label: musicText(item.labelKey),
  }))
  const query = useMusicQuery(
    () => musicApi.mvs(area, pageIndex, PAGE_SIZE),
    [area, pageIndex],
  )
  const items = query.data?.items ?? []
  const total = query.data?.total ?? 0
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE))

  return (
    <section aria-labelledby={headingId} className={PAGE_STACK}>
      <SectionHeader
        level={1}
        id={headingId}
        title={musicText('music.page.mv')}
        description={musicText('music.mv.list_description')}
      />

      <MusicTabs
        value={area}
        items={areaTabs}
        label={musicText('music.mv.area_label')}
        onChange={(next) => {
          setArea(next)
          setPageIndex(1)
        }}
      />

      {query.status === 'error' && !query.data ? (
        <QueryError
          title={musicText('music.mv.error')}
          detail={query.error}
          onRetry={query.reload}
        />
      ) : query.status === 'loading' && !query.data ? (
        <MediaGridSkeleton count={8} aspect="video" />
      ) : items.length === 0 ? (
        <Empty
          art="search"
          title={musicText('music.mv.empty')}
          description={musicText('music.mv.empty_hint')}
        />
      ) : (
        <>
          {query.status === 'error' && (
            <QueryError title={musicText('music.mv.error')} detail={query.error} onRetry={query.reload} />
          )}
          <div className="music-card-grid">
            {items.map((item) => (
              <MvCard key={item.id} item={item} />
            ))}
          </div>
          <Pager page={pageIndex} pageCount={pageCount} onChange={setPageIndex} />
        </>
      )}
    </section>
  )
}

function MvCard({ item }: { item: MusicMvSummary }): ReactElement {
  const duration = item.durationMs > 0 ? formatDuration(item.durationMs) : ''
  return (
    <MediaCard
      href={musicPathFor({ kind: 'mvDetail', id: item.id })}
      title={item.name}
      meta={item.artist || musicText('music.mv.unknown_artist')}
      coverUrl={item.coverUrl}
      aspect="video"
      badge={duration || undefined}
    />
  )
}

function MvDetailPage({ id }: { id: string }): ReactElement {
  const query = useMusicQuery(async () => {
    const detail = await musicApi.mv(id)
    const track = await ensureMvTrack(detail.mv)
    return { detail, track }
  }, [id])
  const artist = query.data?.detail.mv.artist.trim() ?? ''
  const relatedQuery = useMusicQuery(
    () => musicApi.search('mv', artist, 1, 20),
    [artist],
    { enabled: artist.length > 0 },
  )
  const related = relatedQuery.data?.mvs ?? []
  const relatedIndex = related.findIndex((item) => item.id === id)
  const previousMv = relatedIndex > 0 ? related[relatedIndex - 1] : null
  const nextMv = relatedIndex >= 0 && relatedIndex < related.length - 1 ? related[relatedIndex + 1] : null
  const [videoFailed, setVideoFailed] = useState(false)
  const [videoError, setVideoError] = useState<string | null>(null)
  const [videoKey, setVideoKey] = useState(0)
  const videoRef = useRef<HTMLVideoElement>(null)
  const playerStatus = useMusicPlayer((state) => state.status)

  const trackId = query.data?.track.id ?? ''
  useEffect(() => {
    setVideoFailed(false)
    setVideoError(null)
  }, [trackId, videoKey])

  // The video and the music engine are two media elements. Starting either one pauses the other,
  // including a track started from a compact player while this page remains mounted.
  useEffect(() => {
    if (playerStatus === 'playing' || playerStatus === 'loading') videoRef.current?.pause()
  }, [playerStatus, trackId, videoKey])

  const titleId = useId()
  const backHref = musicPathFor({ kind: 'mv' })
  const detail: MusicMvDetail | null = query.data?.detail ?? null

  return (
    <section aria-labelledby={titleId} className={cn(PAGE_STACK, 'mx-auto w-full max-w-[1200px]')}>
      <div>
        <a
          href={backHref}
          onClick={(event) => onMusicLink(event, backHref)}
          className="inline-flex items-center gap-[var(--sp-1)] rounded-[var(--r-sm)] text-[length:var(--text-12)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
        >
          <ChevronLeft size={14} aria-hidden="true" />
          {musicText('music.mv.back')}
        </a>
      </div>

      {query.status === 'error' && !query.data ? (
        <QueryError
          title={musicText('music.mv.detail_error')}
          detail={query.error}
          onRetry={query.reload}
        />
      ) : query.status === 'loading' && !query.data ? (
        <div className="flex flex-col gap-[var(--sp-4)]" role="status" aria-busy="true" aria-label={musicText('common.loading')}>
          <div className="aspect-video w-full rounded-[var(--r-lg)] bg-[var(--bg-sunken)]" />
          <div className="h-[22px] w-2/3 rounded-[var(--r-sm)] bg-[var(--bg-sunken)]" />
          <div className="h-[12px] w-1/3 rounded-[var(--r-sm)] bg-[var(--bg-sunken)]" />
        </div>
      ) : detail && query.data ? (
        <>
          {query.status === 'error' && (
            <QueryError title={musicText('music.mv.detail_error')} detail={query.error} onRetry={query.reload} />
          )}

          <div className="overflow-hidden rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-inset)]">
            <video
              key={videoKey}
              ref={videoRef}
              controls
              playsInline
              preload="metadata"
              poster={detail.mv.coverUrl && /^https?:\/\//i.test(detail.mv.coverUrl)
                ? musicApi.providerCoverUrl(detail.mv.coverUrl)
                : detail.mv.coverUrl || undefined}
              src={musicApi.streamUrl(query.data.track.id)}
              aria-label={musicText('music.mv.play_aria', { title: detail.mv.name })}
              className="aspect-video w-full"
              onPlay={() => useMusicPlayer.getState().pause()}
              onError={(event) => {
                setVideoFailed(true)
                setVideoError(event.currentTarget.error?.message || null)
              }}
            />
          </div>

          {videoFailed && (
            <QueryError
              title={musicText('music.mv.video_error')}
              detail={videoError}
              onRetry={() => setVideoKey((value) => value + 1)}
            />
          )}

          <header className="flex flex-col gap-[var(--sp-2)]">
            <h1 id={titleId} className="font-[family-name:var(--font-display)] text-[length:var(--text-26)] font-semibold leading-tight tracking-[var(--tracking-title)] text-[var(--text-primary)]">
              {detail.mv.name}
            </h1>
            <p className="text-[length:var(--text-13)] text-[var(--text-secondary)]">
              {query.data.track.artists.length > 0
                ? query.data.track.artists.map((artistEntry, index) => (
                  <span key={`${artistEntry.id}-${index}`}>
                    {artistEntry.id
                      ? (
                        <a
                          href={musicPathFor({ kind: 'artist', id: artistEntry.id, source: query.data!.track.provider })}
                          onClick={(event) => onMusicLink(event, musicPathFor({ kind: 'artist', id: artistEntry.id, source: query.data!.track.provider }))}
                          className="hover:text-[var(--text-primary)] hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                        >
                          {artistEntry.name}
                        </a>
                      )
                      : artistEntry.name}
                    {index < query.data.track.artists.length - 1 ? ' / ' : ''}
                  </span>
                ))
                : detail.mv.artist || musicText('music.mv.unknown_artist')}
            </p>
            <p className="flex flex-wrap items-center gap-[var(--sp-2)] text-[length:var(--text-11-5)] tabular text-[var(--text-tertiary)]">
              <span>{formatDuration(detail.mv.durationMs)}</span>
              <span aria-hidden="true">·</span>
              <span>{musicText('music.mv.play_count', { count: formatPlayCount(detail.mv.playCount) })}</span>
              {detail.publishTime > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{musicText('music.mv.published', { date: formatDate(detail.publishTime) })}</span>
                </>
              )}
            </p>
          </header>

          <div className="flex flex-wrap items-center gap-[var(--sp-2)]">
            <Button
              variant="secondary"
              icon={<ChevronLeft size={14} />}
              disabled={!previousMv}
              onClick={() => previousMv && navigateToAddress(musicPathFor({ kind: 'mvDetail', id: previousMv.id }))}
            >
              {musicText('music.mv.previous')}
            </Button>
            <Button
              variant="secondary"
              icon={<ChevronRight size={14} />}
              disabled={!nextMv}
              onClick={() => nextMv && navigateToAddress(musicPathFor({ kind: 'mvDetail', id: nextMv.id }))}
            >
              {musicText('music.mv.next')}
            </Button>
            <a
              href={`${musicApi.streamUrl(query.data.track.id)}?download=1`}
              download={`${sanitizeMusicFilename(detail.mv.name)}.mp4`}
              className={buttonClass({ variant: 'secondary', size: 'md' })}
            >
              <Download size={14} aria-hidden="true" />
              <span className="inline-flex items-center gap-1.5">{musicText('music.mv.download')}</span>
            </a>
          </div>

          {relatedQuery.status === 'error' && (
            <QueryError title={musicText('music.mv.related_error')} detail={relatedQuery.error} onRetry={relatedQuery.reload} />
          )}

          {related.length > 0 && (
            <section aria-label={musicText('music.mv.related')} className="flex flex-col gap-[var(--sp-2)]">
              <h2 className="font-[family-name:var(--font-display)] text-[length:var(--text-16)] font-semibold text-[var(--text-primary)]">
                {musicText('music.mv.related')}
              </h2>
              <div className="music-card-grid">
                {related.filter((item) => item.id !== id).slice(0, 8).map((item) => <MvCard key={item.id} item={item} />)}
              </div>
            </section>
          )}

          {detail.description && (
            <div className="flex flex-col gap-[var(--sp-2)]">
              <h2 className="font-[family-name:var(--font-display)] text-[length:var(--text-16)] font-semibold text-[var(--text-primary)]">
                {musicText('music.mv.about')}
              </h2>
              <p className="whitespace-pre-line text-[length:var(--text-13)] leading-relaxed text-[var(--text-secondary)]">
                {detail.description}
              </p>
            </div>
          )}

          <div>
            <Button variant="secondary" onClick={() => setVideoKey((value) => value + 1)}>
              {musicText('music.mv.reload_video')}
            </Button>
          </div>
        </>
      ) : (
        <Empty
          art="select"
          title={musicText('music.mv.detail_error')}
          description={musicText('music.mv.detail_empty_hint')}
        />
      )}
    </section>
  )
}

/** The stream route resolves a library track, so the provider's MV identity is saved before playback. */
async function ensureMvTrack(mv: MusicMvSummary): Promise<MusicTrack> {
  const input: MusicTrack = {
    id: '',
    provider: 'netease',
    providerId: mv.id,
    kind: 'mv',
    title: mv.name,
    artists: mv.artist ? [{ id: '', name: mv.artist }] : [],
    album: '',
    albumId: '',
    coverUrl: mv.coverUrl,
    coverKey: '',
    durationMs: mv.durationMs,
    format: 'mp4',
    bitrate: null,
    size: null,
    sha256: '',
    r2Key: null,
    source: 'netease',
    sourceQuality: 'original',
    createdAt: 0,
    updatedAt: 0,
  }
  const answer = await musicApi.upsertTracks([input])
  const track = answer.tracks[0]
  if (!track) throw new Error(musicText('music.mv.prepare_failed'))
  return track
}
