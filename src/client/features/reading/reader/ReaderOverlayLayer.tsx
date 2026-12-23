/**
 * Everything that floats above the open page: the side panel, the selection toolbar, the lookup card,
 * the comment card and the More menu. Kept apart from the reading surface itself so the page layout
 * and pagination code stay focused on text.
 */
import { Menu, type MenuItem } from '../../../components/overlay'
import { Z_INDEX } from '../../../lib/z-index'
import { t } from '../../../lib/i18n'
import type { ReaderTheme } from '../themes'
import type { BookPosition } from '../position'
import type { BookRecord, Highlight, HighlightColor } from '../types'
import type { ReaderSettings } from '../store/reader-settings'
import { useLibrary } from '../store/library'
import type { EpubHandle } from './useEpubHandle'
import type { StageSelection } from './epub-selection'
import type { ReaderLookupState } from './reader-view-hooks'
import type { PanelHit } from './SearchPanel'
import type { PanelName } from './reader-view-helpers'
import { panelTitle } from './reader-view-helpers'
import type { LookupOutcome } from '../lookup'
import { ReaderPanel } from './ReaderPanel'
import { TocPanel } from './TocPanel'
import { AppearancePanel } from './AppearancePanel'
import { HighlightsPanel } from './HighlightsPanel'
import { MarksPanel } from './MarksPanel'
import { ShortcutsPanel } from './ShortcutsPanel'
import { StatsPanel } from './StatsPanel'
import { SpeechPanel } from './SpeechPanel'
import { SearchPanel } from './SearchPanel'
import { SelectionToolbar } from './SelectionToolbar'
import { LookupCard } from './LookupCard'
import { CommentCard } from './CommentCard'

export interface ReaderSpeechProps {
  playing: boolean
  paused: boolean
  sentence: string
  index: number
  total: number
  rate: number
  sleepMinutes: number
  onRate: (rate: number) => void
  onSleep: (minutes: number) => void
  onPlayPause: () => void
  onStop: () => void
}

export interface ReaderOverlayLayerProps {
  book: BookRecord
  theme: ReaderTheme
  settings: ReaderSettings
  panel: PanelName
  onClosePanel: () => void
  onTocJump: (position: BookPosition, fragment?: string) => void
  handle: EpubHandle | null
  fixed: boolean
  list: Highlight[]
  onJump: (position: BookPosition, fragment?: string) => void
  onHighlightRemove: (id: string) => void
  onHighlightComment: (id: string, comment: string) => void
  speech: ReaderSpeechProps
  search: (term: string) => Promise<PanelHit[]>
  start: BookPosition | null
  selection: StageSelection | null
  onSelectionHighlight: (color: HighlightColor) => void
  onSelectionComment: () => void
  onSelectionCopy: () => void
  onSelectionTranslate: () => void
  lookup: ReaderLookupState | null
  onCollectWord: (outcome: LookupOutcome) => void
  onCloseLookup: () => void
  moreAt: { x: number; y: number } | null
  onCloseMore: () => void
  moreItems: MenuItem[]
  comment: { ids: string[]; rect: DOMRect } | null
  onCloseComment: () => void
  onEditComment: (id: string, patch: { comment: string }) => void
  onRemoveComment: (id: string) => void
}

export function ReaderOverlayLayer({
  book, theme, settings, panel, onClosePanel, onTocJump, handle, fixed, list, onJump,
  onHighlightRemove, onHighlightComment, speech, search, start, selection,
  onSelectionHighlight, onSelectionComment, onSelectionCopy, onSelectionTranslate,
  lookup, onCollectWord, onCloseLookup, moreAt, onCloseMore, moreItems, comment,
  onCloseComment, onEditComment, onRemoveComment,
}: ReaderOverlayLayerProps) {
  return (
    <>
      {panel ? (
        <ReaderPanel name={panel} title={panelTitle(panel)} onClose={onClosePanel} theme={theme}>
          {panel === 'toc' ? (
            <TocPanel book={book} handle={fixed ? null : handle} onJump={onTocJump} />
          ) : null}
          {panel === 'appearance' ? <AppearancePanel /> : null}
          {panel === 'highlights' ? (
            <HighlightsPanel
              book={book}
              list={list}
              onJump={onJump}
              positionFor={(chapter, startOffset) => fixed ? { kind: 'fixed', page: chapter + 1 } : { kind: 'epub', chapter, offset: startOffset }}
              onRemove={onHighlightRemove}
              onComment={onHighlightComment}
            />
          ) : null}
          {panel === 'marks' ? (
            <MarksPanel bookId={book.id} onJump={onJump} onRemove={(id) => useLibrary.getState().removeMark(book.id, id)} />
          ) : null}
          {panel === 'shortcuts' ? <ShortcutsPanel /> : null}
          {panel === 'stats' ? <StatsPanel bookId={book.id} goalMinutes={settings.dailyGoalMinutes} /> : null}
          {panel === 'speech' ? (
            <SpeechPanel
              playing={speech.playing}
              paused={speech.paused}
              sentence={speech.sentence}
              index={speech.index}
              total={speech.total}
              rate={speech.rate}
              sleepMinutes={speech.sleepMinutes}
              onRate={speech.onRate}
              onSleep={speech.onSleep}
              onPlayPause={speech.onPlayPause}
              onStop={speech.onStop}
            />
          ) : null}
          {panel === 'search' ? (
            <SearchPanel
              search={search}
              start={start}
              fixedMode={fixed}
              unitLabel={(unit) => (fixed
                ? t('reading.page_value0', { value0: unit })
                : t('reading.chapter_value0', { value0: unit + 1 }))}
              onJump={onJump}
            />
          ) : null}
        </ReaderPanel>
      ) : null}

      {selection ? (
        <SelectionToolbar
          selection={selection}
          settings={settings}
          onHighlight={onSelectionHighlight}
          onComment={onSelectionComment}
          onCopy={onSelectionCopy}
          onTranslate={onSelectionTranslate}
        />
      ) : null}

      {lookup ? (
        <LookupCard
          rect={lookup.rect}
          pending={lookup.pending}
          outcome={lookup.outcome}
          error={lookup.error}
          collected={lookup.collected}
          onCollect={onCollectWord}
          onClose={onCloseLookup}
        />
      ) : null}

      <Menu
        anchor={moreAt ?? { x: 0, y: 0 }}
        open={Boolean(moreAt)}
        onClose={onCloseMore}
        zIndex={Z_INDEX.prompt}
        items={moreItems}
      />

      {comment ? (
        <CommentCard
          ids={comment.ids}
          rect={comment.rect}
          bookId={book.id}
          theme={theme}
          onClose={onCloseComment}
          onEdit={onEditComment}
          onRemove={onRemoveComment}
        />
      ) : null}
    </>
  )
}