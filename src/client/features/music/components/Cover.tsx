/**
 * The square a track or playlist is drawn in.
 *
 * The artwork always comes from the music API's cover route, never from a provider URL: those expire,
 * leak the upstream host and are not reachable for uploads. A broken or missing image falls back to
 * the icon rather than the browser's broken-image glyph, and the fallback survives a `src` change so
 * a virtual list that reuses a row does not keep showing the previous track's failure.
 */
import { useEffect, useState, type ReactElement } from 'react'
import { Music } from 'lucide-react'
import { cn } from '../../../lib/cn'
import { musicApi } from '../api'

export type MusicCoverSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl' | 'hero'
export type MusicCoverRadius = 'sm' | 'md' | 'lg' | 'full'

/** Card-sized art asks the server for the 192 px thumbnail and falls back to the full cover. */
const THUMB_SIZES = new Set<MusicCoverSize>(['xs', 'sm', 'md'])

export interface MusicCoverProps {
  /** The library track whose cover route is used when `src` is omitted. */
  trackId?: string
  /** An already-resolved URL. The default is `musicApi.coverUrl(trackId)`. */
  src?: string
  /**
   * The track's `updatedAt`, appended to the default route. A row that tried the cover before the
   * metadata import stored it would otherwise keep its cached failure for this component's lifetime.
   */
  version?: number | string
  size?: MusicCoverSize
  radius?: MusicCoverRadius
  /** Empty by default: a title beside the artwork is the name, so the image must not repeat it. */
  alt?: string
  className?: string
}

export function Cover({
  trackId,
  src,
  version,
  size = 'sm',
  radius = 'sm',
  alt = '',
  className,
}: MusicCoverProps): ReactElement {
  const resolved = src
    ? (/^https?:\/\//i.test(src)
      ? `${musicApi.providerCoverUrl(src)}${version === undefined ? '' : `&v=${encodeURIComponent(String(version))}`}`
      : src)
    : (trackId
      ? `${musicApi.coverUrl(trackId)}${THUMB_SIZES.has(size) ? '?w=thumb' : ''}${version === undefined ? '' : `${THUMB_SIZES.has(size) ? '&' : '?'}v=${encodeURIComponent(String(version))}`}`
      : '')
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    setFailed(false)
    setAttempt(0)
  }, [resolved])

  // After both inline attempts fail, allow a slow cooldown retry so a server-side cover that
  // appears later (metadata scrape, manual upload) recovers without remounting the row.
  useEffect(() => {
    if (!failed) return
    const timer = window.setTimeout(() => {
      setFailed(false)
      setAttempt(0)
    }, 30_000)
    return () => window.clearTimeout(timer)
  }, [failed, resolved])

  const srcWithAttempt = attempt > 0
    ? `${resolved}${resolved.includes('?') ? '&' : '?'}_retry=${attempt}`
    : resolved

  return (
    <span
      className={cn('music-cover', `music-cover--${size}`, `music-cover--r-${radius}`, className)}
    >
      {resolved && !failed ? (
        <img
          src={srcWithAttempt}
          alt={alt}
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => {
            // One silent retry absorbs a transient proxy or CDN failure before falling back to the glyph.
            if (attempt < 1) setAttempt(attempt + 1)
            else setFailed(true)
          }}
          className="music-cover__img"
        />
      ) : (
        <Music aria-hidden="true" className="music-cover__glyph" />
      )}
    </span>
  )
}
