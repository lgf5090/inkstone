import type { ReactElement } from 'react'
import { Minus, Plus } from 'lucide-react'
import type { LyricLine } from '@shared/music/lyrics'
import { cn } from '../../../lib/cn'
import { Button, IconButton } from '../../../components/primitives'
import { KaraokeLine } from '../lyrics/karaoke-line'
import { convertScript } from '../lyrics/chinese-variant'
import {
  MUSIC_LYRIC_OFFSET_FINE_MS,
  MUSIC_LYRIC_OFFSET_LIMIT_MS,
  MUSIC_LYRIC_OFFSET_STEP_MS,
  formatLyricOffset,
} from '../lyrics/offset'
import { musicText } from './labels'

export type LyricScriptVariant = 'original' | 'simplified' | 'traditional'

export interface LyricLineContentProps {
  line: LyricLine
  timeMs: number
  wordByWord: boolean
  offsetMs?: number
  playing?: boolean
  variant?: LyricScriptVariant
  roma?: string
  showRomanization?: boolean
}

/** One line's text, filled word by word at the audio element's own clock. */
export function LyricLineContent({
  line,
  timeMs,
  wordByWord,
  offsetMs = 0,
  playing = false,
  variant = 'original',
  roma,
  showRomanization = false,
}: LyricLineContentProps): ReactElement {
  const plain = convertScript(line.fullText, variant)
  const romaNode = showRomanization && roma
    ? <span className="music-lyrics__translation block">{roma}</span>
    : null
  if (!wordByWord) {
    return (
      <>
        {plain}
        {romaNode}
      </>
    )
  }
  const displayLine = variant === 'original'
    ? line
    : {
        ...line,
        fullText: plain,
        words: line.words.map((word) => ({ ...word, text: convertScript(word.text, variant) })),
      }
  return (
    <>
      <KaraokeLine line={displayLine} timeMs={timeMs} offsetMs={offsetMs} playing={playing} />
      {romaNode}
    </>
  )
}

export function LyricTranslation({ line, variant }: { line: LyricLine; variant?: LyricScriptVariant }): ReactElement | null {
  if (!line.translation) return null
  return <span className="music-lyrics__translation">{convertScript(line.translation, variant)}</span>
}

/** The shared offset controls: two steps, the value and a reset once the value is not zero. */
export function LyricOffsetControls({
  offset,
  onChange,
  className,
}: {
  offset: number
  onChange: (next: number) => void
  className?: string
}): ReactElement {
  return (
    <div className={cn('flex flex-wrap items-center gap-1', className)} role="group" aria-label={musicText('music.lyrics.offset')}>
      <IconButton
        size="xs"
        label={musicText('music.lyrics.offset_decrease')}
        disabled={offset <= -MUSIC_LYRIC_OFFSET_LIMIT_MS}
        onClick={() => onChange(offset - MUSIC_LYRIC_OFFSET_STEP_MS)}
      >
        <Minus size={13} />
      </IconButton>
      <Button
        size="sm"
        variant="ghost"
        className="h-7 px-1.5 tabular-nums"
        aria-label={musicText('music.lyrics.offset_decrease_fine')}
        disabled={offset <= -MUSIC_LYRIC_OFFSET_LIMIT_MS}
        onClick={() => onChange(offset - MUSIC_LYRIC_OFFSET_FINE_MS)}
      >
        {musicText('music.lyrics.offset_decrease_fine_short')}
      </Button>
      <span aria-live="polite" className="min-w-[44px] text-center text-[length:var(--text-11)] tabular-nums text-[var(--text-secondary)]">
        {formatLyricOffset(offset)}
      </span>
      <Button
        size="sm"
        variant="ghost"
        className="h-7 px-1.5 tabular-nums"
        aria-label={musicText('music.lyrics.offset_increase_fine')}
        disabled={offset >= MUSIC_LYRIC_OFFSET_LIMIT_MS}
        onClick={() => onChange(offset + MUSIC_LYRIC_OFFSET_FINE_MS)}
      >
        {musicText('music.lyrics.offset_increase_fine_short')}
      </Button>
      <IconButton
        size="xs"
        label={musicText('music.lyrics.offset_increase')}
        disabled={offset >= MUSIC_LYRIC_OFFSET_LIMIT_MS}
        onClick={() => onChange(offset + MUSIC_LYRIC_OFFSET_STEP_MS)}
      >
        <Plus size={13} />
      </IconButton>
      {offset !== 0 && (
        <Button size="sm" variant="ghost" className="h-7 px-2" onClick={() => onChange(0)}>
          {musicText('music.lyrics.offset_reset')}
        </Button>
      )}
    </div>
  )
}

