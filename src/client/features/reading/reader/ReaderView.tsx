/**
 * One open book.
 *
 * The chrome is deliberately thin and paired: a bar above the page for the actions a reader takes
 * while reading, a bar below for where they are. Both float over the page rather than reserving a row,
 * because reserving one would re-paginate the book every time they appear — which reads as the text
 * jumping under the reader's finger.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '../../../components/primitives'
import type { MenuItem } from '../../../components/overlay'
import { t } from '../../../lib/i18n'
import { ApiError } from '../../../lib/api'
import { navigateToPath } from '../../../lib/app-history'
import { useNotes } from '../../../store/notes'
import { useUi } from '../../../store/ui'
import { useLibrary } from '../store/library'
import { useReaderSettings } from '../store/reader-settings'
import { resolveReaderTheme, type ReaderThemeName } from '../themes'
import type { BookPosition } from '../position'
import { weightedChapterFraction } from '../position'
import type { BookRecord } from '../types'
import { useEpubHandle } from './useEpubHandle'
import { FixedStage, type FixedStageHandle } from './FixedStage'
import { searchBook } from '../engine/book-search'
import type { PanelHit } from './SearchPanel'
import { EpubStage, type EpubStageHandle } from './EpubStage'
import type { FootnotePreview } from './use-epub-footnotes'
import type { StageSelection } from './epub-selection'
import { FootnotePopover } from './FootnotePopover'
import { useReadingTimer } from './useReadingTimer'
import { useAutoReadingNote } from './use-auto-reading-note'
import { useReaderShortcuts } from './use-reader-shortcuts'
import { useBookIndexing } from './use-book-indexing'
import { useReadAloud } from './use-read-aloud'
import { useDeepLinkPosition } from './use-deep-link-position'
import { useHudAutoHide } from './use-hud-auto-hide'

import { useReadingPage } from '../page-context'
import { readerMoreItems, useMedia, type PanelName } from './reader-view-helpers'
import { ReaderScrubber, ReaderTopBar } from './ReaderTopBar'
import { ReaderBottomBar } from './ReaderBottomBar'
import { ReaderOverlayLayer } from './ReaderOverlayLayer'
import { useReaderLookupActions, useReaderSelectionActions, type ReaderLookupState } from './reader-view-hooks'

export function ReaderView({ book }: { book: BookRecord }) {
  const settings = useReaderSettings()
  const appTheme = useUi((state) => state.theme)
  const toast = useUi((state) => state.toast)
  const assistantOpen = useUi((state) => state.assistantDockOpen)
  const toggleAssistant = useUi((state) => state.toggleAssistantDock)
  const { handle, error } = useEpubHandle(book)
  const stage = useRef<EpubStageHandle>(null)
  const fixedStage = useRef<FixedStageHandle>(null)
  const fixedSearch = useRef<((query: string) => Promise<PanelHit[]>) | null>(null)
  const [speechRate, setSpeechRate] = useState(1)
  const [speechSleepMinutes, setSpeechSleepMinutes] = useState(0)
  const readAloud = useReadAloud({
    stage,
    bookId: book.id,
    language: book.language,
    rate: speechRate,
    sleepMinutes: speechSleepMinutes,
    onError: (message) => toast({ title: t('reading.speech_failed'), description: message, tone: 'danger' }),
  })
  const [zoom, setZoom] = useState(1)
  const [moreAt, setMoreAt] = useState<{ x: number; y: number } | null>(null)
  const isFixed = book.format !== 'epub'
  const activeStage = isFixed ? fixedStage : stage
  const { progress: indexProgress, start: startIndexing } = useBookIndexing(activeStage, book.unitCount)
  const goToPosition = useCallback((position: BookPosition, fragment?: string) => {
    if (isFixed) {
      if (position.kind === 'fixed') fixedStage.current?.goTo(position)
      return
    }
    if (position.kind === 'epub') stage.current?.goTo(position, fragment)
  }, [isFixed])
  // Below the desktop breakpoint the bar keeps only where the reader is and one menu, because seven
  // icons leave no room for the title they are supposed to be beside.
  const narrow = useMedia('(max-width: 767px)')
  const [panel, setPanel] = useState<PanelName>(null)
  const [selection, setSelection] = useState<StageSelection | null>(null)
  const [footnote, setFootnote] = useState<FootnotePreview | null>(null)
  const [comment, setComment] = useState<{ ids: string[]; rect: DOMRect } | null>(null)
  const [lookup, setLookup] = useState<ReaderLookupState | null>(null)
  const sync = useLibrary((state) => state.sync)
  const downloading = sync.phase === 'downloading' && sync.bookId === book.id
  const syncPercent = downloading && sync.total > 0 ? Math.min(1, sync.sent / sync.total) : 0
  const [chapter, setChapter] = useState(0)
  const [hudPinned, setHudPinned] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const scrubberRef = useRef<HTMLInputElement>(null)
  const scrubbing = useRef(false)
  const [page, setPage] = useState({ page: 1, pages: 1 })
  const progress = useLibrary((state) => state.progress[book.id])
  const secondsRead = useLibrary((state) => state.stats[book.id]?.seconds ?? 0)
  const setProgress = useLibrary((state) => state.setProgress)
  /**
   * A `?p=` in the address wins over the saved position, because the reader followed a link that named
   * a place. It is read once and then removed: a reload of the address should resume the book rather
   * than teleport back to a link the reader has already acted on.
   */
  const linkedPosition = useDeepLinkPosition()
  const highlights = useLibrary((state) => state.highlights[book.id])
  const addHighlight = useLibrary((state) => state.addHighlight)
  const updateHighlight = useLibrary((state) => state.updateHighlight)
  const removeHighlight = useLibrary((state) => state.removeHighlight)
  const noteId = useLibrary((state) => state.notes.byBook[book.id])
  const linkNote = useLibrary((state) => state.linkNote)
  const list = highlights ?? []
  const refreshAutoNote = useAutoReadingNote(book, settings.autoBookNote)
  const setOpenBook = useReadingPage((state) => state.setOpenBook)

  /**
   * What this screen is, for the assistant's page context.
   *
   * Published on every move rather than read from the store by the dock: the chapter, the page and the
   * progress are this component's own state, and the dock is told only what the reader is actually
   * looking at. It is cleared when the book closes so a page that is no longer open is not described.
   */
  const chapterLabel = useMemo(
    () => book.toc.find((entry) => entry.position?.kind === 'epub' && entry.position.chapter === chapter)?.label ?? null,
    [book.toc, chapter],
  )
  useEffect(() => {
    setOpenBook({
      id: book.id,
      title: book.title,
      author: book.author,
      format: book.format,
      chapter: isFixed ? page.page - 1 : chapter,
      chapterCount: book.unitCount,
      chapterTitle: isFixed ? null : chapterLabel,
      page: page.page,
      pages: page.pages,
      fraction: progress?.fraction ?? 0,
    })
    return () => setOpenBook(null)
  }, [book.id, book.title, book.author, book.format, book.unitCount, isFixed, chapter, chapterLabel, page.page, page.pages, progress?.fraction, setOpenBook])

  const appDark = useMemo(() => {
    if (appTheme === 'dark') return true
    if (appTheme === 'light') return false
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false
  }, [appTheme])
  const theme = resolveReaderTheme(settings.theme as ReaderThemeName, appDark)

  const busy = Boolean(panel || selection || comment) || hudPinned
  const hudHidden = useHudAutoHide(settings.immersive, busy, hudPinned)
  const bottomHudHidden = hudHidden && settings.readMode === 'paged'

  
  const onPosition = useCallback((position: BookPosition, chapterFraction: number) => {
    const total = handle?.pkg.spine.length ?? book.unitCount
    const chapter = position.kind === 'epub' ? position.chapter : 0
    setProgress({
      bookId: book.id,
      position,
      fraction: weightedChapterFraction(chapter, chapterFraction, { kind: 'epub', total, weights: book.unitWeights }),
      updatedAt: Date.now(),
      finishedAt: progress?.finishedAt ?? null,
    })
  }, [book.id, book.unitCount, book.unitWeights, handle, progress?.finishedAt, setProgress])

  const paging = {
    zones: settings.tapZones,
    swipe: settings.swipeTurns,
    onCenterTap: () => setHudPinned((current) => !current),
  }

  /**
   * Fullscreen is asked for on the reader, not the document: the bars, the rail and the operating
   * system's own chrome are exactly what a page of text is supposed to be seen without.
   */
  const toggleFullscreen = useCallback(() => {
    const node = rootRef.current
    if (document.fullscreenElement) {
      // Unreachable rejection, not a swallowed one: `exitFullscreen()` refuses only when the document is
      // not fullscreen, which the line above has just established it is. The reader's own request — the
      // branch below — is the one that can genuinely be refused, and that one says so out loud.
      void document.exitFullscreen().catch(() => {})
      return
    }
    if (!node?.requestFullscreen) return
    void node.requestFullscreen({ navigationUI: 'hide' }).catch(() => {
      toast({ title: t('reading.fullscreen_blocked'), tone: 'warning' })
    })
  }, [toast])

  useEffect(() => {
    const onChange = () => setFullscreen(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [])

  const scrubTo = useCallback((fraction: number) => {
    if (isFixed) {
      const total = Math.max(1, book.unitCount)
      fixedStage.current?.goTo({ kind: 'fixed', page: Math.min(total, Math.max(1, Math.round(fraction * total))) })
      return
    }
    // The stage resolves the share against the chapter's own page count, so where the reader let go is
    // where the progress readout lands — a slider that reported somewhere else would fight the finger.
    stage.current?.goToFraction(fraction)
  }, [book.unitCount, isFixed])

  /**
   * "How much longer" is answered from the reader's own pace rather than a words-per-minute constant:
   * the time already spent on this book divided by how far through it they are. A first-time reader
   * with no elapsed time gets nothing, because a guess from page count would be a made-up number.
   */
  const minutesLeft = useMemo(() => {
    if (!settings.estimateTimeLeft) return null
    const spent = secondsRead
    const fraction = progress?.fraction ?? 0
    if (spent < 60 || fraction < 0.03) return null
    return Math.max(1, Math.round((spent / 60) * (1 - fraction) / fraction))
  }, [progress?.fraction, secondsRead, settings.estimateTimeLeft])

  /**
   * The slider follows the book, but not while the reader is holding it: a page turn that lands
   * somewhere else mid-drag would yank the handle out from under the finger.
   */
  useEffect(() => {
    const node = scrubberRef.current
    if (!node || scrubbing.current) return
    const next = Math.round((progress?.fraction ?? 0) * 1000)
    if (node.value !== String(next)) node.value = String(next)
    node.style.setProperty('--pct', `${Math.round(next / 10)}%`)
  }, [progress?.fraction, settings.showScrubber])

  const goToFraction = useCallback((fraction: number) => {
    if (isFixed) {
      fixedStage.current?.goTo({ kind: 'fixed', page: Math.max(1, Math.round(fraction * Math.max(1, book.unitCount))) })
      return
    }
    stage.current?.goToFraction(fraction)
  }, [book.unitCount, isFixed])

  /**
   * Walking the reader's own marks.
   *
   * The list is ordered by chapter then offset rather than by when each was made, because a reader
   * pressing J wants the next passage further into the book, not the next one they happened to mark.
   * A step is taken from the mark the reader is standing on rather than from the top of the page: two
   * marks can share a page, and a key that stops moving is a key they will call broken. The cursor is
   * dropped the moment the page under it changes, which is the reader having moved on their own.
   */
  const cursorRef = useRef<{ chapter: number; start: number; page: string } | null>(null)
  /** The step whose page has not been reported yet, which also answers for a step that stayed on it. */
  const pendingStepRef = useRef<{ chapter: number; start: number } | null>(null)

  useEffect(() => {
    const pending = pendingStepRef.current
    if (!pending) return
    pendingStepRef.current = null
    const position = progress?.position
    cursorRef.current = position?.kind === 'epub'
      ? { chapter: pending.chapter, start: pending.start, page: `${position.chapter}:${position.offset}` }
      : null
  }, [progress?.position])

  const stepHighlight = useCallback((direction: 1 | -1) => {
    if (!list.length) {
      toast({ title: t('reading.no_highlights'), tone: 'warning' })
      return
    }
    const here = activeStage.current?.current()
    const unit = here?.kind === 'epub' ? here.chapter : here?.kind === 'fixed' ? here.page - 1 : 0
    const offset = here?.kind === 'epub' ? here.offset : 0
    const standing = cursorRef.current
    const from = pendingStepRef.current ?? (standing && standing.page === `${unit}:${offset}`
      ? { chapter: standing.chapter, start: standing.start }
      : { chapter: unit, start: offset })
    const ordered = list.toSorted((a, b) => a.chapter - b.chapter || a.start - b.start)
    const after = ordered.findIndex((one) => one.chapter > from.chapter || (one.chapter === from.chapter && one.start > from.start))
    let before = -1
    for (let i = ordered.length - 1; i >= 0; i -= 1) {
      const one = ordered[i]!
      if (one.chapter < from.chapter || (one.chapter === from.chapter && one.start < from.start)) { before = i; break }
    }
    const next = direction > 0 ? ordered[after < 0 ? 0 : after] : ordered[before < 0 ? ordered.length - 1 : before]
    goToPosition(isFixed ? { kind: 'fixed', page: next.chapter + 1 } : { kind: 'epub', chapter: next.chapter, offset: next.start })
    pendingStepRef.current = isFixed ? null : { chapter: next.chapter, start: next.start }
  }, [activeStage, goToPosition, isFixed, list, progress?.position, toast])

  const reportChapter = useCallback((index: number) => {
    setChapter(index)
    setPage((current) => ({ ...current, page: 1 }))
  }, [])

  const currentChapterTitle = chapterLabel ?? ''

  function turn(direction: 1 | -1): void {
    if (isFixed) {
      turnFixed(direction)
      return
    }
    setSelection(null)
    setComment(null)
    if (direction > 0) stage.current?.next()
    else stage.current?.prev()
  }

  const { mark, addMark, copySelection, commentOnSelection } = useReaderSelectionActions({ selection, setSelection, setComment, bookId: book.id, chapter, addHighlight, refreshAutoNote, toast, defaultHighlightColor: settings.defaultHighlightColor, getPosition: () => activeStage.current?.current() ?? null })

  useReaderShortcuts({
    panel,
    overlayOpen: Boolean(footnote || panel || lookup || comment || selection),
    onClose: () => {
      if (comment) setComment(null)
      else if (selection) setSelection(null)
      else if (lookup) setLookup(null)
      else if (panel) setPanel(null)
    },
    onPanel: setPanel,
    turn,
    goToFraction,
    toggleFullscreen,
    addMark,
    stepHighlight,
  })

  const { translateSelection, collectWord } = useReaderLookupActions({ selection, setSelection, setLookup, bookId: book.id, bookTitle: book.title, translateTo: settings.translateTo, translateEngine: settings.translateEngine, toast })

  const timer = useReadingTimer(book.id, settings.timerEnabled, settings.dailyGoalMinutes)

  const openNote = useCallback(async () => {
    const { ensureReadingNote } = await import('../reading-note')
    const id = await ensureReadingNote(book, list, noteId)
    if (!id) {
      toast({ title: t('reading.note_failed'), tone: 'danger' })
      return
    }
    if (id !== noteId) linkNote(book.id, id)
    navigateToPath('/notes')
    useUi.getState().openExplorer()
    void useNotes.getState().openNote(id)
  }, [book, linkNote, list, noteId, toast])

  const search = useCallback(async (term: string): Promise<PanelHit[]> => {
    if (isFixed) return (await fixedSearch.current?.(term)) ?? []
    if (!handle) return []
    const hits = await searchBook(handle, term, 400)
    return hits.map((hit) => ({ unit: hit.chapter, offset: hit.offset, before: hit.before, match: hit.match, after: hit.after }))
  }, [handle, isFixed])

  function turnFixed(direction: 1 | -1): void {
    setSelection(null)
    setComment(null)
    if (direction > 0) fixedStage.current?.next()
    else fixedStage.current?.prev()
  }

  const onFixedPosition = useCallback((position: BookPosition, fraction: number) => {
    setProgress({ bookId: book.id, position, fraction, updatedAt: Date.now(), finishedAt: progress?.finishedAt ?? null })
  }, [book.id, progress?.finishedAt, setProgress])

  const reportFixedPage = useCallback((next: number, total: number) => {
    setPage((current) => (current.page === next && current.pages === total ? current : { page: next, pages: total }))
  }, [])

  const onFixedSelection = useCallback((next: { page: number; start: number; end: number; text: string; rect: DOMRect; prefix: string; suffix: string } | null) => {
    setSelection(next ? { start: next.start, end: next.end, text: next.text, rect: next.rect, chapter: next.page - 1, prefix: next.prefix, suffix: next.suffix } : null)
  }, [])

  function openFromMore(name: Exclude<PanelName, null>): () => void {
    return () => {
      setPanel(panel === name ? null : name)
      setMoreAt(null)
    }
  }

  function moreItems(): MenuItem[] {
    return readerMoreItems(panel, openFromMore, () => { setMoreAt(null); void openNote() })
  }

  
  const highlightsHere = useMemo(
    () => list.filter((one) => one.chapter === chapter).sort((a, b) => a.start - b.start),
    [chapter, list],
  )

  // A fixed-layout book reports its own failures from inside its stage; the package handle has
  // nothing useful to say about a file it was never asked to open.
  if (!isFixed && error) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
        <p className="text-[length:var(--text-13)] font-medium text-[var(--text-primary)]">{t('reading.book_failed')}</p>
        <p className="max-w-sm text-[length:var(--text-12-5)] leading-relaxed text-[var(--text-tertiary)]">
          {error === 'missing' ? t('reading.book_missing_hint')
            : error === 'unsupported' ? t('reading.book_unsupported_hint')
              : t('reading.book_corrupt_hint')}
        </p>
        <Button size="sm" variant="secondary" onClick={() => navigateToPath('/reading')}>
          {t('reading.back_to_shelf')}
        </Button>
      </div>
    )
  }

  return (
    <div
      ref={rootRef}
      className="relative flex h-full min-h-0 flex-col"
      data-reader-root=""
      data-page-buttons={settings.pageButtons}
      data-selection-labels={settings.selectionLabels ? 'true' : 'false'}
      data-fullscreen={fullscreen ? 'true' : 'false'}
      data-scrubber={settings.showScrubber ? 'true' : 'false'}
      style={{ background: theme.background }}
    >
      {isFixed ? (
        <FixedStage
          ref={fixedStage}
          book={book}
          settings={settings}
          theme={theme}
          highlights={list}
          start={linkedPosition ?? progress?.position ?? null}
          zoom={zoom}
          onPosition={onFixedPosition}
          onSelection={onFixedSelection}
          onMarkClick={(ids, rect) => {
            setSelection(null)
            setComment({ ids, rect })
          }}
          onPage={reportFixedPage}
          onSearchReady={(fn) => { fixedSearch.current = fn }}
          paging={paging}
        />
      ) : !handle ? (
        <div className="flex h-full items-center justify-center text-[length:var(--text-12-5)] text-[var(--text-quaternary)]">
          {t('reading.opening_book')}
        </div>
      ) : (
        <EpubStage
          ref={stage}
          handle={handle}
          settings={settings}
          theme={theme}
          highlights={highlightsHere}
          start={linkedPosition ?? progress?.position ?? null}
          weights={book.unitWeights}
          onPosition={onPosition}
          onPageChange={(next, total) => {
            // A card pinned to a word that has just moved off the page is a card about nothing.
            setFootnote(null)
            setPage({ page: next, pages: total })
          }}
          onSelection={setSelection}
          onFootnote={setFootnote}
          onMarkClick={(ids, rect) => {
            setSelection(null)
            setComment({ ids, rect })
          }}
          onChapter={(index) => {
            setFootnote(null)
            reportChapter(index)
          }}
          paging={paging}
        />
      )}

      {footnote ? (
        <FootnotePopover
          note={{ text: footnote.text, label: footnote.label }}
          anchor={footnote.rect}
          onJump={footnote.onJump}
          onClose={() => setFootnote(null)}
        />
      ) : null}

      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {t('reading.reader_position_value0_value1', { value0: page.page, value1: page.pages })}
      </div>
      <ReaderTopBar
        title={book.title}
        hidden={hudHidden}
        narrow={narrow}
        panel={panel}
        onTogglePanel={(name) => setPanel((current) => current === name ? null : name)}
        onBack={() => navigateToPath('/reading')}
        onOpenNote={() => void openNote()}
        assistantOpen={assistantOpen}
        onToggleAssistant={() => toggleAssistant()}
        timer={{ enabled: settings.timerEnabled, todaySeconds: timer.todaySeconds, sessionSeconds: timer.sessionSeconds }}
        readAloudPlaying={readAloud.playing}
        indexing={indexProgress}
        onIndex={startIndexing}
        fullscreen={fullscreen}
        onFullscreen={toggleFullscreen}
        zoom={isFixed ? zoom : null}
        onZoom={setZoom}
        onMore={setMoreAt}
      />

      <ReaderBottomBar
        book={book}
        hidden={bottomHudHidden}
        page={page}
        fraction={progress?.fraction ?? 0}
        chapterTitle={currentChapterTitle}
        minutesLeft={minutesLeft}
        onJump={goToPosition}
        onTurn={turn}
        dimming={settings.dimming}
        download={downloading ? { title: book.title, percent: syncPercent } : null}
      />

      {settings.showScrubber ? (
        <ReaderScrubber
          fraction={progress?.fraction ?? 0}
          inputRef={scrubberRef}
          scrubbing={scrubbing}
          onScrubTo={scrubTo}
        />
      ) : null}

      <ReaderOverlayLayer
        book={book}
        theme={theme}
        settings={settings}
        panel={panel}
        onClosePanel={() => setPanel(null)}
        onTocJump={(position, fragment) => {
          if (isFixed && position.kind === 'fixed') fixedStage.current?.goTo(position)
          else stage.current?.goTo(position, fragment)
          setPanel(null)
        }}
        handle={handle}
        fixed={isFixed}
        list={list}
        onJump={goToPosition}
        onHighlightRemove={(id) => { removeHighlight(book.id, id); refreshAutoNote() }}
        onHighlightComment={(id, commentText) => { updateHighlight(book.id, id, { comment: commentText }); refreshAutoNote() }}
        speech={{
          playing: readAloud.playing,
          paused: readAloud.paused,
          sentence: readAloud.sentences[readAloud.index]?.text ?? '',
          index: readAloud.index,
          total: readAloud.sentences.length,
          rate: speechRate,
          sleepMinutes: speechSleepMinutes,
          onRate: setSpeechRate,
          onSleep: setSpeechSleepMinutes,
          onPlayPause: readAloud.playing && !readAloud.paused ? readAloud.pause : readAloud.play,
          onStop: readAloud.stop,
        }}
        search={search}
        start={linkedPosition ?? progress?.position ?? null}
        selection={selection}
        onSelectionHighlight={mark}
        onSelectionComment={commentOnSelection}
        onSelectionCopy={copySelection}
        onSelectionTranslate={() => void translateSelection()}
        lookup={lookup}
        onCollectWord={(outcome) => void collectWord(outcome)}
        onCloseLookup={() => setLookup(null)}
        moreAt={moreAt}
        onCloseMore={() => setMoreAt(null)}
        moreItems={moreItems()}
        comment={comment}
        onCloseComment={() => setComment(null)}
        onEditComment={(id, patch) => { updateHighlight(book.id, id, patch); refreshAutoNote() }}
        onRemoveComment={(id) => {
          removeHighlight(book.id, id)
          refreshAutoNote()
          setComment(null)
        }}
      />
    </div>
  )
}
