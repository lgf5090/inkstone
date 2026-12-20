/** Podcasts and radio: category shelves, recommended shows, a show page with episodes, and subscriptions. */
import { useEffect, useId, useState, type ReactElement } from 'react'
import { Bell, BellOff, ChevronLeft } from 'lucide-react'
import { formatPlayCount } from '@shared/music/format'
import type { MusicPage, MusicRadioCategory, MusicRadioSummary } from '@shared/music/api'
import type { MusicTrack } from '@shared/music/model'
import { Empty } from '../../../components/feedback'
import { Button } from '../../../components/primitives'
import { Switch } from '../../../components/form'
import { musicApi } from '../api'
import { musicPathFor, type MusicPage as MusicAddress } from '../music-address'
import { useMusicQuery, type MusicQueryState } from '../query'
import { useMusicLibrary } from '../store/library'
import { useMusicPlayer } from '../store/player'
import { useUi } from '../../../store/ui'
import { Cover } from '../components/Cover'
import { Pager } from '../components/Pager'
import { SectionHeader } from '../components/SectionHeader'
import { SongList } from '../components/SongList'
import { MusicTabs, type MusicTabItem } from '../components/Tabs'
import { musicText } from '../components/labels'
import { MediaCard, MediaGridSkeleton } from './parts/P2MediaCard'
import {
  PAGE_STACK,
  QueryError,
  formatCount,
  onMusicLink,
  toastFailure,
} from './parts/P2QueryState'
import { logger } from '../logger'

const PAGE_SIZE = 30
const DISCOVER_TAB = 'discover'

export function PodcastPage({ page }: { page: MusicAddress }): ReactElement {
  if (page.kind === 'podcastDetail') return <PodcastDetailPage key={page.id} id={page.id} />
  return <PodcastListPage />
}

function PodcastListPage(): ReactElement {
  const [tab, setTab] = useState<string>(DISCOVER_TAB)
  const [pageIndex, setPageIndex] = useState(1)
  const headingId = useId()
  const categories = useMusicQuery(() => musicApi.radioCategories(), [])
  const recommended = useMusicQuery(() => musicApi.radioRecommend(), [], {
    enabled: tab === DISCOVER_TAB,
  })
  const hot = useMusicQuery(
    () => musicApi.radioHot(tab, pageIndex, PAGE_SIZE),
    [tab, pageIndex],
    { enabled: tab !== DISCOVER_TAB },
  )
  const categoryItems: MusicRadioCategory[] = categories.data?.items ?? []
  const tabs: MusicTabItem<string>[] = [
    { value: DISCOVER_TAB, label: musicText('music.common.discover') },
    ...categoryItems.map((category) => ({ value: category.id, label: category.name })),
  ]
  const selectedName = categoryItems.find((category) => category.id === tab)?.name ?? ''

  return (
    <section aria-labelledby={headingId} className={PAGE_STACK}>
      <SectionHeader
        level={1}
        id={headingId}
        title={musicText('music.page.podcast')}
        description={musicText('music.podcast.list_description')}
      />

      <MusicTabs
        value={tab}
        items={tabs}
        label={musicText('music.podcast.categories_label')}
        onChange={(next) => {
          setTab(next)
          setPageIndex(1)
        }}
      />

      {categories.status === 'error' && (
        <QueryError
          title={musicText('music.podcast.categories_error')}
          detail={categories.error}
          onRetry={categories.reload}
        />
      )}

      {tab === DISCOVER_TAB ? (
        <section aria-label={musicText('music.podcast.recommended')} className="flex flex-col gap-[var(--sp-4)]">
          <SectionHeader
            title={musicText('music.podcast.recommended')}
            description={musicText('music.podcast.recommended_hint')}
          />
          {recommended.status === 'error' && !recommended.data ? (
            <QueryError
              title={musicText('music.podcast.error')}
              detail={recommended.error}
              onRetry={recommended.reload}
            />
          ) : recommended.status === 'loading' && !recommended.data ? (
            <MediaGridSkeleton count={10} />
          ) : (recommended.data?.items.length ?? 0) === 0 ? (
            <Empty
              art="subscriptions"
              title={musicText('music.podcast.empty')}
              description={musicText('music.podcast.empty_hint')}
            />
          ) : (
            <>
              {recommended.status === 'error' && (
                <QueryError
                  title={musicText('music.podcast.error')}
                  detail={recommended.error}
                  onRetry={recommended.reload}
                />
              )}
              <div className="music-card-grid">
                {(recommended.data?.items ?? []).map((item) => (
                  <PodcastCard key={item.id} item={item} />
                ))}
              </div>
            </>
          )}
        </section>
      ) : (
        <PodcastCategoryShelf
          name={selectedName}
          query={hot}
          pageIndex={pageIndex}
          onPage={setPageIndex}
        />
      )}
    </section>
  )
}

