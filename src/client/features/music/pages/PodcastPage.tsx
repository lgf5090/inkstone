/** Podcasts and radio: category shelves, recommended shows, a show page with episodes, and subscriptions. */
import { useEffect, useId, useMemo, useState, type ReactElement } from 'react'
import { Bell, Check, ChevronLeft } from 'lucide-react'
import { formatPlayCount } from '@shared/music/format'
import type { MusicPage, MusicRadioCategory, MusicRadioSummary } from '@shared/music/api'
import type { MusicTrack } from '@shared/music/model'
import { Empty } from '../../../components/feedback'
import { Button } from '../../../components/primitives'
import { Switch } from '../../../components/form'
import { navigateToAddress } from '../../../lib/app-history'
import { musicApi } from '../api'
import { musicPathFor, type MusicPage as MusicAddress } from '../music-address'
import { useMusicQuery, type MusicQueryState } from '../query'
import { useMusicLibrary } from '../store/library'
import { useMusicPlayer } from '../store/player'
import { useUi } from '../../../store/ui'
import { Pager } from '../components/Pager'
import { SectionHeader } from '../components/SectionHeader'
import { SongList } from '../components/SongList'
import { MusicFilterChips, type MusicTabItem } from '../components/Tabs'
import { musicText } from '../components/labels'
import { MediaCard, MediaGridSkeleton } from './parts/P2MediaCard'
import { DetailHero } from './parts/Hero'
import {
  QueryError,
  formatCount,
  onMusicLink,
  toastFailure,
} from './parts/P2QueryState'
import { MusicPageBody } from './parts/PageState'
import { PodcastStatsPage } from './PodcastStatsPage'

const PAGE_SIZE = 30
const DISCOVER_TAB = 'discover'
const UNFINISHED_TAB = 'unfinished'
const LATER_TAB = 'later'

export function PodcastPage({ page }: { page: MusicAddress }): ReactElement {
  if (page.kind === 'podcastStats') return <PodcastStatsPage />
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
  const categoryTab = tab !== DISCOVER_TAB && tab !== UNFINISHED_TAB && tab !== LATER_TAB
  const hot = useMusicQuery(
    () => musicApi.radioHot(tab, pageIndex, PAGE_SIZE),
    [tab, pageIndex],
    { enabled: categoryTab },
  )
  const categoryItems: MusicRadioCategory[] = categories.data?.items ?? []
  const tabs: MusicTabItem<string>[] = [
    { value: DISCOVER_TAB, label: musicText('music.common.discover') },
    { value: UNFINISHED_TAB, label: musicText('music.podcast.tab.unfinished') },
    { value: LATER_TAB, label: musicText('music.podcast.tab.later') },
    ...categoryItems.map((category) => ({ value: category.id, label: category.name })),
  ]
  const selectedName = categoryItems.find((category) => category.id === tab)?.name ?? ''

  return (
    <MusicPageBody as="section" aria-labelledby={headingId}>
      <SectionHeader
        level={1}
        id={headingId}
        title={musicText('music.page.podcast')}
        description={musicText('music.podcast.list_description')}
        action={{
          label: musicText('music.podcast.stats_link'),
          onClick: () => navigateToAddress(musicPathFor({ kind: 'podcastStats' })),
        }}
      />

      <MusicFilterChips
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
      ) : tab === UNFINISHED_TAB ? (
        <PodcastUnfinishedShelf />
      ) : tab === LATER_TAB ? (
        <PodcastLaterShelf />
      ) : (
        <PodcastCategoryShelf
          name={selectedName}
          query={hot}
          pageIndex={pageIndex}
          onPage={setPageIndex}
        />
      )}
    </MusicPageBody>
  )
}

function PodcastUnfinishedShelf(): ReactElement {
  const query = useMusicQuery(() => musicApi.podcastUnfinished(), [])
  const items = query.data?.items ?? []
  const tracks = useMemo(() => items.map((item) => item.track), [items])

  const play = (track: MusicTrack, queue: readonly MusicTrack[]): void => {
    void useMusicPlayer.getState().playTrack(track, { queue }).catch((error: unknown) => {
      toastFailure(musicText('music.player.error.playback'), error)
    })
  }

  return (
    <section aria-label={musicText('music.podcast.unfinished.title')} className="flex flex-col gap-[var(--sp-4)]">
      <SectionHeader
        title={musicText('music.podcast.unfinished.title')}
        description={musicText('music.podcast.unfinished.description', { count: items.length })}
      />
      {query.status === 'error' && !query.data ? (
        <QueryError
          title={musicText('music.podcast.unfinished.empty')}
          detail={query.error}
          onRetry={query.reload}
        />
      ) : query.status === 'loading' && !query.data ? (
        <SongList loading onPlay={() => undefined} />
      ) : tracks.length === 0 ? (
        <Empty
          art="subscriptions"
          title={musicText('music.podcast.unfinished.empty')}
          description={musicText('music.podcast.unfinished.empty_hint')}
        />
      ) : (
        <>
          {query.status === 'error' && (
            <QueryError
              title={musicText('music.podcast.unfinished.empty')}
              detail={query.error}
              onRetry={query.reload}
            />
          )}
          <SongList tracks={tracks} onPlay={play} />
        </>
      )}
    </section>
  )
}

