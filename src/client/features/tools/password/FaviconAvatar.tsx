import { useEffect, useState, useSyncExternalStore } from 'react'
import { cn } from '../../../lib/cn'
import { isFaviconEnabled, subscribeFaviconPreference } from './utils/favicon-preference'

/**
 * Domains whose favicon request already failed. The proxy is rate limited and a broken site would
 * otherwise be re-requested by every scroll pass; one failure per domain per session is enough.
 */
const failedDomains = new Set<string>()

export interface FaviconAvatarProps {
  url?: string
  title?: string
  size?: number
  className?: string
}

export function extractDomain(link?: string): string {
  if (!link) return ''
  const trimmed = link.trim()
  if (!trimmed) return ''

  try {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
    const parsed = new URL(withProto)
    return parsed.hostname.toLowerCase()
  } catch {
    const match = trimmed.match(/^([a-zA-Z0-9-]+\.[a-zA-Z0-9.-]+)/)
    return match ? match[1].toLowerCase() : ''
  }
}

// Soft backgrounds with a text colour that is legible on each. The previous palette paired
// `text-white` with saturated 600-level brand colours, none of which this app's contrast gates saw.
const BG_PALETTES = [
  'bg-[var(--accent-soft)] text-[var(--accent-on-soft)]',
  'bg-[var(--success-soft)] text-[var(--text-primary)]',
  'bg-[var(--warning-soft)] text-[var(--text-primary)]',
  'bg-[var(--danger-soft)] text-[var(--danger)]',
]

export function getAvatarColor(seed: string): string {
  let hash = 0
  for (let i = 0; i < seed.length; i++) {
    hash = (hash << 5) - hash + seed.charCodeAt(i)
    hash |= 0
  }
  return BG_PALETTES[Math.abs(hash) % BG_PALETTES.length]!
}

export function getInitial(title?: string, url?: string): string {
  const target = (title || extractDomain(url) || '?').trim()
  if (!target) return '?'
  const chars = Array.from(target)
  const first = chars[0] ?? '?'
  return /[a-z]/i.test(first) ? first.toUpperCase() : first
}

export function FaviconAvatar({
  url,
  title = '',
  size = 32,
  className,
}: FaviconAvatarProps) {
  const [loadFailed, setLoadFailed] = useState(false)
  const faviconEnabled = useSyncExternalStore(
    subscribeFaviconPreference,
    isFaviconEnabled,
    () => true,
  )
  const domain = extractDomain(url)
  // The site's own icon, fetched by this deployment rather than by a third-party service — the old
  // Google URL handed that service the list of every site the vault holds.
  const candidateSrc =
    domain && faviconEnabled && !failedDomains.has(domain) && !loadFailed
      ? `/api/tools/password/favicon?domain=${encodeURIComponent(domain)}`
      : ''

  useEffect(() => {
    setLoadFailed(false)
  }, [domain, faviconEnabled])

  const initial = getInitial(title, url)
  const colorClass = getAvatarColor(title || domain || initial)
  const showImg = Boolean(candidateSrc) && !loadFailed

  return (
    <div
      data-testid="favicon-avatar"
      style={{ width: size, height: size, minWidth: size, minHeight: size }}
      className={cn(
        'relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-lg font-semibold select-none',
        !showImg && colorClass,
        className,
      )}
    >
      {showImg ? (
        <img
          src={candidateSrc}
          alt={title || domain || 'Favicon'}
          loading="lazy"
          className="size-full object-contain p-0.5"
          onError={() => {
            if (domain) failedDomains.add(domain)
            setLoadFailed(true)
          }}
        />
      ) : (
        <span
          data-testid="favicon-initial"
          style={{ fontSize: Math.max(10, Math.round(size * 0.45)) }}
        >
          {initial}
        </span>
      )}
    </div>
  )
}
