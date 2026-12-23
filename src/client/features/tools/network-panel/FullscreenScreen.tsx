/**
 * The full-screen clock the reference panel called Screensaver.
 *
 * It is a real fullscreen request on this element, so the browser's own escape works, plus a screen
 * wake lock while it is up. Neither is guaranteed — a phone may refuse the lock and a browser may
 * refuse fullscreen — and both failures leave the same usable overlay rather than an error.
 *
 * The overlay is portalled to the body so it is not clipped by the panel's overflow, and it uses the
 * same dialog contract as every other modal: locked scroll, inert background, focus inside the panel
 * (the close button included), Escape to leave.
 */
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { IconButton } from '../../../components/primitives'
import { Tooltip, useDialogFocus, useDialogInert, useEscape, useLockScroll } from '../../../components/overlay'
import { formatBandwidth, formatBytes, formatSpeed } from '@shared/tools/network-panel/engine'
import { getLocale, t } from '../../../lib/i18n'
import { useNetworkPanelStore } from './store'

type WakeLockSentinel = { release: () => Promise<void> }
type WakeLockNavigator = Navigator & {
  wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinel> }
}

export function FullscreenScreen({ open, onClose }: { open: boolean; onClose: () => void }) {
  const running = useNetworkPanelStore((s) => s.runtime.running)
  const bytesUsed = useNetworkPanelStore((s) => s.runtime.bytesUsed)
  const speedBps = useNetworkPanelStore((s) => s.runtime.speedBps)
  const [now, setNow] = useState(() => new Date())
  const panelRef = useRef<HTMLDivElement>(null)
  const overlayRef = useRef<HTMLDivElement>(null)
  useEscape(open, onClose)
  useLockScroll(open)
  useDialogInert(open, panelRef)
  useDialogFocus(open, panelRef)

  useEffect(() => {
    if (!open) return
    setNow(new Date())
    const timer = window.setInterval(() => setNow(new Date()), 1000)
    return () => window.clearInterval(timer)
  }, [open])

  useEffect(() => {
    if (!open) return
    let sentinel: WakeLockSentinel | null = null
    let cancelled = false
    const wakeLock = (navigator as WakeLockNavigator).wakeLock
    wakeLock?.request('screen')
      .then((lock) => {
        if (cancelled) void lock.release().catch(() => {})
        else sentinel = lock
      })
      .catch(() => {
        // A refused wake lock only means the screen may sleep; the overlay still works.
      })
    return () => {
      cancelled = true
      void sentinel?.release().catch(() => {})
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const element = overlayRef.current
    if (!element || typeof element.requestFullscreen !== 'function' || document.fullscreenEnabled === false) return
    let entered = false
    let request: Promise<void> | undefined
    try {
      request = element.requestFullscreen()
    } catch {
      // Older browsers throw synchronously when fullscreen is refused; the viewport overlay still works.
    }
    request
      ?.then(() => {
        entered = true
      })
      .catch(() => {
        // The overlay fills the viewport even without the browser's fullscreen mode.
      })
    const onFullscreenChange = () => {
      if (entered && !document.fullscreenElement) onClose()
    }
    document.addEventListener('fullscreenchange', onFullscreenChange)
    return () => {
      document.removeEventListener('fullscreenchange', onFullscreenChange)
      if (document.fullscreenElement === element) {
        void document.exitFullscreen?.().catch(() => {
          // Leaving the overlay after the browser already dropped fullscreen has nothing to exit.
        })
      }
    }
  }, [open, onClose])

  if (!open || typeof document === 'undefined') return null

  const time = now.toLocaleTimeString(getLocale(), { hour: '2-digit', minute: '2-digit' })
  const date = now.toLocaleDateString(getLocale(), {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    weekday: 'long',
  })

  const rows = [
    { label: t('tools.network_panel.metric.total'), value: formatBytes(bytesUsed) },
    {
      label: running
        ? t('tools.network_panel.metric.speed_live')
        : t('tools.network_panel.metric.speed_average'),
      value: speedBps > 0 ? formatSpeed(speedBps) : '—',
    },
    {
      label: running
        ? t('tools.network_panel.metric.bandwidth_live')
        : t('tools.network_panel.metric.bandwidth_average'),
      value: speedBps > 0 ? formatBandwidth(speedBps) : '—',
    },
  ]

  return createPortal(
    <div
      ref={overlayRef}
      className="fixed inset-0 z-[var(--z-top)] flex bg-[var(--media-stage)] text-[var(--on-scrim)]"
      onClick={onClose}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={t('tools.network_panel.fullscreen.label')}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
        className="relative m-auto grid w-full max-w-[720px] gap-6 px-6 text-center outline-none sm:grid-cols-2 sm:text-left"
      >
        <div className="absolute right-3 top-3">
          <Tooltip label={t('tools.network_panel.fullscreen.close')} side="left">
            <IconButton
              label={t('tools.network_panel.fullscreen.close')}
              size="lg"
              className="text-[var(--media-text)] hover:bg-[var(--media-surface)] hover:text-[var(--on-scrim)]"
              onClick={onClose}
            >
              <X size={18} />
            </IconButton>
          </Tooltip>
        </div>
        <div className="space-y-1">
          <p className="text-[length:var(--text-13)] font-medium uppercase tracking-[0.28em] text-[var(--media-text)]">
            {t('tools.network_panel.fullscreen.title')}
          </p>
          <p className="text-[length:var(--text-30)] font-bold leading-none tabular-nums tracking-[-0.03em]">
            {time}
          </p>
          <p className="text-[length:var(--text-13)] text-[var(--media-text)]">{date}</p>
        </div>
        <dl className="space-y-3 sm:self-center">
          {rows.map((row) => (
            <div key={row.label} className="min-w-0">
              <dt className="text-[length:var(--text-11-5)] font-medium uppercase tracking-[0.12em] text-[var(--media-text)]">
                {row.label}
              </dt>
              <dd className="truncate text-[length:var(--text-20)] font-semibold tabular-nums">
                {row.value}
              </dd>
            </div>
          ))}
        </dl>
      </div>
      <p className="absolute inset-x-0 bottom-4 text-center text-[length:var(--text-11)] text-[var(--media-text)]">
        {t('tools.network_panel.fullscreen.hint')}
      </p>
    </div>,
    document.body,
  )
}