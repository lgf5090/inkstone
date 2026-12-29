/**
 * The lyric surface shared by the side panel and the full-screen layer.
 *
 * A lyric is read once per track, merged with its translation, then drawn from the player's own
 * position. The only persisted state is the per-track offset: translation and appearance belong to
 * `useMusicSettings`, and the active line is derived rather than stored.
 *
 * A track with no lyric is a normal answer, not a failed request. The panel says so and playback
 * carries on; only a transport or provider failure offers a retry.
 */
import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactElement, type ReactNode } from 'react'
import { Download, Languages, ListMusic, Maximize2, Music2, PictureInPicture2, RefreshCw, Search, Settings2, Sparkles } from 'lucide-react'
import { isInstrumentalLyrics, type LyricLine } from '@shared/music/lyrics'
import { musicTrackKey, type MusicTrack } from '@shared/music/model'
import { cn } from '../../../lib/cn'
import { useUi } from '../../../store/ui'
import { Button, IconButton, Spinner } from '../../../components/primitives'
import { defaultLyricTranslationLang, translateTrackLyrics } from '../lyrics-ai'
import { selectCurrentTrack, useMusicPlayer } from '../store/player'
import { musicAudioEngine } from '../player/engine'
import { openLyricPip, supportsDocumentPip } from '../player/pip'
import { useActiveLineScroll } from '../lyrics/lyrics-scroll'
import { downloadLyricPoster, renderLyricPoster } from '../lyrics/poster'
import { activeLyricLine, useActiveLyricLine, useTrackLyrics } from '../lyrics/document'
import { useLyricOffset } from '../lyrics/offset'
import type { MusicLyricMatchStatus, MusicLyricStatus } from '../lyrics/document'
import { convertScript } from '../lyrics/chinese-variant'
import { QuietCommentLayer } from '../comments/QuietCommentLayer'
import { useMusicSettings } from '../store/settings'
import { useMusicUi } from '../store/ui'
import { LyricSettings } from './LyricSettings'
import { LyricMatchDialog } from './LyricMatchDialog'
import { LyricLineContent, LyricOffsetControls, LyricTranslation } from './LyricLineParts'
import { LyricLineActions } from './LyricLineActions'
import { musicText } from './labels'

export { useActiveLineScroll } from '../lyrics/lyrics-scroll'
export {
  MUSIC_LYRIC_OFFSET_FINE_MS,
  MUSIC_LYRIC_OFFSET_LIMIT_MS,
  MUSIC_LYRIC_OFFSET_STEP_MS,
  clampLyricOffset,
  clearAllLyricOffsets,
  formatLyricOffset,
  lyricOffsetStorageKey,
  readLyricOffset,
  useLyricOffset,
  writeLyricOffset,
} from '../lyrics/offset'
export {
  activeLyricLine,
  lyricTextOf,
  useActiveLyricLine,
  useTrackLyrics,
} from '../lyrics/document'
export type { MusicLyricDocument, MusicLyricMatchStatus, MusicLyricStatus } from '../lyrics/document'
export { LyricLineContent, LyricOffsetControls } from './LyricLineParts'

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function LyricEmpty({
  status,
  noTrack,
  error,
  onRetry,
  canMatch,
  matchStatus,
  matchError,
  matchLowConfidence,
  onMatch,
  onImport,
}: {
  status: MusicLyricStatus
  noTrack: boolean
  error: string | null
  onRetry: () => void
  canMatch: boolean
  matchStatus: MusicLyricMatchStatus
  matchError: string | null
  matchLowConfidence?: boolean
  onMatch: () => void
  onImport: () => void
}): ReactElement {
  const key = noTrack
    ? 'music.lyrics.no_track'
    : status === 'error'
      ? 'music.lyrics.error'
      : 'music.lyrics.empty'
  return (
    <div className="flex min-h-[180px] flex-1 flex-col items-center justify-center gap-3 px-4 text-center">
      <Music2 size={22} aria-hidden="true" className="text-[var(--text-quaternary)]" />
      <p className="music-lyrics__empty" title={status === 'error' ? error ?? undefined : undefined}>
        {musicText(key)}
      </p>
      {!noTrack && (
        <div className="flex flex-wrap items-center justify-center gap-2">
          {canMatch && (
            <Button
              size="sm"
              icon={<Search size={13} />}
              loading={matchStatus === 'loading'}
              disabled={matchStatus === 'loading'}
              onClick={onMatch}
            >
              {matchStatus === 'loading'
                ? musicText('music.lyrics.match_loading')
                : matchStatus === 'error'
                  ? musicText('music.lyrics.match_retry')
                  : musicText('music.lyrics.match')}
            </Button>
          )}
          <Button size="sm" variant="secondary" icon={<ListMusic size={13} />} onClick={onImport}>
            {musicText('music.lyrics.match.title')}
          </Button>
        </div>
      )}
      {!noTrack && matchStatus === 'error' && (
        <p role="alert" title={matchError ?? undefined} className="text-[length:var(--text-11)] text-[var(--text-secondary)]">
          {matchLowConfidence ? musicText('music.lyrics.match.no_confident_match') : musicText('music.lyrics.match_failed')}
        </p>
      )}
      {!noTrack && (
        <Button
          size="sm"
          variant="ghost"
          icon={<RefreshCw size={13} />}
          disabled={matchStatus === 'loading'}
          onClick={onRetry}
        >
          {musicText('music.lyrics.retry')}
        </Button>
      )}
    </div>
  )
}

