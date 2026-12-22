import { useEffect, useMemo, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import type { YouTubeVideo } from '@shared/youtube/model'
import type { YouTubeFeedResponse, YouTubeFeedVideo } from '@shared/youtube/feed'
import { t } from '../../../lib/i18n'
import { Button } from '../../../components/primitives'
import { Empty, LoadingBlock } from '../../../components/feedback'
import { fetchSubscriptionFeed } from '../api'
import { messageOf } from '../errors'
import { useYoutubeStore } from '../store'
import { VideoRow } from './VideoRow'
import { matchesVideoQuery } from './popular-filter'

export function SubscriptionFeed({
  query = '',
  refreshKey,
  selectedId,
  onSelect,
  onSummary,
  onBusyChange,
}: {
  query?: string
  refreshKey: number
  selectedId: string | null
  onSelect: (video: YouTubeVideo) => void
  onSummary: (shown: number, total: number) => void
  onBusyChange: (busy: boolean) => void
}) {
  const library = useYoutubeStore((state) => state.library)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [feed, setFeed] = useState<YouTubeFeedResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    setStatus('loading')
    setError(null)
    onBusyChange(true)
    void fetchSubscriptionFeed(controller.signal)
      .then((next) => {
        if (controller.signal.aborted) return
        setFeed(next)
        setStatus('ready')
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return
        setError(messageOf(cause))
        setStatus('error')
      })
      .finally(() => {
        if (!controller.signal.aborted) onBusyChange(false)
      })
    return () => {
      controller.abort()
      onBusyChange(false)
    }
  }, [onBusyChange, refreshKey, retry])

  const videos = useMemo(() => {
    const rows = (feed?.channels ?? []).flatMap((channel) => channel.items.map((item) => ({ channel, video: toVideo(item) })))
    rows.sort((left, right) => Date.parse(right.video.publishedAt) - Date.parse(left.video.publishedAt))
    return rows
  }, [feed])
  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return videos
    return videos.filter(({ video }) => matchesVideoQuery(video, needle))
  }, [query, videos])
  const savedById = useMemo(() => new Map(library.videos.map((row) => [row.id, row])), [library.videos])

  useEffect(() => {
    onSummary(visible.length, videos.length)
  }, [onSummary, visible.length, videos.length])

  if (status === 'loading') return <LoadingBlock />
  if (status === 'error') {
    return (
      <Empty
        art="search"
        title={t('youtube.failed')}
        description={error ?? undefined}
        action={<Button size="sm" icon={<RefreshCw size={13} />} onClick={() => setRetry((value) => value + 1)}>{t('youtube.retry')}</Button>}
      />
    )
  }

  const channelErrors = feed?.channels.filter((channel) => channel.error) ?? []
  if (!videos.length && !channelErrors.length) {
    return <Empty art="subscriptions" title={t('youtube.feed.empty')} compact />
  }
  if (!visible.length) {
    return (
      <div className="flex h-full min-h-0 flex-col overflow-y-auto">
        {channelErrors.map((channel) => (
          <div key={channel.channelId} role="status" className="border-b border-[var(--border-subtle)] px-3 py-2 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
            {t('youtube.feed.channel_error', { channel: channel.title, message: channel.error?.message ?? '' })}
          </div>
        ))}
        <Empty art="search" title={t('youtube.empty.search')} compact />
      </div>
    )
  }

  return (
    <div className="h-full min-h-0 overflow-y-auto">
      {feed?.truncated && (
        <p className="border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-3 py-1.5 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
          {t('youtube.feed.truncated')}
        </p>
      )}
      {channelErrors.map((channel) => (
        <div key={channel.channelId} role="status" className="border-b border-[var(--border-subtle)] px-3 py-2 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
          {t('youtube.feed.channel_error', { channel: channel.title, message: channel.error?.message ?? '' })}
        </div>
      ))}
      <ul role="list" className="divide-y divide-[var(--border-subtle)]">
        {visible.map(({ channel, video }) => (
          <VideoRow
            key={`${channel.channelId}:${video.id}`}
            video={video}
            saved={savedById.get(video.id)}
            allTags={library.tags}
            selected={video.id === selectedId}
            onSelect={onSelect}
            readOnly
          />
        ))}
      </ul>
    </div>
  )
}

function toVideo(item: YouTubeFeedVideo): YouTubeVideo {
  return {
    ...item,
    duration: '',
    viewCount: 0,
    likeCount: 0,
    commentCount: 0,
    tags: [],
    categoryId: '',
    isLive: false,
  }
}
