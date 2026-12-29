/**
 * Link an original track to an accompaniment rendition and switch between them while keeping the
 * exact playback position. Association is stored server-side per original track id.
 */
import { useEffect, useId, useState, type FormEvent, type ReactElement } from 'react'
import { Link2, Search, Unlink } from 'lucide-react'
import type { MusicTrack } from '@shared/music/model'
import { Button } from '../../../components/primitives'
import { Input } from '../../../components/form'
import { musicApi } from '../api'
import { useAccompanimentSession } from '../store/accompaniment-session'
import { selectCurrentTrack, useMusicPlayer } from '../store/player'
import { musicText } from './labels'

function labelFor(track: MusicTrack): string {
  const artist = track.artists.map((entry) => entry.name).join(' / ')
  return artist ? `${track.title} - ${artist}` : track.title
}

export function AccompanimentPanel({ className }: { className?: string }): ReactElement {
  const current = useMusicPlayer(selectCurrentTrack)
  const original = useAccompanimentSession((state) => state.original)
  const variant = useAccompanimentSession((state) => state.variant)
  const queryId = useId()
  const [linked, setLinked] = useState<MusicTrack | null>(null)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<MusicTrack[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    setLinked(null)
    setResults([])
    setError(null)
    if (!current || variant?.id === current.id) return
    void musicApi.instrumentalVariant(current.id)
      .then(async (answer) => {
        if (!active || !answer.variant?.targetTrackId) return
        const trackAnswer = await musicApi.track(answer.variant.targetTrackId)
        if (active) setLinked(trackAnswer.track)
      })
      .catch((reason: unknown) => {
        if (active) setError(musicText('music.accompaniment.error.load', { detail: reason instanceof Error ? reason.message : String(reason) }))
      })
    return () => { active = false }
  }, [current?.id, variant?.id])

  const runSearch = async (event?: FormEvent): Promise<void> => {
    event?.preventDefault()
    const term = query.trim()
    if (!term || busy) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const answer = await musicApi.search('song', term, 1, 8)
      setResults(answer.tracks.filter((track) => track.id !== current?.id))
    } catch (reason) {
      setError(musicText('music.accompaniment.error.search', { detail: reason instanceof Error ? reason.message : String(reason) }))
    } finally {
      setBusy(false)
    }
  }

  const bind = async (target: MusicTrack): Promise<void> => {
    if (!current || busy) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await musicApi.saveInstrumentalVariant(current.id, target.id)
      setLinked(target)
      setResults([])
      setNotice(musicText('music.accompaniment.bound', { name: target.title }))
    } catch (reason) {
      setError(musicText('music.accompaniment.error.save', { detail: reason instanceof Error ? reason.message : String(reason) }))
    } finally {
      setBusy(false)
    }
  }

  const unbind = async (): Promise<void> => {
    if (!current || busy) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await musicApi.deleteInstrumentalVariant(current.id)
      setLinked(null)
      setNotice(musicText('music.accompaniment.unbound'))
    } catch (reason) {
      setError(musicText('music.accompaniment.error.save', { detail: reason instanceof Error ? reason.message : String(reason) }))
    } finally {
      setBusy(false)
    }
  }

  const switchToVariant = async (): Promise<void> => {
    if (!current || !linked || busy) return
    setBusy(true)
    setError(null)
    try {
      useAccompanimentSession.getState().remember(current, linked)
      const switched = await useMusicPlayer.getState().switchCurrentTrack(linked)
      if (!switched) setError(musicText('music.accompaniment.error.switch'))
    } catch (reason) {
      setError(musicText('music.accompaniment.error.switch'))
    } finally {
      setBusy(false)
    }
  }

  const switchToOriginal = async (): Promise<void> => {
    if (!original || !variant || busy) return
    setBusy(true)
    setError(null)
    try {
      const switched = await useMusicPlayer.getState().switchCurrentTrack(original)
      if (switched) useAccompanimentSession.getState().clear()
    } finally {
      setBusy(false)
    }
  }

  if (!current) {
    return (
      <p className={className ?? undefined} role="status">
        {musicText('music.accompaniment.empty')}
      </p>
    )
  }

  const onVariant = Boolean(variant && original && variant.id === current.id)

  return (
    <section aria-label={musicText('music.accompaniment.title')} className={className}>
      <div className="flex flex-col gap-[var(--sp-3)]">
        <p className="text-[length:var(--text-12)] text-[var(--text-secondary)]">
          {musicText('music.accompaniment.current', { name: labelFor(current) })}
        </p>

        {onVariant && original ? (
          <div className="flex flex-wrap items-center justify-between gap-[var(--sp-2)] rounded-[var(--r-md)] border border-[var(--border-subtle)] p-[var(--sp-2)]">
            <span className="text-[length:var(--text-12)] text-[var(--text-primary)]">
              {musicText('music.accompaniment.switched_to_variant', { name: original.title })}
            </span>
            <Button size="sm" variant="primary" disabled={busy} onClick={() => { void switchToOriginal() }}>
              {musicText('music.accompaniment.switch_original')}
            </Button>
          </div>
        ) : linked ? (
          <div className="flex flex-wrap items-center justify-between gap-[var(--sp-2)] rounded-[var(--r-md)] border border-[var(--border-subtle)] p-[var(--sp-2)]">
            <span className="min-w-0 flex-1 truncate text-[length:var(--text-12)] text-[var(--text-primary)]">
              {musicText('music.accompaniment.linked', { name: labelFor(linked) })}
            </span>
            <div className="flex items-center gap-[var(--sp-1)]">
              <Button size="sm" variant="primary" icon={<Link2 size={13} />} disabled={busy} onClick={() => { void switchToVariant() }}>
                {musicText('music.accompaniment.switch_variant')}
              </Button>
              <Button size="sm" variant="ghost" icon={<Unlink size={13} />} disabled={busy} onClick={() => { void unbind() }}>
                {musicText('music.accompaniment.unbind')}
              </Button>
            </div>
          </div>
        ) : (
          <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
            {musicText('music.accompaniment.none')}
          </p>
        )}

        <form className="flex items-center gap-[var(--sp-2)]" onSubmit={(event) => { void runSearch(event) }}>
          <Input
            id={queryId}
            value={query}
            aria-label={musicText('music.accompaniment.search_label')}
            placeholder={musicText('music.accompaniment.search_placeholder')}
            onChange={(event) => setQuery(event.target.value)}
          />
          <Button type="submit" size="sm" variant="secondary" icon={<Search size={13} />} loading={busy} disabled={!query.trim()}>
            {musicText('music.accompaniment.search_action')}
          </Button>
        </form>
        {error && <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{error}</p>}
        {notice && <p role="status" className="text-[length:var(--text-12)] text-[var(--text-secondary)]">{notice}</p>}
        {results.length > 0 && (
          <ul className="flex max-h-52 flex-col gap-[var(--sp-1)] overflow-y-auto" aria-label={musicText('music.accompaniment.results')}>
            {results.map((track) => (
              <li key={track.id} className="flex items-center justify-between gap-[var(--sp-2)] rounded-[var(--r-sm)] border border-[var(--border-subtle)] px-[var(--sp-2)] py-[var(--sp-1)]">
                <span className="min-w-0 flex-1 truncate text-[length:var(--text-12)] text-[var(--text-primary)]">{labelFor(track)}</span>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => { void bind(track) }}>
                  {musicText('music.accompaniment.bind_action')}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}
