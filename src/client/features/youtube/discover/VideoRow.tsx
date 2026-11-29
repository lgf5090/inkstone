import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, Copy, Eye, ExternalLink, Heart, MessageCircle, Pin, Play, ThumbsUp, TriangleAlert } from 'lucide-react'
import type { SavedYouTubeVideo, YouTubeTag, YouTubeVideo } from '@shared/youtube/model'
import { formatCount, formatPublished, isShortVideo, isUpcomingVideo, parseDuration } from '@shared/youtube/model'
import { cn } from '../../../lib/cn'
import { getLocale, t } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import { IconButton } from '../../../components/primitives'
import { Checkbox } from '../../../components/form'
import { Menu, useContextMenu, type MenuItem } from '../../../components/overlay'
import { TagAssignBar } from '../tags/TagAssignBar'
import { thumbnailUrl } from '../api'
import { useYoutubeStore } from '../store'

export function VideoRow({
  video,
  saved,
  allTags,
  selected,
  onSelect,
  checked,
  onCheckedChange,
  readOnly = false,
}: {
  video: YouTubeVideo
  saved?: SavedYouTubeVideo
  allTags: YouTubeTag[]
  selected: boolean
  onSelect: (video: YouTubeVideo) => void
  checked?: boolean
  onCheckedChange?: (checked: boolean) => void
  readOnly?: boolean
}) {
  const saveVideo = useYoutubeStore((state) => state.saveVideo)
  const [sourceIndex, setSourceIndex] = useState(0)
  const [copied, setCopied] = useState(false)
  const menu = useContextMenu()
  const copyTimer = useRef(0)

  useEffect(() => () => window.clearTimeout(copyTimer.current), [])
  useEffect(() => setSourceIndex(0), [video.id])

  const sources = useMemo(
    () => [
      thumbnailUrl(video.id),
      proxiedImageUrl(video.thumbnailUrl),
      proxiedImageUrl(video.thumbnailHighUrl),
    ].filter((src): src is string => Boolean(src)),
    [video.id, video.thumbnailUrl, video.thumbnailHighUrl],
  )
  const imageSrc = sources[sourceIndex]
  const advanceImageSource = () => {
    if (sourceIndex >= sources.length - 1) return
    if (sourceIndex === 0) {
      console.warn('[youtube] same-origin thumbnail failed; using the proxied remote fallback', video.id)
    }
    setSourceIndex((index) => index + 1)
  }
  const duration = parseDuration(video.duration) || (/^\d+(?::\d{2}){1,2}$/.test(video.duration) ? video.duration : '')
  const upcoming = isUpcomingVideo(video)
  const shorts = isShortVideo(video)
  const published = formatPublished(video.publishedAt, getLocale())
  const assignedTags = useMemo(() => {
    const assigned = new Set(saved?.tagIds ?? [])
    return allTags.filter((tag) => assigned.has(tag.id))
  }, [allTags, saved?.tagIds])

  const fail = (error: unknown) => {
    useUi.getState().toast({
      title: t('youtube.failed'),
      description: error instanceof Error ? error.message : String(error),
      tone: 'danger',
    })
  }

  const togglePin = () => {
    void saveVideo(video, { pinned: !saved?.pinned }).catch(fail)
  }

  const toggleFavorite = () => {
    void saveVideo(video, { favorited: !saved?.favorited }).catch(fail)
  }

  const toggleTag = (tagId: string) => {
    const current = saved?.tagIds ?? []
    const tagIds = current.includes(tagId) ? current.filter((id) => id !== tagId) : [...current, tagId]
    void saveVideo(video, { tagIds }).catch(fail)
  }

  const copy = async () => {
    const link = `https://www.youtube.com/watch?v=${encodeURIComponent(video.id)}`
    try {
      if (!navigator.clipboard?.writeText) {
        useUi.getState().toast({
          title: t('youtube.failed'),
          description: t('youtube.video.copy'),
          tone: 'danger',
        })
        return
      }
      await navigator.clipboard.writeText(link)
      setCopied(true)
      window.clearTimeout(copyTimer.current)
      copyTimer.current = window.setTimeout(() => setCopied(false), 1500)
    } catch (error) {
      fail(error)
    }
  }

  const link = `https://www.youtube.com/watch?v=${encodeURIComponent(video.id)}`
  const items: MenuItem[] = [
    {
      id: 'pin',
      label: saved?.pinned ? t('youtube.video.unpin') : t('youtube.video.pin'),
      icon: <Pin size={13} />,
      onSelect: togglePin,
    },
    {
      id: 'favorite',
      label: saved?.favorited ? t('youtube.video.unfavorite') : t('youtube.video.favorite'),
      icon: <Heart size={13} />,
      onSelect: toggleFavorite,
    },
    {
      id: 'copy',
      label: copied ? t('youtube.video.copied') : t('youtube.video.copy'),
      icon: <Copy size={13} />,
      onSelect: () => { void copy() },
    },
    {
      id: 'open',
      label: t('youtube.detail.open'),
      icon: <ExternalLink size={13} />,
      onSelect: () => window.open(link, '_blank', 'noopener'),
    },
  ]

  return (
    <li
      id={`youtube-video-${video.id}`}
      onContextMenu={readOnly ? undefined : (event) => {
        menu.onContextMenu(event)
      }}
      className={cn(
        'yt-row group relative flex gap-3 px-2 py-2 transition-colors duration-[var(--dur-fast)] [content-visibility:auto] [contain-intrinsic-size:auto_180px]',
        selected ? 'bg-[var(--bg-hover)]' : 'hover:bg-[var(--bg-hover)]',
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'absolute inset-y-0 left-0 w-0.5 rounded-[var(--r-full)]',
          selected ? 'bg-[var(--youtube-brand)]' : 'bg-transparent',
        )}
      />
      <button
        type="button"
        aria-label={t('youtube.video.select', { title: video.title })}
        aria-current={selected ? 'true' : undefined}
        onClick={() => onSelect(video)}
        className="absolute inset-0 z-0 rounded-[var(--r-sm)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
      />
      <div className="pointer-events-none relative z-10 flex min-w-0 flex-1 gap-3">
        <div className="relative aspect-video w-28 shrink-0 overflow-hidden rounded-[var(--r-sm)] bg-[var(--bg-hover)] @xl:w-32">
          {imageSrc ? (
            <img
              src={imageSrc}
              alt=""
              loading="lazy"
              referrerPolicy="no-referrer"
              onError={advanceImageSource}
              className="size-full object-cover"
            />
          ) : (
            <span className="flex size-full items-center justify-center text-[var(--text-quaternary)]">
              <Play size={20} aria-hidden="true" />
            </span>
          )}
          {sourceIndex > 0 && imageSrc && (
            <span
              role="status"
              title={t('youtube.failed')}
              className="absolute top-1 right-1 rounded-[var(--r-xs)] bg-[var(--yt-scrim)] p-0.5 text-[var(--yt-scrim-fg)]"
            >
              <TriangleAlert size={12} aria-hidden="true" />
              <span className="sr-only">{t('youtube.failed')}</span>
            </span>
          )}
          <div className="absolute top-1 left-1 flex flex-col items-start gap-1">
            {video.isLive && (
              <span className="rounded-[var(--r-xs)] bg-[var(--yt-scrim)] px-1 text-[length:var(--text-10)] font-semibold text-[var(--yt-scrim-fg)]">
                {t('youtube.video.live')}
              </span>
            )}
            {upcoming && (
              <span className="rounded-[var(--r-xs)] bg-[var(--yt-scrim)] px-1 text-[length:var(--text-10)] font-semibold text-[var(--yt-scrim-fg)]">
                {t('youtube.video.upcoming')}
              </span>
            )}
            {shorts && (
              <span className="rounded-[var(--r-xs)] bg-[var(--yt-scrim)] px-1 text-[length:var(--text-10)] font-semibold text-[var(--yt-scrim-fg)]">
                {t('youtube.video.shorts')}
              </span>
            )}
          </div>
          {duration && !video.isLive && (
            <span className="tabular absolute right-1 bottom-1 rounded-[var(--r-xs)] bg-[var(--yt-scrim)] px-1 text-[length:var(--text-10)] text-[var(--yt-scrim-fg)]">
              {duration}
            </span>
          )}
        </div>

        <div className="min-w-0 flex-1 @xl:pr-20">
          <p className="line-clamp-2 text-[length:var(--text-13)] leading-snug font-medium text-[var(--text-primary)]">
            {video.title}
          </p>
          <p className="mt-0.5 truncate text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
            {video.channelTitle}
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[length:var(--text-11)] text-[var(--text-quaternary)]">
            {video.viewCount > 0 && (
              <span className="inline-flex items-center gap-1">
                <Eye size={11} aria-hidden="true" />
                <span className="sr-only">{t('youtube.video.views')}</span>
                <span className="tabular">{formatCount(video.viewCount)}</span>
              </span>
            )}
            {video.likeCount > 0 && (
              <span className="inline-flex items-center gap-1">
                <ThumbsUp size={11} aria-hidden="true" />
                <span className="sr-only">{t('youtube.video.likes')}</span>
                <span className="tabular">{formatCount(video.likeCount)}</span>
              </span>
            )}
            {video.commentCount > 0 && (
              <span className="inline-flex items-center gap-1">
                <MessageCircle size={11} aria-hidden="true" />
                <span className="sr-only">{t('youtube.video.comments')}</span>
                <span className="tabular">{formatCount(video.commentCount)}</span>
              </span>
            )}
            {published && (
              <time dateTime={video.publishedAt} className="inline-flex items-center gap-1">
                <span className="sr-only">{t('youtube.video.published')}</span>
                {published}
              </time>
            )}
          </div>

          {!readOnly && (
            <div className="yt-row-actions pointer-events-auto mt-1 flex items-center justify-end gap-0.5 @xl:absolute @xl:top-0 @xl:right-0 @xl:mt-0">
              {onCheckedChange && (
                <Checkbox
                  checked={Boolean(checked)}
                  ariaLabel={t('youtube.batch.select', { title: video.title })}
                  onChange={onCheckedChange}
                />
              )}
              <IconButton
                label={saved?.pinned ? t('youtube.video.unpin') : t('youtube.video.pin')}
                size="sm"
                active={Boolean(saved?.pinned)}
                onClick={togglePin}
              >
                <Pin size={13} />
              </IconButton>
              <IconButton
                label={saved?.favorited ? t('youtube.video.unfavorite') : t('youtube.video.favorite')}
                size="sm"
                active={Boolean(saved?.favorited)}
                onClick={toggleFavorite}
              >
                <Heart size={13} />
              </IconButton>
              <IconButton
                label={copied ? t('youtube.video.copied') : t('youtube.video.copy')}
                size="sm"
                onClick={() => void copy()}
              >
                {copied ? <Check size={13} /> : <Copy size={13} />}
              </IconButton>
            </div>
          )}

          {!readOnly && (
            <div className="pointer-events-auto mt-1 flex flex-wrap items-center gap-1">
              <TagAssignBar video={video} assignedTags={assignedTags} allTags={allTags} onToggle={toggleTag} />
            </div>
          )}
        </div>
      </div>
      {!readOnly && menu.point && <Menu anchor={menu.point} open onClose={menu.close} items={items} />}
    </li>
  )
}

function proxiedImageUrl(value: string): string {
  return value ? `/api/cloudflare/store/image?url=${encodeURIComponent(value)}` : ''
}