function PodcastCategoryShelf({
  name,
  query,
  pageIndex,
  onPage,
}: {
  name: string
  query: MusicQueryState<MusicPage<MusicRadioSummary>>
  pageIndex: number
  onPage: (page: number) => void
}): ReactElement {
  const items = query.data?.items ?? []
  const total = query.data?.total ?? 0
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE))
  return (
    <section aria-label={name} className="flex flex-col gap-[var(--sp-4)]">
      {query.status === 'error' && !query.data ? (
        <QueryError
          title={musicText('music.podcast.error')}
          detail={query.error}
          onRetry={query.reload}
        />
      ) : query.status === 'loading' && !query.data ? (
        <MediaGridSkeleton count={10} />
      ) : items.length === 0 ? (
        <Empty
          art="subscriptions"
          title={musicText('music.podcast.category_empty')}
          description={musicText('music.podcast.category_empty_hint')}
        />
      ) : (
        <>
          {query.status === 'error' && (
            <QueryError
              title={musicText('music.podcast.error')}
              detail={query.error}
              onRetry={query.reload}
            />
          )}
          <div className="music-card-grid">
            {items.map((item) => (
              <PodcastCard key={item.id} item={item} />
            ))}
          </div>
          <Pager page={pageIndex} pageCount={pageCount} onChange={onPage} />
        </>
      )}
    </section>
  )
}

function PodcastCard({ item }: { item: MusicRadioSummary }): ReactElement {
  const meta = [
    musicText('music.podcast.program_count', { count: item.programCount }),
    item.subscriberCount > 0
      ? musicText('music.podcast.subscriber_count', { count: formatPlayCount(item.subscriberCount) })
      : '',
  ].filter(Boolean).join(' · ')
  return (
    <MediaCard
      href={musicPathFor({ kind: 'podcastDetail', id: item.id })}
      title={item.name}
      meta={meta}
      coverUrl={item.coverUrl}
    />
  )
}

