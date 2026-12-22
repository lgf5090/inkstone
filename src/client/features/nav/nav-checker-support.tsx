import { useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle2, MinusCircle, XCircle } from 'lucide-react'
import { initialFor, isHttpUrl, normalizeLinkUrl, NAV_ICON_PATH_PREFIX, type NavCheckError, type NavCheckLevel, type NavCheckResult, type NavLink } from '@shared/nav/model'
import { cn } from '../../lib/cn'
import { t } from '../../lib/i18n'
import { Spinner } from '../../components/primitives'
import { NavIcon } from './nav-icons'
import type { CheckRow } from './checker-cache'

/** The reference implementation scans eight links per request and keeps three requests in flight. */
export const CHECK_BATCH = 8
export const CHECK_CONCURRENCY = 3
export const CHECK_RENDER_PAGE = 200
export const LIVE_STATE_LIMIT = 400
export const PUBLISH_INTERVAL_MS = 250
export const CACHE_INTERVAL_MS = 2000
export const SCAN_DEADLINE_MS = 10 * 60_000
export const MODAL_WIDTH = 960
/** A 429 is a window, not a verdict: wait it out rather than cancel a long scan. */
export const RATE_LIMIT_RETRY_MS = 20_000
export const RATE_LIMIT_RETRIES = 3
export const DESKTOP_QUERY = '(min-width: 768px)'

/** One tree or the other, never both: the table and the list used to mount the same rows twice. */
export function useIsDesktop(): boolean {
  const [desktop, setDesktop] = useState(() => (typeof window === 'undefined' ? true : window.matchMedia(DESKTOP_QUERY).matches))
  useEffect(() => {
    const media = window.matchMedia(DESKTOP_QUERY)
    const onChange = (): void => setDesktop(media.matches)
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [])
  return desktop
}

export function toRow(result: NavCheckResult, checkedAt: number, sourceUrl: string): CheckRow {
  const row: CheckRow = {
    url: normalizeLinkUrl(sourceUrl) ?? sourceUrl,
    status: result.status,
    ok: result.ok,
    level: result.level,
    durationMs: result.durationMs,
    checkedAt,
  }
  if (result.errorCode) row.errorCode = result.errorCode
  if (result.finalUrl) row.finalUrl = result.finalUrl
  return row
}

export function levelLabel(level: NavCheckLevel): string {
  if (level === 'ok') return t('nav.checker.ok')
  if (level === 'warning') return t('nav.checker.warning')
  if (level === 'broken') return t('nav.checker.broken')
  return t('nav.checker.skipped')
}

export function errorLabel(code: NavCheckError): string {
  if (code === 'timeout') return t('nav.checker.error.timeout')
  if (code === 'network') return t('nav.checker.error.network')
  if (code === 'dns_unavailable') return t('nav.checker.error.dns_unavailable')
  if (code === 'blocked_target') return t('nav.checker.error.blocked_target')
  if (code === 'invalid_url') return t('nav.checker.error.invalid_url')
  if (code === 'too_many_redirects') return t('nav.checker.error.too_many_redirects')
  return t('nav.checker.error.http_error')
}

export const LEVEL_TONE: Record<NavCheckLevel, string> = {
  ok: 'text-[var(--success)]',
  warning: 'text-[var(--warning)]',
  broken: 'text-[var(--danger)]',
  skipped: 'text-[var(--text-tertiary)]',
}

export function LevelIcon({ level }: { level: NavCheckLevel }) {
  if (level === 'ok') return <CheckCircle2 size={12} aria-hidden="true" />
  if (level === 'warning') return <AlertTriangle size={12} aria-hidden="true" />
  if (level === 'broken') return <XCircle size={12} aria-hidden="true" />
  return <MinusCircle size={12} aria-hidden="true" />
}

export function LinkGlyph({ link }: { link: NavLink }) {
  const icon = link.icon?.trim()
  // A bookmark's icon URL is reader-typed and rots; the card grid already answers that with the
  // initial, and this row was painting the browser's torn-image glyph instead. Same rule, same fallback.
  const [failedIcon, setFailedIcon] = useState<string | null>(null)
  if (icon && (isHttpUrl(icon) || icon.startsWith(NAV_ICON_PATH_PREFIX)) && failedIcon !== icon) {
    return (
      <img
        src={icon}
        alt=""
        width={16}
        height={16}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        className="size-4 shrink-0 rounded-[var(--r-xs)] object-contain"
        onError={() => setFailedIcon(icon)}
      />
    )
  }
  if (icon) return <NavIcon name={icon} size={14} className="shrink-0 text-[var(--text-tertiary)]" />
  return (
    <span
      aria-hidden="true"
      className="flex size-4 shrink-0 items-center justify-center rounded-[var(--r-xs)] bg-[var(--bg-raised)] text-[length:var(--text-10)] font-semibold text-[var(--text-tertiary)]"
    >
      {initialFor(link.title, link.url)}
    </span>
  )
}

export function StatusCell({ row, checking }: { row?: CheckRow; checking: boolean }) {
  if (checking) {
    return (
      <span className="inline-flex items-center gap-1.5 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
        <Spinner size={11} />
        {t('nav.checker.checking')}
      </span>
    )
  }
  if (!row) {
    return (
      <span className="text-[length:var(--text-12)] text-[var(--text-quaternary)]" aria-hidden="true">
        —
      </span>
    )
  }
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <span className={cn('inline-flex items-center gap-1 text-[length:var(--text-11-5)] font-medium', LEVEL_TONE[row.level])}>
        <LevelIcon level={row.level} />
        {levelLabel(row.level)}
      </span>
      {row.status !== null && (
        <span className="text-[length:var(--text-10-5)] tabular text-[var(--text-quaternary)]">{row.status}</span>
      )}
      <span className="text-[length:var(--text-10-5)] tabular text-[var(--text-quaternary)]">
        {Math.round(row.durationMs)} {t('nav.checker.ms')}
      </span>
    </span>
  )
}

/**
 * The link checker: every bookmark scanned in small batches, filtered and selectively acted on.
 *
 * The panel only holds what the reader is looking at — results live in a per-user cache keyed by link
 * id, so a refresh within a day brings the last verdicts back without touching the network.
 */

