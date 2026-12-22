/**
 * The reader's top bar.
 *
 * Thin and floating over the page: a back way out, the title, and the actions a reader takes while
 * reading. On a narrow screen the secondary tools move into the More menu so the title keeps its room.
 */
import type { CSSProperties } from 'react'
import { ArrowLeft, Bookmark, Clock, Database, FileText, List, Maximize2, MoreHorizontal, PenLine, Search, Settings2, Sparkles, Volume2 } from 'lucide-react'
import { IconButton } from '../../../components/primitives'
import { Tooltip } from '../../../components/overlay'
import { t } from '../../../lib/i18n'
import { formatReadingSeconds } from '../format-time'
import { shortTitle, type PanelName } from './reader-view-helpers'

export type ReaderPanelName = Exclude<PanelName, null>

export interface ReaderTopBarProps {
  title: string
  hidden: boolean
  narrow: boolean
  panel: PanelName
  onTogglePanel: (name: ReaderPanelName) => void
  onBack: () => void
  onOpenNote: () => void
  assistantOpen: boolean
  onToggleAssistant: () => void
  timer: { enabled: boolean; todaySeconds: number; sessionSeconds: number }
  readAloudPlaying: boolean
  indexing: { done: number; total: number } | null
  onIndex: () => void
  fullscreen: boolean
  onFullscreen: () => void
  /** Null for flowing books; the fixed-layout zoom percentage otherwise. */
  zoom: number | null
  onZoom: (next: number) => void
  onMore: (anchor: { x: number; y: number }) => void
}

export function ReaderTopBar({
  title, hidden, narrow, panel, onTogglePanel, onBack, onOpenNote, assistantOpen, onToggleAssistant,
  timer, readAloudPlaying, indexing, onIndex, fullscreen, onFullscreen, zoom, onZoom, onMore,
}: ReaderTopBarProps) {
  return (
    <div className="reader-hud" data-edge="top" data-hidden={hidden ? 'true' : 'false'} inert={hidden}>
      <IconButton label={t('reading.back_to_shelf')} size="sm" onClick={onBack}>
        <ArrowLeft size={15} />
      </IconButton>
      <Tooltip label={title} side="bottom">
        <span className="reader-title">{shortTitle(title)}</span>
      </Tooltip>
      <div className="ml-auto flex shrink-0 items-center gap-1">
        {timer.enabled ? (
          <Tooltip label={t('reading.reading_time_hint', { value0: formatReadingSeconds(timer.todaySeconds) })} side="bottom">
            <span className="reader-pill inline-flex items-center gap-1 px-2 text-[length:var(--text-11-5)] tabular text-[var(--reader-muted)]">
              <Clock size={13} />
              {formatReadingSeconds(timer.sessionSeconds)}
            </span>
          </Tooltip>
        ) : null}
        <IconButton label={t('reading.speech_title')} size="sm" active={panel === 'speech' || readAloudPlaying} onClick={() => onTogglePanel('speech')}>
          <Volume2 size={15} />
        </IconButton>
        <IconButton label={t('assistant.dock.toggle')} size="sm" active={assistantOpen} onClick={() => onToggleAssistant()}>
          <Sparkles size={15} />
        </IconButton>
        <IconButton label={t('reading.highlights')} size="sm" active={panel === 'highlights'} onClick={() => onTogglePanel('highlights')} className={narrow ? 'hidden' : undefined}>
          <PenLine size={15} />
        </IconButton>
        <IconButton label={t('reading.open_note')} size="sm" onClick={onOpenNote} className={narrow ? 'hidden' : undefined}>
          <FileText size={15} />
        </IconButton>
        <IconButton
          label={indexing ? t('reading.indexing_value0_value1', { value0: indexing.done, value1: indexing.total }) : t('reading.index_book')}
          size="sm"
          onClick={onIndex}
        >
          <Database size={15} />
        </IconButton>
        <span className={narrow ? 'hidden' : 'contents'}>
          <IconButton label={t('reading.search_book')} size="sm" active={panel === 'search'} onClick={() => onTogglePanel('search')}>
            <Search size={15} />
          </IconButton>
          <IconButton
            label={fullscreen ? t('reading.exit_fullscreen') : t('reading.enter_fullscreen')}
            size="sm"
            active={fullscreen}
            onClick={onFullscreen}
          >
            <Maximize2 size={15} />
          </IconButton>
          {zoom !== null ? (
            <span className="reader-pill inline-flex items-center gap-0.5 px-1">
              <IconButton label={t('reading.zoom_out')} size="xs" onClick={() => onZoom(Math.max(0.5, Math.round((zoom - 0.25) * 100) / 100))}>
                <span className="text-[length:var(--text-13)]">-</span>
              </IconButton>
              <span className="w-9 text-center text-[length:var(--text-11)] tabular">{Math.round(zoom * 100)}%</span>
              <IconButton label={t('reading.zoom_in')} size="xs" onClick={() => onZoom(Math.min(4, Math.round((zoom + 0.25) * 100) / 100))}>
                <span className="text-[length:var(--text-13)]">+</span>
              </IconButton>
            </span>
          ) : null}
          <IconButton label={t('reading.contents')} size="sm" active={panel === 'toc'} onClick={() => onTogglePanel('toc')}>
            <List size={15} />
          </IconButton>
          <IconButton label={t('reading.location_marks')} size="sm" active={panel === 'marks'} onClick={() => onTogglePanel('marks')}>
            <Bookmark size={15} />
          </IconButton>
          <IconButton label={t('reading.reading_settings')} size="sm" active={panel === 'appearance'} onClick={() => onTogglePanel('appearance')}>
            <Settings2 size={15} />
          </IconButton>
        </span>
        {narrow ? (
          <IconButton label={t('reading.more_actions')} size="sm" onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect()
            onMore({ x: rect.right - 8, y: rect.bottom + 4 })
          }}>
            <MoreHorizontal size={15} />
          </IconButton>
        ) : null}
      </div>
    </div>
  )
}

/** The scrubber a reader drags across the bottom of the page; the ref lives with the view that owns it. */
export function ReaderScrubber({ fraction, inputRef, scrubbing, onScrubTo }: {
  fraction: number
  inputRef: React.RefObject<HTMLInputElement | null>
  scrubbing: React.MutableRefObject<boolean>
  onScrubTo: (fraction: number) => void
}) {
  return (
    <input
      ref={inputRef}
      type="range"
      className="reader-scrubber ink-slider appearance-none"
      style={{ '--pct': `${Math.round(fraction * 100)}%` } as CSSProperties}
      min={0}
      max={1000}
      step={1}
      defaultValue={Math.round(fraction * 1000)}
      aria-label={t('reading.scrubber_label')}
      onPointerDown={() => { scrubbing.current = true }}
      onPointerUp={() => { scrubbing.current = false }}
      onPointerCancel={() => { scrubbing.current = false }}
      onChange={(event) => onScrubTo(Number(event.target.value) / 1000)}
    />
  )
}