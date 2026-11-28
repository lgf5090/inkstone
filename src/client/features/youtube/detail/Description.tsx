import { useMemo } from 'react'
import { parseDescription } from './description-parser'

export function Description({
  videoId,
  text,
  onSeek,
}: {
  videoId: string
  text: string
  onSeek: (seconds: number) => void
}) {
  const segments = useMemo(() => parseDescription(text), [text])
  return (
    <>
      {segments.map((segment, index) => {
        if (segment.type === 'text') return segment.value
        if (segment.type === 'timestamp') {
          return (
            <a
              key={`${segment.type}-${index}`}
              href={`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&t=${segment.seconds}`}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(event) => {
                if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
                event.preventDefault()
                onSeek(segment.seconds)
              }}
              className="font-medium text-[var(--accent)] hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
            >
              {segment.value}
            </a>
          )
        }
        return (
          <a
            key={`${segment.type}-${index}`}
            href={segment.href}
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium text-[var(--accent)] hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
          >
            {segment.value}
          </a>
        )
      })}
    </>
  )
}