function PodcastLaterShelf(): ReactElement {
  const query = useMusicQuery(() => musicApi.podcastLater(), [])
  const items = query.data?.items ?? []
  const tracks = useMemo(() => items.map((item) => item.track), [items])

  const play = (track: MusicTrack, queue: readonly MusicTrack[]): void => {
    void useMusicPlayer.getState().playTrack(track, { queue }).catch((error: unknown) => {
      toastFailure(musicText('music.player.error.playback'), error)
    })
  }

  const remove = (track: MusicTrack): void => {
    const programId = track.programId ?? track.id
    void musicApi.removePodcastLater(programId).then(() => {
      useUi.getState().toast({ title: musicText('music.podcast.later.removed'), tone: 'success' })
      void query.reload()
    }).catch((error: unknown) => {
      toastFailure(musicText('music.podcast.later.remove_failed'), error)
    })
  }

  return (
    <section aria-label={musicText('music.podcast.later.title')} className="flex flex-col gap-[var(--sp-4)]">
      <SectionHeader
        title={musicText('music.podcast.later.title')}
        description={musicText('music.podcast.later.description', { count: items.length })}
      />
      {query.status === 'error' && !query.data ? (
        <QueryError
          title={musicText('music.podcast.later.empty')}
          detail={query.error}
          onRetry={query.reload}
        />
      ) : query.status === 'loading' && !query.data ? (
        <SongList loading onPlay={() => undefined} />
      ) : tracks.length === 0 ? (
        <Empty
          art="subscriptions"
          title={musicText('music.podcast.later.empty')}
          description={musicText('music.podcast.later.empty_hint')}
        />
      ) : (
        <>
          {query.status === 'error' && (
            <QueryError
              title={musicText('music.podcast.later.empty')}
              detail={query.error}
              onRetry={query.reload}
            />
          )}
          <SongList
            tracks={tracks}
            onPlay={play}
            extraMenuItemsFor={(track) => [{
              id: 'podcast-later-remove',
              label: musicText('music.podcast.later.remove'),
              onSelect: () => remove(track),
            }]}
          />
        </>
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
    const [detail, subscriptions, watches, later] = await Promise.all([
      musicApi.radio(id, pageIndex, PAGE_SIZE),
      musicApi.subscriptions(),
      musicApi.podcastWatch(),
      musicApi.podcastLater(),
    ])
    return { detail, subscriptions, watches, later }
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
    await useMusicPlayer.getState().playTrack(track, { queue })
    if (radio) {
      void useMusicLibrary.getState().touchRecent({
        kind: 'radio',
        providerId: radio.id,
        name: radio.name,
        coverUrl: radio.coverUrl,
      })
    }
  }

  const laterItems = query.data?.later.items ?? []
  const toggleLater = (track: MusicTrack): void => {
    const programId = track.programId ?? track.id
    const saved = laterItems.some((item) => item.programId === programId)
    const request = saved
      ? musicApi.removePodcastLater(programId)
      : musicApi.addPodcastLater(programId, track)
    void request.then(() => {
      useUi.getState().toast({
        title: musicText(saved ? 'music.podcast.later.removed' : 'music.podcast.later.added'),
        tone: 'success',
      })
      void query.reload()
    }).catch((error: unknown) => {
      toastFailure(musicText(saved ? 'music.podcast.later.remove_failed' : 'music.podcast.later.add_failed'), error)
    })
  }

  const backHref = musicPathFor({ kind: 'podcast' })

  return (
    <MusicPageBody as="section" aria-label={musicText('music.page.podcast_detail')}>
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

          <DetailHero
            coverSrc={radio.coverUrl}
            coverShape="round"
            eyebrow={musicText('music.page.podcast')}
            title={radio.name}
            description={radio.description}
            meta={(
              <>
                <span>{musicText('music.podcast.program_count', { count: total || radio.programCount })}</span>
                <span aria-hidden="true">·</span>
                <span>{musicText('music.podcast.subscriber_count', { count: formatPlayCount(radio.subscriberCount) })}</span>
              </>
            )}
            actions={(
              <Button
                variant={isSubscribed ? 'secondary' : 'primary'}
                loading={saving}
                icon={isSubscribed ? <Check size={14} /> : <Bell size={14} />}
                onClick={() => { void toggleSubscription() }}
              >
                {musicText(isSubscribed ? 'music.podcast.unsubscribe' : 'music.podcast.subscribe')}
              </Button>
            )}
          />
          {isSubscribed && subscription && (
            <section aria-label={musicText('music.podcast.notify_updates')} className="flex flex-col gap-[var(--sp-2)] rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-[var(--sp-4)]">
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
            </section>
          )}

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
                  extraMenuItemsFor={(track) => {
                    const programId = track.programId ?? track.id
                    const saved = laterItems.some((item) => item.programId === programId)
                    return [{
                      id: 'podcast-later-toggle',
                      label: musicText(saved ? 'music.podcast.later.remove' : 'music.podcast.later.add'),
                      onSelect: () => toggleLater(track),
                    }]
                  }}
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
    </MusicPageBody>
  )
}
