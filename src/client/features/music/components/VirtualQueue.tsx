import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactElement, type ReactNode } from 'react'
import { formatDuration, musicArtistNames } from '@shared/music/format'
import type { MusicTrack } from '@shared/music/model'
import { cn } from '../../../lib/cn'
import { useVirtualList } from "@/features/list/virtual-list"
import { Cover } from './Cover'
import { musicText } from './labels'

// A queue row is a 48px press target plus the 2px flex gap from music.css. Keeping the estimate
// fixed avoids measuring thousands of off-screen rows while still matching the rendered stride.
const QUEUE_ROW_STRIDE = 50
const QUEUE_OVERSCAN = 6

interface VirtualQueueProps {
  tracks: readonly MusicTrack[]
  currentIndex: number
  active?: boolean
  onPlay: (track: MusicTrack) => void
  actions?: (track: MusicTrack, index: number) => ReactNode
  className?: string
}

interface PendingFocus {
  index: number
  edge: 'first' | 'last'
}

export function VirtualQueue({ tracks, currentIndex, active = true, onPlay, actions, className }: VirtualQueueProps): ReactElement {
  const virtual = useVirtualList<HTMLOListElement>(tracks.length, QUEUE_ROW_STRIDE, 'music-queue', QUEUE_OVERSCAN)
  const scrollToIndex = useRef(virtual.scrollToIndex)
  scrollToIndex.current = virtual.scrollToIndex
  const [pendingFocus, setPendingFocus] = useState<PendingFocus | null>(null)

  useEffect(() => {
    if (!active || currentIndex < 0) return
    scrollToIndex.current(currentIndex)
    const frame = requestAnimationFrame(() => scrollToIndex.current(currentIndex))
    return () => cancelAnimationFrame(frame)
  }, [active, currentIndex, virtual.viewportHeight])

  useLayoutEffect(() => {
    if (!pendingFocus || pendingFocus.index < virtual.start || pendingFocus.index >= virtual.end) return
    const row = virtual.containerRef.current?.querySelector<HTMLElement>(`[data-queue-index="${pendingFocus.index}"]`)
    const buttons = row ? [...row.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')] : []
    const target = pendingFocus.edge === 'first' ? buttons[0] : buttons[buttons.length - 1]
    target?.focus({ preventScroll: true })
    setPendingFocus(null)
  }, [pendingFocus, virtual.containerRef, virtual.end, virtual.start])

  const moveFocus = (index: number, edge: PendingFocus['edge']): void => {
    setPendingFocus({ index, edge })
    scrollToIndex.current(index)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLOListElement>): void => {
    if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) return
    const target = event.target as HTMLElement
    const row = target.closest<HTMLElement>('[data-queue-index]')
    if (!row || !event.currentTarget.contains(row)) return
    const index = Number(row.dataset.queueIndex)
    if (!Number.isInteger(index)) return
    const buttons = [...row.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
    const first = buttons[0]
    const last = buttons[buttons.length - 1]
    if (!event.shiftKey && target === last && index < tracks.length - 1) {
      event.preventDefault()
      moveFocus(index + 1, 'first')
    } else if (event.shiftKey && target === first && index > 0) {
      event.preventDefault()
      moveFocus(index - 1, 'last')
    }
  }

  return (
    <ol
      ref={virtual.containerRef}
      className={cn('music-queue', className)}
      aria-label={musicText('music.queue.title')}
      onKeyDown={onKeyDown}
    >
      {virtual.offset > 0 && <li aria-hidden="true" style={{ height: virtual.offset, flexShrink: 0 }} />}
      {tracks.slice(virtual.start, virtual.end).map((track, offset) => {
        const index = virtual.start + offset
        const active = index === currentIndex
        return (
          <li
            key={track.id}
            className="music-queue__row"
            data-active={active || undefined}
            data-queue-index={index}
            aria-setsize={tracks.length}
            aria-posinset={index + 1}
          >
            <button
              type="button"
              className="music-queue__main"
              aria-current={active ? 'true' : undefined}
              onClick={() => onPlay(track)}
            >
              <Cover trackId={track.id} src={track.coverUrl || undefined} version={track.updatedAt} size="sm" radius="sm" />
              <span className="music-queue__text">
                <span className="music-queue__title">{track.title}</span>
                <span className="music-queue__meta">{musicArtistNames(track)}</span>
              </span>
              <span className="music-queue__duration">{formatDuration(track.durationMs)}</span>
            </button>
            {actions?.(track, index)}
          </li>
        )
      })}
      {virtual.bottom > 0 && <li aria-hidden="true" style={{ height: virtual.bottom, flexShrink: 0 }} />}
    </ol>
  )
}
