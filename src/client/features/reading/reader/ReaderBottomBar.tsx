/**
 * The reader's lower chrome: page turn controls, the scrubber's neighbours, and the quiet overlays
 * that report progress (dimming, remote download, the bottom progress rail).
 */
import { ArrowLeft, ArrowRight } from 'lucide-react'
import { IconButton } from '../../../components/primitives'
import { t } from '../../../lib/i18n'
import { formatPercent } from '../position'
import { formatPercentNumber } from './reader-view-helpers'
import type { BookPosition } from '../position'
import type { BookRecord } from '../types'
import { PageStatus } from './PageStatus'

export interface ReaderBottomBarProps {
  book: BookRecord
  hidden: boolean
  page: { page: number; pages: number }
  fraction: number
  chapterTitle: string
  minutesLeft: number | null
  onJump: (position: BookPosition, fragment?: string) => void
  onTurn: (direction: 1 | -1) => void
  dimming: number
  download: { title: string; percent: number } | null
}

export function ReaderBottomBar({
  book, hidden, page, fraction, chapterTitle, minutesLeft, onJump, onTurn, dimming, download,
}: ReaderBottomBarProps) {
  return (
    <>
      <div className="reader-hud" data-edge="bottom" data-hidden={hidden ? 'true' : 'false'} inert={hidden}>
        <IconButton label={t('reading.previous_page')} size="sm" onClick={() => onTurn(-1)}>
          <ArrowLeft size={15} />
        </IconButton>
        <PageStatus
          book={book}
          page={page}
          fraction={fraction}
          chapterTitle={chapterTitle}
          minutesLeft={minutesLeft}
          onJump={onJump}
        />
        <IconButton label={t('reading.next_page')} size="sm" onClick={() => onTurn(1)}>
          <ArrowRight size={15} />
        </IconButton>
      </div>

      {dimming > 0 ? (
        <span className="reader-dim" aria-hidden="true" style={{ opacity: dimming }} />
      ) : null}

      {/* A book this device never held arrives over the wire; the shelf's bar is not on this screen, so
          the page says so itself rather than showing a spinner with no reason. */}
      {download ? (
        <div className="reader-downloading" role="status">
          <span className="reader-downloading-label">
            {t('reading.sync_downloading_value0', { value0: download.title })}
          </span>
          <span className="reader-downloading-track">
            <span style={{ width: `${Math.round(download.percent * 100)}%` }} />
          </span>
          <span className="reader-downloading-percent">{formatPercent(download.percent)}</span>
        </div>
      ) : null}

      <div className="reader-progress-rail" aria-hidden="true">
        <span style={{ width: `${formatPercentNumber(fraction)}%` }} />
      </div>
    </>
  )
}