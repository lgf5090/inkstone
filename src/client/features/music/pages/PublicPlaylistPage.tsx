/**
 * A shared playlist, read outside the account.
 *
 * The page is deliberately a still photograph: metadata and the track list, with no player. The public
 * API never returns audio addresses or provider ids, so even a copied link cannot be used to stream
 * the owner's library.
 */
import { useEffect, useRef, useState, type ReactElement } from 'react'
import { ArrowUpRight, ListMusic, Music2 } from 'lucide-react'
import { formatDuration } from '@shared/music/format'
import type { MusicPublicPlaylistPayload } from '@shared/music/api'
import { Button, Spinner } from '../../../components/primitives'
import { ApiError } from '../../../lib/api'
import { musicApi } from '../api'
import { musicText } from '../components/labels'
import { formatDateTime } from './parts/P2QueryState'

type PublicErrorKind = 'notFound' | 'rateLimited' | 'server' | 'password' | 'other'

type State =
  | { status: 'loading' }
  | { status: 'ready'; data: MusicPublicPlaylistPayload }
  | { status: 'error'; error: string; kind: PublicErrorKind }

function publicErrorKind(error: unknown): PublicErrorKind {
  if (!(error instanceof ApiError)) return 'other'
  if (error.status === 404) return 'notFound'
  if (error.status === 429) return 'rateLimited'
  if (error.status === 401) return 'password'
  if (error.status >= 500) return 'server'
  return 'other'
}

