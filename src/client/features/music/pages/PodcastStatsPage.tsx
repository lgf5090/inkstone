/** Independent podcast listening statistics; podcasts stay out of music history and scrobbles. */
import { useId, useMemo, type ReactElement } from 'react'
import { ChevronLeft } from 'lucide-react'
import { formatDuration } from '@shared/music/format'
import { Empty } from '../../../components/feedback'
import { musicApi } from '../api'
import { musicPathFor } from '../music-address'
import { useMusicQuery } from '../query'
import { useMusicPlayer } from '../store/player'
import { SongList } from '../components/SongList'
import { SectionHeader } from '../components/SectionHeader'
import { musicText } from '../components/labels'
import { QueryError, onMusicLink, toastFailure } from './parts/P2QueryState'
import { MusicPageBody } from './parts/PageState'

function StatsCard({ label, value }: { label: string; value: string }): ReactElement {
  return (
    <div className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-[var(--sp-4)]">
      <dt className="m-0 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{label}</dt>
      <dd className="m-0 mt-1 text-[length:var(--text-18)] font-semibold tabular-nums text-[var(--text-primary)]">
        {value}
      </dd>
    </div>
  )
}

export function PodcastStatsPage(): ReactElement {
  const headingId = useId()
  const query = useMusicQuery(() => musicApi.podcastStats(), [])
  const stats = query.data
  const recentTracks = useMemo(() => (stats?.recent ?? []).map((item) => item.track), [stats])
  const backHref = musicPathFor({ kind: 'podcast' })

  const play = (track: (typeof recentTracks)[number], queue: readonly (typeof recentTracks)[number][]): void => {
    void useMusicPlayer.getState().playTrack(track, { queue }).catch((error: unknown) => {
      toastFailure(musicText('music.player.error.playback'), error)
    })
  }

  return (
    <MusicPageBody as="section" aria-labelledby={headingId}>
      <div>
        <a
          href={backHref}
          onClick={(event) => onMusicLink(event, backHref)}
          className="inline-flex items-center gap-[var(--sp-1)] rounded-[var(--r-sm)] text-[length:var(--text-12)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
        >
          <ChevronLeft size={14} aria-hidden="true" />
          {musicText('music.podcast.stats.back')}
        </a>
      </div>

      <SectionHeader
        level={1}
        id={headingId}
        title={musicText('music.podcast.stats.title')}
        description={musicText('music.podcast.stats.description')}
      />

      {query.status === 'error' && !stats ? (
        <QueryError
          title={musicText('music.podcast.stats.error')}
          detail={query.error}
          onRetry={query.reload}
        />
      ) : query.status === 'loading' && !stats ? (
        <div className="grid gap-[var(--sp-3)] sm:grid-cols-2 lg:grid-cols-3" role="status" aria-busy="true" aria-label={musicText('common.loading')}>
          {Array.from({ length: 6 }, (_, index) => (
            <div key={index} className="h-[84px] rounded-[var(--r-lg)] bg-[var(--bg-sunken)]" />
          ))}
        </div>
      ) : stats ? (
        <>
          {query.status === 'error' && (
            <QueryError
              title={musicText('music.podcast.stats.error')}
              detail={query.error}
              onRetry={query.reload}
            />
          )}
          <dl className="m-0 grid gap-[var(--sp-3)] sm:grid-cols-2 lg:grid-cols-3">
            <StatsCard label={musicText('music.podcast.stats.tracked')} value={String(stats.tracked)} />
            <StatsCard label={musicText('music.podcast.stats.finished')} value={String(stats.finished)} />
            <StatsCard label={musicText('music.podcast.stats.in_progress')} value={String(stats.inProgress)} />
            <StatsCard label={musicText('music.podcast.stats.listened_time')} value={formatDuration(stats.totalListenedMs)} />
            <StatsCard label={musicText('music.podcast.stats.completion')} value={`${Math.round(stats.completionRate * 100)}%`} />
            <StatsCard label={musicText('music.podcast.stats.later')} value={String(stats.laterCount)} />
          </dl>

          <section aria-label={musicText('music.podcast.stats.recent')} className="flex flex-col gap-[var(--sp-3)]">
            <SectionHeader title={musicText('music.podcast.stats.recent')} />
            {recentTracks.length === 0 ? (
              <Empty
                art="subscriptions"
                compact
                title={musicText('music.podcast.stats.empty')}
                description={musicText('music.podcast.stats.empty_hint')}
              />
            ) : (
              <SongList tracks={recentTracks} onPlay={play} />
            )}
          </section>
        </>
      ) : (
        <Empty
          art="subscriptions"
          title={musicText('music.podcast.stats.empty')}
          description={musicText('music.podcast.stats.empty_hint')}
        />
      )}
    </MusicPageBody>
  )
}
