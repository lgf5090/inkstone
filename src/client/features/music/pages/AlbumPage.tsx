/**
 * One album: the release facts, the description the catalog sometimes has, and its tracks.
 *
 * Albums paginate like playlists because the provider answers in pages; the header keeps the facts
 * from the first answer while a later page is in flight, so the screen does not flash back to a
 * skeleton when the reader asks for the next page. The Worker slices the provider's full album answer
 * into the requested page, so `page` and `limit` always describe the rows rendered below.
 */
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import type { MusicTrack } from '@shared/music/model'
import { Play } from 'lucide-react'
import { Button } from '../../../components/primitives'
import { useLocale } from '../../../lib/i18n'
import { navigateToAddress } from '../../../lib/app-history'
import { musicApi } from '../api'
import { Pager } from '../components/Pager'
import { SongList } from '../components/SongList'
import { musicText } from '../components/labels'
import { useMusicQuery } from '../query'
import { useMusicLibrary } from '../store/library'
import { DetailHero, DetailHeroSkeleton } from './parts/Hero'
import { MusicPageBody, PageError, TrackListSkeleton } from './parts/PageState'
import { playTracks } from './parts/playback'
import { createPagedQueueContinuation } from '../player/queue-continuation'
import { groupAlbumTracksByDisc, orderAlbumTracks } from '../album-order'

const PAGE_SIZE = 50

export interface AlbumPageProps {
  id: string
  source?: string
}

export function AlbumPage({ id, source }: AlbumPageProps): ReactElement {
  const [page, setPage] = useState(1)
  const recentRecorded = useRef<string | null>(null)
  const locale = useLocale()
  const dateFormatter = useMemo(
    () => new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'short', day: 'numeric' }),
    [locale],
  )
  const query = useMusicQuery(
    (signal) => musicApi.album(id, page, PAGE_SIZE, signal, source),
    [id, page, source],
  )

  useEffect(() => {
    setPage(1)
  }, [id])

  const detail = query.data?.album.id === id ? query.data : null
  const orderedTracks = useMemo(() => orderAlbumTracks(detail?.tracks ?? []), [detail?.tracks])
  const discGroups = useMemo(() => groupAlbumTracksByDisc(detail?.tracks ?? []), [detail?.tracks])

  useEffect(() => {
    if (!detail || recentRecorded.current === detail.album.id) return
    recentRecorded.current = detail.album.id
    void useMusicLibrary.getState().touchRecent({
      kind: 'album',
      providerId: detail.album.id,
      name: detail.album.name,
      coverUrl: detail.album.coverUrl,
    })
  }, [detail?.album.id])

  if (!detail) {
    if (query.status === 'error') {
      return (
        <MusicPageBody>
          <PageError error={query.error} onRetry={query.reload} />
        </MusicPageBody>
      )
    }
    return (
      <MusicPageBody>
        <DetailHeroSkeleton />
        <TrackListSkeleton />
      </MusicPageBody>
    )
  }

  const album = detail.album
  const published = Number.isFinite(album.publishTime) && album.publishTime > 0
    ? dateFormatter.format(new Date(album.publishTime))
    : null
  const pageCount = Math.max(1, Math.ceil(detail.total / PAGE_SIZE))
  const playAlbum = (queue: readonly MusicTrack[], track?: MusicTrack): void => {
    const continuation = page < pageCount && queue[0]
      ? createPagedQueueContinuation({
          firstTrackId: queue[0].id,
          initialPage: page,
          initialHasMore: page < pageCount,
          fetchPage: async (nextPage) => {
            const next = await musicApi.album(id, nextPage, PAGE_SIZE, undefined, source)
            return {
              tracks: next.tracks,
              hasMore: nextPage < Math.max(1, Math.ceil(next.total / PAGE_SIZE)),
            }
          },
        })
      : undefined
    playTracks(queue, track, continuation)
  }
  const meta = (
    <>
      {album.artists.length > 0 && <span>{album.artists.join(' / ')}</span>}
      {published && <span>{musicText('music.album.released', { date: published })}</span>}
      <span>{musicText('music.common.track_count', { count: album.trackCount })}</span>
    </>
  )

  return (
    <MusicPageBody>
      {query.status === 'error' && (
        <PageError compact error={query.error} onRetry={query.reload} />
      )}

      <DetailHero
        key={id}
        coverSrc={album.coverUrl}
        eyebrow={musicText('music.album.eyebrow')}
        title={album.name}
        meta={meta}
        description={detail.description}
        actions={(
          <Button
            variant="primary"
            icon={<Play size={14} />}
            disabled={orderedTracks.length === 0}
            onClick={() => playAlbum(orderedTracks)}
          >
            {musicText('music.common.play_all')}
          </Button>
        )}
      />

      <SongList
        {...(discGroups.length > 0
          ? {
              groups: discGroups.map((group) => ({
                key: `disc-${group.disc}`,
                title: musicText('music.album.disc', { number: group.disc }),
                tracks: group.tracks,
              })),
            }
          : { tracks: orderedTracks })}
        loading={query.status === 'loading'}
        onPlay={(track, queue) => playAlbum(queue, track)}
        emptyAction={(
          <Button size="sm" variant="secondary" onClick={() => navigateToAddress('/music')}>
            {musicText('music.common.discover')}
          </Button>
        )}
      />

      <Pager page={page} pageCount={pageCount} onChange={setPage} />
    </MusicPageBody>
  )
}
