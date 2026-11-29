import { useId, useMemo, type ReactElement } from 'react'
import { Play } from 'lucide-react'
import type { MusicTrack } from '@shared/music/model'
import { musicArtistNames } from '@shared/music/format'
import { SectionHeader } from './SectionHeader'
import { Cover } from './Cover'
import { musicText } from './labels'
import { similarTracks } from '../recommendations'
import type { MusicHistoryItem } from '../store/library'
import { useMusicPlayer } from '../store/player'

export interface SimilarTracksProps {
  seed: MusicTrack
  candidates: readonly MusicTrack[]
  title: string
  description: string
  limit?: number
  history?: readonly MusicHistoryItem[]
}

/** A local-metadata recommendation shelf; it never asks the provider for a similar result. */
export function SimilarTracks({
  seed,
  candidates,
  title,
  description,
  limit = 12,
  history = [],
}: SimilarTracksProps): ReactElement | null {
  const titleId = useId()
  const recommendations = useMemo(
    () => similarTracks(seed, candidates, limit, history),
    [seed, candidates, limit, history],
  )
  if (recommendations.length === 0) return null
  const tracks = recommendations.map((entry) => entry.item)

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-[var(--sp-3)]">
      <SectionHeader id={titleId} title={title} description={description} />
      <ul className="grid gap-[var(--sp-2)] xl:grid-cols-2">
        {recommendations.map(({ item, reason }) => (
          <li key={item.id}>
            <button
              type="button"
              className="flex w-full items-center gap-[var(--sp-3)] rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-[var(--sp-2)] text-left hover:bg-[var(--bg-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
              aria-label={musicText('music.similar.play_track', { title: item.title })}
              onClick={() => { void useMusicPlayer.getState().playTrack(item, { queue: tracks }) }}
            >
              <Cover trackId={item.id} src={item.coverUrl || undefined} version={item.updatedAt} size="md" radius="md" />
              <span className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="truncate text-[length:var(--text-13-5)] font-medium text-[var(--text-primary)]">{item.title}</span>
                <span className="truncate text-[length:var(--text-12)] text-[var(--text-secondary)]">{musicArtistNames(item)}</span>
                <span className="truncate text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{musicText(reason)}</span>
              </span>
              <Play size={16} aria-hidden="true" className="shrink-0 text-[var(--accent)]" />
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}
