/**
 * Per-line lyric actions: copy one displayed line and export a single-line lyric poster.
 *
 * Actions are siblings of the seek button rather than children, so the lyric row never nests
 * interactive controls.
 */
import { useState, type ReactElement } from 'react'
import { Copy, Image as ImageIcon } from 'lucide-react'
import type { LyricLine } from '@shared/music/lyrics'
import type { MusicTrack } from '@shared/music/model'
import { copyText } from '../../../lib/clipboard'
import { cn } from '../../../lib/cn'
import { IconButton, Spinner } from '../../../components/primitives'
import { useUi } from '../../../store/ui'
import { convertScript } from '../lyrics/chinese-variant'
import { downloadLyricPoster, renderLyricLinePoster } from '../lyrics/poster'
import { useMusicSettings } from '../store/settings'
import { musicText } from './labels'

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function LyricLineActions({
  track,
  line,
  className,
}: {
  track: MusicTrack
  line: LyricLine
  className?: string
}): ReactElement | null {
  const preferences = useMusicSettings((state) => state.local.lyrics)
  const [posterBusy, setPosterBusy] = useState(false)
  const text = convertScript(line.fullText, preferences.scriptVariant).trim()
  if (!text) return null

  const copyLine = async (): Promise<void> => {
    const copied = await copyText(text)
    useUi.getState().toast({
      title: musicText(copied ? 'music.lyrics.copy_line_success' : 'music.lyrics.copy_line_failed'),
      tone: copied ? 'success' : 'danger',
    })
  }

  const exportLinePoster = async (): Promise<void> => {
    if (posterBusy) return
    setPosterBusy(true)
    try {
      const blob = await renderLyricLinePoster({
        track,
        line: { ...line, fullText: text },
        showTranslation: preferences.showTranslation,
      })
      downloadLyricPoster(blob, track, 'lyric-line')
      useUi.getState().toast({ title: musicText('music.lyrics.line_poster_success'), tone: 'success' })
    } catch (error) {
      useUi.getState().toast({
        title: musicText('music.lyrics.line_poster_failed'),
        description: describe(error),
        tone: 'danger',
      })
    } finally {
      setPosterBusy(false)
    }
  }

  return (
    <span className={cn('flex shrink-0 items-center gap-0.5', className)}>
      <IconButton
        size="xs"
        label={musicText('music.lyrics.copy_line')}
        onClick={() => { void copyLine() }}
      >
        <Copy size={12} />
      </IconButton>
      <IconButton
        size="xs"
        label={musicText('music.lyrics.line_poster')}
        disabled={posterBusy}
        onClick={() => { void exportLinePoster() }}
      >
        {posterBusy ? <Spinner size={11} /> : <ImageIcon size={12} />}
      </IconButton>
    </span>
  )
}
