import { useCallback, useEffect, useRef, useState, type ChangeEvent, type ReactElement } from 'react'
import type { MusicLyricCandidate } from '@shared/music/api'
import type { MusicTrack } from '@shared/music/model'
import { Button } from '../../../components/primitives'
import { isImeComposing } from '../../../lib/ime'
import { Input } from '../../../components/form'
import { Modal } from '../../../components/overlay'
import { musicText } from './labels'
import { musicApi } from '../api'
import { decodeLyricBytes } from '../lyrics/lyric-import'

function durationLabel(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '--:--'
  const seconds = Math.round(ms / 1000)
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const IMPORT_ERROR_KEYS: Record<string, 'music.lyrics.match.empty_file' | 'music.lyrics.match.file_too_large' | 'music.lyrics.match.file_encoding'> = {
  music_lyric_empty: 'music.lyrics.match.empty_file',
  music_lyric_too_large: 'music.lyrics.match.file_too_large',
  music_lyric_encoding: 'music.lyrics.match.file_encoding',
}

export function LyricMatchDialog({
  trackId,
  kind,
  provider,
  open,
  onClose,
  onChanged,
}: {
  trackId: string
  kind?: MusicTrack['kind']
  provider?: MusicTrack['provider']
  open: boolean
  onClose: () => void
  onChanged: () => void
}): ReactElement {
  const [query, setQuery] = useState('')
  const [candidates, setCandidates] = useState<MusicLyricCandidate[]>([])
  const [status, setStatus] = useState<'idle' | 'loading' | 'error'>('idle')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [paste, setPaste] = useState('')
  const [confirmClear, setConfirmClear] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const canSearchOnline = (kind ?? 'song') === 'song' && (provider ?? '') !== 'netease'

  const loadCandidates = useCallback(async (search: string): Promise<void> => {
    if (!canSearchOnline) return
    setStatus('loading')
    setError(null)
    try {
      const answer = await musicApi.lyricCandidates(trackId, { q: search.trim() || undefined, limit: 12 })
      setCandidates(answer.items)
      setStatus('idle')
    } catch (reason) {
      setStatus('error')
      setError(messageOf(reason))
      setCandidates([])
    }
  }, [trackId, canSearchOnline])

  useEffect(() => {
    if (!open) return
    setQuery('')
    setPaste('')
    setConfirmClear(false)
    setBusy(null)
    setError(null)
    if (canSearchOnline) {
      void loadCandidates('')
    } else {
      setCandidates([])
      setStatus('idle')
    }
  }, [open, loadCandidates, canSearchOnline])

  const applyCandidate = async (candidate: MusicLyricCandidate): Promise<void> => {
    const key = `${candidate.provider}:${candidate.providerId}`
    setBusy(key)
    setError(null)
    try {
      await musicApi.applyLyric(trackId, { provider: candidate.provider, providerId: candidate.providerId })
      onChanged()
      onClose()
    } catch (reason) {
      setError(messageOf(reason))
    } finally {
      setBusy(null)
    }
  }

  const saveManual = async (content: string): Promise<void> => {
    if (!content.trim()) {
      setError(musicText('music.lyrics.match.empty_manual'))
      return
    }
    setBusy('manual')
    setError(null)
    try {
      await musicApi.saveManualLyric(trackId, content)
      onChanged()
      onClose()
    } catch (reason) {
      setError(messageOf(reason))
    } finally {
      setBusy(null)
    }
  }

  const pickFile = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    try {
      const bytes = new Uint8Array(await file.arrayBuffer())
      setQuery('')
      await saveManual(decodeLyricBytes(bytes))
    } catch (reason) {
      const code = reason instanceof Error ? reason.message : ''
      const key = IMPORT_ERROR_KEYS[code]
      setError(key ? musicText(key) : messageOf(reason))
    }
  }

  const restoreEmbedded = async (): Promise<void> => {
    setBusy('restore')
    setError(null)
    try {
      await musicApi.restoreEmbeddedLyric(trackId)
      onChanged()
      onClose()
    } catch (reason) {
      setError(messageOf(reason))
    } finally {
      setBusy(null)
    }
  }

  const clearLyric = async (): Promise<void> => {
    setBusy('clear')
    setError(null)
    try {
      await musicApi.clearLyric(trackId)
      onChanged()
      onClose()
    } catch (reason) {
      setError(messageOf(reason))
    } finally {
      setBusy(null)
    }
  }

  return (
    <Modal open={open} onClose={onClose} title={musicText('music.lyrics.match.title')} width={560}>
      <div className="flex flex-col gap-4">
        {error && (
          <div role="alert" className="rounded-[var(--r-md)] border border-[var(--danger)]/30 bg-[var(--danger)]/8 px-3 py-2 text-[length:var(--text-12)] text-[var(--danger)]">
            {error}
          </div>
        )}

        {!canSearchOnline && (
          <p className="text-[length:var(--text-12)] text-[var(--text-secondary)]">
            {musicText('music.lyrics.match.online_unsupported')}
          </p>
        )}

        {canSearchOnline && (
        <section>
          <div className="mb-2 flex items-center gap-2">
            <Input
              value={query}
              aria-label={musicText('music.lyrics.match.search_label')}
              placeholder={musicText('music.lyrics.match.search_placeholder')}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (isImeComposing(event)) return
                if (event.key === 'Enter') void loadCandidates(query)
              }}
            />
            <Button size="sm" variant="secondary" disabled={status === 'loading'} onClick={() => { void loadCandidates(query) }}>
              {musicText('music.lyrics.match.search')}
            </Button>
          </div>
          {status === 'loading' ? (
            <p className="py-4 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">
              {musicText('music.lyrics.match.loading')}
            </p>
          ) : candidates.length === 0 ? (
            <p className="py-4 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">
              {musicText('music.lyrics.match.no_candidates')}
            </p>
          ) : (
            <ul className="flex max-h-64 flex-col gap-1 overflow-y-auto">
              {candidates.map((candidate) => {
                const key = `${candidate.provider}:${candidate.providerId}`
                return (
                  <li key={key} className="flex items-center gap-3 rounded-[var(--r-md)] border border-[var(--border-subtle)] px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[length:var(--text-13)] text-[var(--text-primary)]">{candidate.title}</div>
                      <div className="truncate text-[length:var(--text-12)] text-[var(--text-tertiary)]">
                        {candidate.artists.join(' / ')}{candidate.album ? ` · ${candidate.album}` : ''} · {durationLabel(candidate.durationMs)} · {candidate.provider}
                      </div>
                    </div>
                    <span className="shrink-0 text-[length:var(--text-12)] tabular-nums text-[var(--text-tertiary)]">{Math.round(candidate.score)}</span>
                    <Button size="sm" variant="secondary" loading={busy === key} disabled={busy !== null} onClick={() => { void applyCandidate(candidate) }}>
                      {musicText('music.lyrics.match.apply')}
                    </Button>
                  </li>
                )
              })}
            </ul>
          )}
        </section>
        )}

        <section className="border-t border-[var(--border-subtle)] pt-4">
          <h3 className="mb-2 text-[length:var(--text-13)] font-medium text-[var(--text-primary)]">
            {musicText('music.lyrics.match.manual_title')}
          </h3>
          <textarea
            value={paste}
            aria-label={musicText('music.lyrics.match.manual_label')}
            placeholder={musicText('music.lyrics.match.manual_placeholder')}
            rows={4}
            className="w-full resize-y rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-3 py-2 text-[length:var(--text-13)] text-[var(--text-primary)]"
            onChange={(event) => setPaste(event.target.value)}
          />
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <input ref={fileRef} type="file" accept=".lrc,.txt,text/plain" hidden onChange={(event) => { void pickFile(event) }} />
            <Button size="sm" variant="secondary" disabled={busy !== null} onClick={() => fileRef.current?.click()}>
              {musicText('music.lyrics.match.import_file')}
            </Button>
            <Button size="sm" variant="primary" loading={busy === 'manual'} disabled={busy !== null} onClick={() => { void saveManual(paste) }}>
              {musicText('music.lyrics.match.save_manual')}
            </Button>
            <Button size="sm" variant="ghost" loading={busy === 'restore'} disabled={busy !== null} onClick={() => { void restoreEmbedded() }}>
              {musicText('music.lyrics.match.restore_embedded')}
            </Button>
            {!confirmClear ? (
              <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => setConfirmClear(true)}>
                {musicText('music.lyrics.match.clear')}
              </Button>
            ) : (
              <div className="flex items-center gap-1">
                <Button size="sm" variant="danger" loading={busy === 'clear'} disabled={busy !== null} onClick={() => { void clearLyric() }}>
                  {musicText('music.lyrics.match.clear_confirm')}
                </Button>
                <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => setConfirmClear(false)}>
                  {musicText('music.lyrics.match.cancel')}
                </Button>
              </div>
            )}
          </div>
        </section>
      </div>
    </Modal>
  )
}