function PodcastDetailPage({ id }: { id: string }): ReactElement {
  const [pageIndex, setPageIndex] = useState(1)
  const [subscribed, setSubscribed] = useState<boolean | null>(null)
  const [watchPatch, setWatchPatch] = useState<{ notifyEnabled?: boolean; autoCache?: boolean }>({})
  const [saving, setSaving] = useState(false)
  const [watchSaving, setWatchSaving] = useState(false)
  const query = useMusicQuery(async () => {
    const [detail, subscriptions, watches] = await Promise.all([
      musicApi.radio(id, pageIndex, PAGE_SIZE),
      musicApi.subscriptions(),
      musicApi.podcastWatch(),
    ])
    return { detail, subscriptions, watches }
  }, [id, pageIndex])

  useEffect(() => {
    setSubscribed(null)
    setWatchPatch({})
  }, [id])

  const radio = query.data?.detail.radio
  const programs = query.data?.detail.programs ?? []
  const total = query.data?.detail.total ?? 0
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const isSubscribed = subscribed ?? Boolean(
    radio && query.data?.subscriptions.items.some(
      (entry) => entry.kind === 'radio' && entry.providerId === radio.id,
    ),
  )
  const subscription = radio
    ? query.data?.subscriptions.items.find((entry) => entry.kind === 'radio' && entry.providerId === radio.id) ?? null
    : null
  const watch = subscription
    ? query.data?.watches.items.find((entry) => entry.subscriptionId === subscription.id) ?? null
    : null
  const notifyEnabled = watchPatch.notifyEnabled ?? watch?.notifyEnabled ?? false
  const autoCache = watchPatch.autoCache ?? watch?.autoCache ?? false

  const toggleWatch = async (patch: { notifyEnabled?: boolean; autoCache?: boolean }): Promise<void> => {
    if (!subscription) return
    const previous = watchPatch
    setWatchPatch((current) => ({ ...current, ...patch }))
    setWatchSaving(true)
    try {
      const answer = await musicApi.updatePodcastWatch(subscription.id, patch)
      setWatchPatch({ notifyEnabled: answer.watch.notifyEnabled, autoCache: answer.watch.autoCache })
    } catch (error) {
      setWatchPatch(previous)
      toastFailure(musicText('music.podcast.watch_failed'), error)
    } finally {
      setWatchSaving(false)
    }
  }

  const toggleSubscription = async (): Promise<void> => {
    if (!radio) return
    const next = !isSubscribed
    setSaving(true)
    try {
      await musicApi.subscribeRadio(radio.id, next)
      setSubscribed(next)
      setWatchPatch({})
      void query.reload()
      useUi.getState().toast({
        title: musicText(
          next ? 'music.podcast.subscribed_toast' : 'music.podcast.unsubscribed_toast',
          { name: radio.name },
        ),
        tone: 'success',
      })
    } catch (error) {
      toastFailure(musicText('music.podcast.subscribe_failed'), error)
    } finally {
      setSaving(false)
    }
  }

  const playProgram = async (track: MusicTrack, queue: readonly MusicTrack[]): Promise<void> => {
    const player = useMusicPlayer.getState()
    const programId = track.programId ?? track.id
    let resumeMs = 0
    try {
      const answer = await musicApi.podcastProgress(programId)
      if (answer.progress && answer.progress.positionMs > 1_000) {
        const duration = answer.progress.durationMs || track.durationMs
        if (duration <= 0 || answer.progress.positionMs < duration - 5_000) resumeMs = answer.progress.positionMs
      }
    } catch (error) {
      logger.warn('music/pages/PodcastPage', '[inkstone] Podcast progress could not be read; starting from the beginning:', error)
    }
    await player.playTrack(track, { queue })
    if (resumeMs > 0) player.seek(resumeMs)
    if (radio) {
      void useMusicLibrary.getState().touchRecent({
        kind: 'radio',
        providerId: radio.id,
        name: radio.name,
        coverUrl: radio.coverUrl,
      })
    }
  }

  const currentTrack = useMusicPlayer((state) => state.queue.tracks[state.queue.index] ?? null)
  const playerStatus = useMusicPlayer((state) => state.status)
  useEffect(() => {
    if (!currentTrack || currentTrack.kind !== 'podcast' || playerStatus !== 'playing') return
    const programId = currentTrack.programId ?? currentTrack.id
    const save = (): void => {
      const state = useMusicPlayer.getState()
      if (state.queue.tracks[state.queue.index]?.id !== currentTrack.id) return
      void musicApi.savePodcastProgress(programId, state.positionMs, state.durationMs).catch((error: unknown) => {
        logger.warn('music/pages/PodcastPage', '[inkstone] Podcast progress could not be saved:', error)
      })
    }
    const timer = window.setInterval(save, 10_000)
    return () => {
      window.clearInterval(timer)
      save()
    }
  }, [currentTrack?.id, playerStatus])

  const backHref = musicPathFor({ kind: 'podcast' })

  return (
    <section aria-label={musicText('music.page.podcast_detail')} className={PAGE_STACK}>
      <div>
        <a
          href={backHref}
          onClick={(event) => onMusicLink(event, backHref)}
          className="inline-flex items-center gap-[var(--sp-1)] rounded-[var(--r-sm)] text-[length:var(--text-12)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
        >
          <ChevronLeft size={14} aria-hidden="true" />
          {musicText('music.podcast.back')}
        </a>
      </div>

      {query.status === 'error' && !query.data ? (
        <QueryError
          title={musicText('music.podcast.detail_error')}
          detail={query.error}
          onRetry={query.reload}
        />
      ) : query.status === 'loading' && !query.data ? (
        <div className="flex flex-col gap-[var(--sp-4)]" role="status" aria-busy="true" aria-label={musicText('common.loading')}>
          <div className="music-hero">
            <div className="size-[160px] rounded-[var(--r-lg)] bg-[var(--bg-sunken)]" />
            <div className="flex flex-1 flex-col gap-[var(--sp-3)]">
              <div className="h-[24px] w-2/3 rounded-[var(--r-sm)] bg-[var(--bg-sunken)]" />
              <div className="h-[12px] w-1/2 rounded-[var(--r-sm)] bg-[var(--bg-sunken)]" />
              <div className="h-[32px] w-32 rounded-[var(--r-md)] bg-[var(--bg-sunken)]" />
            </div>
          </div>
          <SongList loading onPlay={() => undefined} />
        </div>
      ) : radio ? (
        <>
          {query.status === 'error' && (
            <QueryError title={musicText('music.podcast.detail_error')} detail={query.error} onRetry={query.reload} />
          )}

          <header className="music-hero">
            <Cover src={radio.coverUrl || undefined} size="lg" radius="lg" />
            <div className="music-hero__text">
              <h1 className="music-hero__title">{radio.name}</h1>
              {radio.description && (
                <p className="music-hero__description line-clamp-4">{radio.description}</p>
              )}
              <p className="flex flex-wrap items-center gap-[var(--sp-2)] text-[length:var(--text-11-5)] tabular text-[var(--text-tertiary)]">
                <span>{musicText('music.podcast.program_count', { count: total || radio.programCount })}</span>
                <span aria-hidden="true">·</span>
                <span>
                  {musicText('music.podcast.subscriber_count', {
                    count: formatPlayCount(radio.subscriberCount),
                  })}
                </span>
              </p>
              <div>
                <Button
                  variant={isSubscribed ? 'secondary' : 'primary'}
                  loading={saving}
                  icon={isSubscribed ? <BellOff size={14} /> : <Bell size={14} />}
                  onClick={() => {
                    void toggleSubscription()
                  }}
                >
                  {musicText(isSubscribed ? 'music.podcast.unsubscribe' : 'music.podcast.subscribe')}
                </Button>
              </div>
              {isSubscribed && subscription && (
                <div className="flex flex-col gap-[var(--sp-2)]">
                  <div className="flex items-center justify-between gap-[var(--sp-3)]">
                    <span className="min-w-0">
                      <span className="block text-[length:var(--text-12-5)] font-medium text-[var(--text-primary)]">{musicText('music.podcast.notify_updates')}</span>
                      <span className="block text-[length:var(--text-11)] text-[var(--text-tertiary)]">{musicText('music.podcast.notify_updates_hint')}</span>
                    </span>
                    <Switch checked={notifyEnabled} disabled={watchSaving} label={musicText('music.podcast.notify_updates')} onChange={(next) => { void toggleWatch({ notifyEnabled: next }) }} />
                  </div>
                  <div className="flex items-center justify-between gap-[var(--sp-3)]">
                    <span className="min-w-0">
                      <span className="block text-[length:var(--text-12-5)] font-medium text-[var(--text-primary)]">{musicText('music.podcast.auto_cache')}</span>
                      <span className="block text-[length:var(--text-11)] text-[var(--text-tertiary)]">{musicText('music.podcast.auto_cache_hint')}</span>
                    </span>
                    <Switch checked={autoCache} disabled={watchSaving} label={musicText('music.podcast.auto_cache')} onChange={(next) => { void toggleWatch({ autoCache: next }) }} />
                  </div>
                </div>
              )}
            </div>
          </header>

          <section aria-label={musicText('music.podcast.programs')} className="flex flex-col gap-[var(--sp-3)]">
            <SectionHeader
              title={musicText('music.podcast.programs')}
              description={musicText('music.podcast.program_total', { count: formatCount(total) })}
            />
            {programs.length === 0 ? (
              <Empty
                art="subscriptions"
                compact
                title={musicText('music.podcast.no_programs')}
                description={musicText('music.podcast.no_programs_hint')}
              />
            ) : (
              <>
                <SongList
                  tracks={programs}
                  loading={query.status === 'loading'}
                  onPlay={(track, queue) => {
                    void playProgram(track, queue).catch((error: unknown) => {
                      toastFailure(musicText('music.player.error.playback'), error)
                    })
                  }}
                />
                <Pager page={pageIndex} pageCount={pageCount} onChange={setPageIndex} />
              </>
            )}
          </section>
        </>
      ) : (
        <Empty
          art="select"
          title={musicText('music.podcast.detail_error')}
          description={musicText('music.podcast.detail_empty_hint')}
        />
      )}
    </section>
  )
}