export interface LyricPanelProps {
  /** Defaults to the playing track; pass null to render an idle panel. */
  track?: MusicTrack | null
  /** `side` is a fixed right column, `embedded` fills whatever box the page gives it. */
  variant?: 'side' | 'embedded'
  className?: string
}

export function LyricPanel({ track, variant = 'embedded', className }: LyricPanelProps): ReactElement {
  const current = useMusicPlayer(selectCurrentTrack)
  const resolved = track === undefined ? current : track
  const positionMs = useMusicPlayer((state) => state.positionMs)
  const playing = useMusicPlayer((state) => state.status === 'playing')
  const seek = useMusicPlayer((state) => state.seek)
  const setLyricsOpen = useMusicUi((state) => state.setLyricsOpen)
  const preferences = useMusicSettings((state) => state.local.lyrics)
  const setLyrics = useMusicSettings((state) => state.setLyrics)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [matchDialogOpen, setMatchDialogOpen] = useState(false)
  const [posterBusy, setPosterBusy] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)
  const lyric = useTrackLyrics(resolved)
  const [offset, setOffset] = useLyricOffset(resolved)
  const lyricStateRef = useRef({ lyric, offset })
  lyricStateRef.current = { lyric, offset }
  const activeIndex = useActiveLyricLine(lyric.lines, positionMs, offset, playing)
  const { manualBrowsing, backToCurrentLine } = useActiveLineScroll(scrollRef, activeIndex, resolved ? musicTrackKey(resolved.provider, resolved.providerId) : '')
  const [aiStatus, setAiStatus] = useState<'idle' | 'loading' | 'error' | 'ready'>('idle')
  const [aiError, setAiError] = useState<string | null>(null)
  const [aiModel, setAiModel] = useState('')
  // The timestamps this session's AI translation wrote. Regenerating replaces those lines and leaves
  // a provider translation — which may cover only some lines — untouched.
  const aiAppliedRef = useRef<Set<number>>(new Set())
  const mergeTranslation = lyric.mergeTranslation
  const trackId = resolved?.id ?? null
  // Read during the request's own await: a translation that lands after the reader changed track
  // belongs to the track it was asked for, not to the lines now on screen.
  const trackIdRef = useRef<string | null>(trackId)
  trackIdRef.current = trackId

  useEffect(() => {
    setAiStatus('idle')
    setAiError(null)
    setAiModel('')
    aiAppliedRef.current = new Set()
  }, [trackId])

  // A lyric reload starts from the provider's document again; the previous AI layer is gone with it.
  useEffect(() => {
    if (lyric.status === 'ready') return
    setAiStatus('idle')
    setAiError(null)
    aiAppliedRef.current = new Set()
  }, [lyric.status])

  const requestAiTranslation = useCallback(async (force: boolean) => {
    if (!resolved) return
    const requestedTrack = resolved.id
    setAiStatus('loading')
    setAiError(null)
    try {
      const answer = await translateTrackLyrics(requestedTrack, defaultLyricTranslationLang(), force)
      if (trackIdRef.current !== requestedTrack) return
      mergeTranslation(answer.lines, aiAppliedRef.current)
      aiAppliedRef.current = new Set(answer.lines.map((line) => Math.round(line.startTime / 100) * 100))
      setAiModel(answer.model)
      setAiStatus('ready')
      // The action exists to show the translation; making the reader find the separate toggle first
      // would hide the result of the call they just made.
      if (!preferences.showTranslation) setLyrics({ showTranslation: true })
    } catch (reason) {
      if (trackIdRef.current !== requestedTrack) return
      // The panel keeps the provider lyric visible and offers the same action again; the failure
      // line is the panel's own words and the server's detail stays in its title.
      setAiStatus('error')
      setAiError(describe(reason))
    }
  }, [mergeTranslation, preferences.showTranslation, resolved, setLyrics])

  const hasTimedLines = lyric.lines.some((line) => line.startTime >= 0 && line.fullText.trim())
  const firstTimedIndex = lyric.lines.findIndex((line) => line.startTime >= 0)
  const canMatchLyrics = lyric.status === 'ready'
    && lyric.lines.length === 0
    && Boolean(resolved && resolved.provider !== 'netease' && resolved.kind === 'song')
  const instrumental = isInstrumentalLyrics(lyric.lines)
  const offerAiTranslation = lyric.status === 'ready'
    && hasTimedLines
    && !instrumental
    && lyric.providerTranslationIncomplete
  const estimatedRhythm = preferences.wordByWord
    && lyric.lines.some((line) => line.startTime >= 0 && line.fullText.trim() && line.words.length === 0)

  const lineStyle: CSSProperties = {
    fontSize: preferences.fontSize,
    lineHeight: preferences.lineHeight,
    textAlign: preferences.align,
  }
  const shiftedTime = positionMs + offset

  const seekToLine = (line: LyricLine): void => {
    if (line.startTime < 0) return
    // Undo the offset: the reader asked for this line, not for where the offset currently puts it.
    seek(Math.max(0, line.startTime - offset))
  }

  const openLyricFloatWindow = async (): Promise<void> => {
    const opened = await openLyricPip(() => {
      const { lyric: doc, offset: currentOffset } = lyricStateRef.current
      const now = musicAudioEngine.currentTimeMs() || useMusicPlayer.getState().positionMs
      const index = activeLyricLine(doc.lines, now, currentOffset)
      const currentPrefs = useMusicSettings.getState().local.lyrics
      const variant = currentPrefs.scriptVariant
      const textAt = (i: number): string => {
        const entry = doc.lines[i]
        return entry ? convertScript(entry.fullText, variant) : ''
      }
      const activeLine = index >= 0 ? doc.lines[index] : undefined
      return {
        title: resolved?.title ?? '',
        primary: index >= 0 ? textAt(index) : textAt(0),
        secondary: activeLine?.translation && currentPrefs.showTranslation ? convertScript(activeLine.translation, variant) : '',
        next: index >= 0 ? textAt(index + 1) : '',
      }
    })
    if (!opened) useUi.getState().toast({ title: musicText('music.lyrics.pip_unsupported'), tone: 'warning' })
  }

  const exportPoster = async (): Promise<void> => {
    if (!resolved || posterBusy) return
    setPosterBusy(true)
    try {
      const blob = await renderLyricPoster({
        track: resolved,
        lines: lyric.lines,
        activeIndex,
        showTranslation: preferences.showTranslation,
      })
      downloadLyricPoster(blob, resolved)
      useUi.getState().toast({ title: musicText('music.lyrics.poster_success'), tone: 'success' })
    } catch (error) {
      useUi.getState().toast({
        title: musicText('music.lyrics.poster_failed'),
        description: describe(error),
        tone: 'danger',
      })
    } finally {
      setPosterBusy(false)
    }
  }

  return (
    <section
      aria-label={musicText('music.lyrics.panel')}
      className={cn(
        'relative flex min-h-0 flex-col bg-[var(--bg-sunken)] text-[var(--text-primary)]',
        variant === 'side'
          ? 'h-full w-[320px] shrink-0 border-l border-[var(--border-subtle)]'
          : 'flex-1',
        className,
      )}
    >
      <header className="flex shrink-0 items-center gap-1 border-b border-[var(--border-subtle)] px-3 py-2">
        <h2 className="min-w-0 flex-1 truncate text-[length:var(--text-12)] font-semibold tracking-[var(--tracking-section)] uppercase text-[var(--text-tertiary)]">
          {musicText('music.lyrics.title')}
        </h2>
        <IconButton
          size="xs"
          label={musicText('music.lyrics.match.title')}
          disabled={!resolved}
          onClick={() => setMatchDialogOpen(true)}
        >
          <ListMusic size={14} />
        </IconButton>
        <IconButton
          size="xs"
          label={musicText('music.lyrics.poster')}
          disabled={!resolved || lyric.lines.length === 0 || posterBusy}
          onClick={() => { void exportPoster() }}
        >
          {posterBusy ? <Spinner size={12} /> : <Download size={14} />}
        </IconButton>
        <IconButton
          size="xs"
          label={musicText('music.lyrics.settings')}
          active={settingsOpen}
          aria-expanded={settingsOpen}
          onClick={() => setSettingsOpen((open) => !open)}
        >
          <Settings2 size={14} />
        </IconButton>
        <IconButton
          size="xs"
          label={supportsDocumentPip() ? musicText('music.lyrics.pip_open') : musicText('music.lyrics.pip_unsupported')}
          disabled={!resolved}
          onClick={() => { void openLyricFloatWindow() }}
        >
          <PictureInPicture2 size={14} />
        </IconButton>
        <IconButton
          size="xs"
          label={musicText('music.lyrics.fullscreen')}
          disabled={!resolved}
          onClick={() => setLyricsOpen(true)}
        >
          <Maximize2 size={14} />
        </IconButton>
      </header>

      {settingsOpen && <LyricSettings className="shrink-0 border-b border-[var(--border-subtle)]" />}
      {resolved && (
        <LyricMatchDialog
          trackId={resolved.id}
          kind={resolved.kind}
          provider={resolved.provider}
          open={matchDialogOpen}
          onClose={() => setMatchDialogOpen(false)}
          onChanged={lyric.retry}
        />
      )}

      <div
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 py-4"
        role="group"
        aria-label={musicText('music.lyrics.lines')}
      >
        {lyric.status === 'loading' && (
          <div className="flex min-h-[160px] items-center justify-center gap-2 text-[var(--text-tertiary)]">
            <Spinner size={14} />
            <span className="text-[length:var(--text-12)]">{musicText('music.lyrics.loading')}</span>
          </div>
        )}

        {lyric.status !== 'loading' && instrumental && (
          <div className="flex min-h-[180px] flex-1 flex-col items-center justify-center gap-3 px-4 text-center">
            <Music2 size={22} aria-hidden="true" className="text-[var(--text-quaternary)]" />
            <p className="music-lyrics__empty">{musicText('music.lyrics.instrumental')}</p>
          </div>
        )}

        {lyric.status !== 'loading' && !instrumental && lyric.lines.length === 0 && (
          <LyricEmpty
            status={lyric.status}
            noTrack={!resolved}
            error={lyric.error}
            onRetry={lyric.retry}
            canMatch={canMatchLyrics}
            matchStatus={lyric.matchStatus}
            matchError={lyric.matchError}
            matchLowConfidence={lyric.matchLowConfidence}
            onMatch={() => { void lyric.matchLyrics() }}
            onImport={() => setMatchDialogOpen(true)}
          />
        )}

        {lyric.lines.map((line, index) => {
          const active = index === activeIndex
          const opacity = active ? undefined : 'opacity-60 hover:opacity-100'
          const content: ReactNode = (
            <>
              <LyricLineContent
                line={line}
                timeMs={shiftedTime}
                offsetMs={offset}
                playing={playing}
                wordByWord={active && preferences.wordByWord}
                variant={preferences.scriptVariant}
                roma={lyric.romas[index]}
                showRomanization={preferences.showRomanization}
              />
              {preferences.showTranslation && <LyricTranslation line={line} variant={preferences.scriptVariant} />}
            </>
          )
          if (line.startTime < 0) {
            return (
              <div key={`label-${index}`} className="group flex items-start gap-1">
                <p className={cn('music-lyrics__line min-w-0 flex-1 px-1 py-1.5', opacity)} style={lineStyle}>
                  {content}
                </p>
                {resolved && (
                  <LyricLineActions
                    track={resolved}
                    line={line}
                    className="mt-1.5 opacity-60 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
                  />
                )}
              </div>
            )
          }
          return (
            <div key={`${line.startTime}-${index}`} className="group flex items-start gap-1">
              <button
                type="button"
                data-lyric-line
                tabIndex={active || (activeIndex < 0 && index === firstTimedIndex) ? 0 : -1}
                aria-current={active ? 'true' : undefined}
                data-lyric-active={active || undefined}
                onClick={() => seekToLine(line)}
                onKeyDown={(event) => {
                  const key = event.key
                  if (key !== 'ArrowDown' && key !== 'ArrowUp' && key !== 'Home' && key !== 'End') return
                  const buttons = Array.from(
                    event.currentTarget.closest('[role="group"]')?.querySelectorAll<HTMLButtonElement>('button[data-lyric-line]') ?? [],
                  )
                  const position = buttons.indexOf(event.currentTarget)
                  if (position < 0) return
                  const target = key === 'Home'
                    ? 0
                    : key === 'End'
                      ? buttons.length - 1
                      : Math.max(0, Math.min(buttons.length - 1, position + (key === 'ArrowDown' ? 1 : -1)))
                  event.preventDefault()
                  buttons[target]?.focus()
                }}
                className={cn(
                  'music-lyrics__line block min-w-0 flex-1 cursor-pointer rounded-[var(--r-sm)] px-1 py-1.5',
                  'transition-colors duration-[var(--dur-fast)] ease-[var(--ease-out)]',
                  'hover:bg-[var(--bg-hover)] focus-visible:outline focus-visible:outline-2',
                  'focus-visible:outline-offset-1 focus-visible:outline-[var(--accent)]',
                  active ? 'music-lyrics__line--current' : opacity,
                )}
                style={lineStyle}
              >
                {content}
              </button>
              {resolved && (
                <LyricLineActions
                  track={resolved}
                  line={line}
                  className="mt-1.5 opacity-60 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
                />
              )}
            </div>
          )
        })}
      </div>

      {manualBrowsing && activeIndex >= 0 && (
        <div className="flex shrink-0 justify-center border-t border-[var(--border-subtle)] py-1">
          <Button size="sm" variant="secondary" onClick={backToCurrentLine}>
            {musicText('music.lyrics.back_to_current')}
          </Button>
        </div>
      )}

      <QuietCommentLayer lines={lyric.lines} loaded={lyric.status !== 'loading'} />

      <footer className="shrink-0 border-t border-[var(--border-subtle)] px-2 py-1.5">
        <div className="flex flex-col gap-1">
          {offerAiTranslation && (
            <div className="flex flex-wrap items-center gap-1.5">
              {aiStatus === 'ready' ? (
                <>
                  <span
                    className="inline-flex items-center gap-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]"
                    title={aiModel ? `${musicText('music.lyrics.ai_badge')} · ${aiModel}` : musicText('music.lyrics.ai_badge')}
                  >
                    <Sparkles size={12} aria-hidden="true" />
                    {musicText('music.lyrics.ai_badge')}
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2"
                    onClick={() => void requestAiTranslation(true)}
                  >
                    {musicText('music.lyrics.ai_regenerate')}
                  </Button>
                </>
              ) : (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2"
                  loading={aiStatus === 'loading'}
                  disabled={aiStatus === 'loading'}
                  icon={<Sparkles size={12} />}
                  title={musicText('music.lyrics.ai_privacy')}
                  onClick={() => void requestAiTranslation(aiStatus === 'error')}
                >
                  {aiStatus === 'loading'
                    ? musicText('music.lyrics.ai_translating')
                    : aiStatus === 'error'
                      ? musicText('music.lyrics.ai_retry')
                      : musicText('music.lyrics.ai_translate')}
                </Button>
              )}
              {aiStatus === 'error' && (
                <span
                  role="alert"
                  title={aiError ?? undefined}
                  className="text-[length:var(--text-11)] text-[var(--text-secondary)]"
                >
                  {musicText('music.lyrics.ai_failed')}
                </span>
              )}
            </div>
          )}
          {estimatedRhythm && (
            <p
              className="px-1 text-[length:var(--text-11)] text-[var(--text-quaternary)]"
              title={musicText('music.lyrics.estimated_hint')}
            >
              {musicText('music.lyrics.estimated_rhythm')}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-1">
            <IconButton
              size="xs"
              label={musicText('music.lyrics.translation')}
              active={preferences.showTranslation}
              aria-pressed={preferences.showTranslation}
              onClick={() => setLyrics({ showTranslation: !preferences.showTranslation })}
            >
              <Languages size={14} />
            </IconButton>
            <LyricOffsetControls offset={offset} onChange={setOffset} className="ml-auto" />
          </div>
        </div>
      </footer>
    </section>
  )
}