export function PublicPlaylistPage({ slug }: { slug: string }): ReactElement {
  const [state, setState] = useState<State>({ status: 'loading' })
  const [failedCoverUrl, setFailedCoverUrl] = useState<string | null>(null)
  const [password, setPassword] = useState('')
  const [passwordInput, setPasswordInput] = useState('')
  const generation = useRef(0)

  const load = (pass = password): void => {
    const current = ++generation.current
    setState({ status: 'loading' })
    musicApi.publicPlaylist(slug, pass || undefined).then(
      (data) => {
        if (generation.current === current) setState({ status: 'ready', data })
      },
      (error: unknown) => {
        if (generation.current !== current) return
        setState({
          status: 'error',
          error: error instanceof Error ? error.message : String(error),
          kind: publicErrorKind(error),
        })
      },
    )
  }

  useEffect(() => {
    setPassword('')
    setPasswordInput('')
    load('')
    return () => { generation.current += 1 }
  }, [slug])

  const coverUrl = state.status === 'ready' ? state.data.playlist.coverUrl : ''

  useEffect(() => {
    if (state.status !== 'ready') return
    const previousTitle = document.title
    document.title = `${state.data.playlist.name} · ${musicText('music.public.eyebrow')}`
    return () => { document.title = previousTitle }
  }, [state])

  return (
    <main className="h-[var(--app-viewport-height,100dvh)] overflow-y-auto overscroll-contain bg-[var(--bg-base)] px-4 py-8 md:px-8 md:py-12">
      <div className="mx-auto flex w-full max-w-[760px] flex-col gap-6">
        <header className="flex items-center justify-between gap-3">
          <span className="flex items-center gap-2 text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">
            <Music2 size={16} className="text-[var(--accent)]" aria-hidden="true" />
            {musicText('music.page.home')}
          </span>
          <a
            href="/"
            className="inline-flex items-center gap-1 rounded-[var(--r-sm)] px-2 py-1 text-[length:var(--text-12)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
          >
            {musicText('music.public.open_app')}
            <ArrowUpRight size={13} aria-hidden="true" />
          </a>
        </header>

        {state.status === 'loading' && (
          <div className="flex min-h-[320px] items-center justify-center" role="status" aria-label={musicText('music.public.loading')}>
            <Spinner />
          </div>
        )}

        {state.status === 'error' && (
          <section className="flex min-h-[320px] flex-col items-center justify-center gap-3 rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-6 py-10 text-center">
            <ListMusic size={26} className="text-[var(--text-quaternary)]" aria-hidden="true" />
            <h1 className="text-[length:var(--text-17)] font-semibold text-[var(--text-primary)]">
              {state.kind === 'notFound' && musicText('music.public.not_found')}
              {state.kind === 'rateLimited' && musicText('api.error.too_many_attempts')}
              {state.kind === 'server' && musicText('api.error.storage_unavailable')}
              {state.kind === 'password' && musicText('music.public.password_title')}
              {state.kind === 'other' && musicText('music.playlist.load_failed')}
            </h1>
            {state.kind === 'password' ? (
              <form
                className="flex w-full max-w-[320px] flex-col gap-2"
                onSubmit={(event) => {
                  event.preventDefault()
                  const next = passwordInput.trim()
                  if (!next) return
                  setPassword(next)
                  load(next)
                }}
              >
                <label className="flex flex-col gap-1 text-left text-[length:var(--text-12)] text-[var(--text-secondary)]">
                  {musicText('music.public.password_label')}
                  <input
                    type="password"
                    value={passwordInput}
                    autoComplete="off"
                    onChange={(event) => setPasswordInput(event.target.value)}
                    className="h-9 rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-2 text-[length:var(--text-13)] text-[var(--text-primary)]"
                  />
                </label>
                <Button type="submit" variant="primary" disabled={!passwordInput.trim()}>
                  {musicText('music.public.password_unlock')}
                </Button>
              </form>
            ) : state.kind === 'notFound' ? (
              <p className="max-w-[420px] text-[length:var(--text-12)] leading-relaxed text-[var(--text-tertiary)]">
                {musicText('music.public.not_found_hint')}
              </p>
            ) : (
              <details className="w-full max-w-[420px] text-left text-[length:var(--text-12)] text-[var(--text-tertiary)]">
                <summary className="cursor-pointer text-center focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]">
                  {musicText('music.public.error_details')}
                </summary>
                <p className="mt-2 break-all rounded-[var(--r-sm)] bg-[var(--bg-inset)] px-3 py-2">
                  {state.error}
                </p>
              </details>
            )}
            {state.kind !== 'password' && (
              <Button variant="secondary" onClick={() => load()}>{musicText('common.retry')}</Button>
            )}
          </section>
        )}

        {state.status === 'ready' && (
          <>
            <section className="flex flex-col gap-4 rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-[var(--sp-5)] sm:flex-row sm:items-end">
              <span className="flex size-[132px] shrink-0 items-center justify-center overflow-hidden rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)]">
                {coverUrl && failedCoverUrl !== coverUrl
                  ? <img
                    src={coverUrl}
                    alt=""
                    referrerPolicy="no-referrer"
                    onError={() => setFailedCoverUrl(coverUrl)}
                    className="size-full object-cover"
                  />
                  : <ListMusic size={30} className="text-[var(--text-quaternary)]" aria-hidden="true" />}
              </span>
              <div className="flex min-w-0 flex-col gap-1.5">
                <span className="text-[length:var(--text-11)] font-medium uppercase tracking-[var(--tracking-section)] text-[var(--accent)]">
                  {musicText('music.public.eyebrow')}
                </span>
                <h1 className="break-words font-[family-name:var(--font-display)] text-[length:var(--text-26)] font-semibold leading-tight text-[var(--text-primary)]">
                  {state.data.playlist.name}
                </h1>
                {state.data.playlist.description && (
                  <p className="max-w-[560px] whitespace-pre-line text-[length:var(--text-12-5)] leading-relaxed text-[var(--text-secondary)]">
                    {state.data.playlist.description}
                  </p>
                )}
                <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
                  {musicText('music.common.track_count', { count: state.data.playlist.trackCount })}
                  {' · '}
                  {musicText('music.public.updated', { date: formatDateTime(state.data.playlist.updatedAt) })}
                </p>
              </div>
            </section>

            <p role="note" className="rounded-[var(--r-md)] bg-[var(--bg-inset)] px-3 py-2 text-[length:var(--text-11-5)] leading-relaxed text-[var(--text-tertiary)]">
              {musicText(state.data.playlist.shareMode === 'stream' ? 'music.public.stream_note' : 'music.public.audio_note')}
            </p>

            <section aria-label={musicText('music.public.tracks')} className="overflow-hidden rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
              <ol className="divide-y divide-[var(--border-subtle)]">
                {state.data.tracks.map((track) => (
                  <li key={track.position} className="flex min-w-0 items-center gap-3 px-3 py-2.5">
                    <span className="w-6 shrink-0 text-right text-[length:var(--text-11)] tabular text-[var(--text-quaternary)]">
                      {track.position}
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col gap-px">
                      <span className="truncate text-[length:var(--text-13)] font-medium text-[var(--text-primary)]">{track.title}</span>
                      <span className="truncate text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                        {[track.artists, track.album].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                    {track.streamUrl && (
                      <audio
                        controls
                        preload="none"
                        src={track.streamUrl}
                        aria-label={track.title}
                        className="h-8 w-[220px] max-w-[45vw]"
                      />
                    )}
                    <span className="shrink-0 text-[length:var(--text-11)] tabular text-[var(--text-quaternary)]">
                      {formatDuration(track.durationMs)}
                    </span>
                  </li>
                ))}
              </ol>
              {state.data.tracks.length === 0 && (
                <p className="px-4 py-8 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">
                  {musicText('music.public.empty')}
                </p>
              )}
            </section>
            {state.data.truncated && (
              <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                {musicText('music.public.truncated', { count: state.data.tracks.length })}
              </p>
            )}
          </>
        )}
      </div>
    </main>
  )
}
