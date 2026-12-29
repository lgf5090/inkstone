/**
 * Song recognition dialog: ambient microphone, current playing track, or a local audio file clip.
 *
 * Only the user's click on the microphone button ever calls `getUserMedia`. Audio release is owned
 * by `startMicrophoneCapture` plus an unmount/close guard here, so closing or cancelling never leaves
 * the microphone indicator on. Copy intentionally says ambient audio / recording clips only — humming
 * recognition is not claimed.
 */
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import type { MusicTrack } from '@shared/music/model'
import type { MusicRecognizeResponse } from '@shared/music/recognize'
import { Modal } from '../../../components/overlay'
import { Button } from '../../../components/primitives'
import { musicApi } from '../api'
import {
  RECOGNIZE_CLIP_SECONDS,
  RecognizePipelineError,
  fingerprintFromAudioBytes,
  fingerprintFromMonoSamples,
  fingerprintFromStreamUrl,
  microphoneSupported,
  startMicrophoneCapture,
  type MicrophoneCaptureHandle,
  type RecognizePipelineErrorCode,
} from '../player/recognize'
import { streamUrlFor } from '../player/runtime'
import { useMusicLibrary } from '../store/library'
import { selectCurrentTrack, useMusicPlayer } from '../store/player'
import { logger } from '../logger'
import {
  RECOGNIZE_HISTORY_LIMIT,
  clearRecognizeHistory,
  listRecognizeHistory,
  saveRecognizeHistory,
  type RecognizeHistoryEntry,
  type RecognizeHistorySource,
} from '../recognize-history'
import { formatDateTime } from '../pages/parts/P2QueryState'
import { musicText, type MusicMessageKey } from './labels'

type Status = 'idle' | 'capturing' | 'processing' | 'ready' | 'error'
type ErrorKey = RecognizePipelineErrorCode | 'request_failed'

const ERROR_MESSAGE_KEYS: Record<ErrorKey, MusicMessageKey> = {
  unsupported_mic: 'music.recognize.error.unsupported_mic',
  mic_denied: 'music.recognize.error.mic_denied',
  mic_failed: 'music.recognize.error.mic_failed',
  stream_failed: 'music.recognize.error.stream_failed',
  decode_failed: 'music.recognize.error.stream_failed',
  clip_too_short: 'music.recognize.error.no_features',
  no_features: 'music.recognize.error.no_features',
  invalid_fingerprint: 'music.recognize.error.invalid_fingerprint',
  request_failed: 'music.recognize.error.request_failed',
}

function errorNameOf(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'name' in error) {
    const value = (error as { name: unknown }).name
    return typeof value === 'string' ? value : ''
  }
  return ''
}

export interface RecognizeMusicDialogProps {
  open: boolean
  onClose: () => void
}

export function RecognizeMusicDialog({ open, onClose }: RecognizeMusicDialogProps): ReactElement {
  const currentTrack = useMusicPlayer(selectCurrentTrack)
  const [status, setStatus] = useState<Status>('idle')
  const [progress, setProgress] = useState(0)
  const [errorKey, setErrorKey] = useState<ErrorKey | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [result, setResult] = useState<MusicRecognizeResponse | null>(null)
  const [favoritedIds, setFavoritedIds] = useState<ReadonlySet<string>>(() => new Set())
  const [history, setHistory] = useState<RecognizeHistoryEntry[]>([])

  const runRef = useRef(0)
  const captureRef = useRef<MicrophoneCaptureHandle | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const fileRef = useRef<HTMLInputElement | null>(null)

  const releaseCapture = useCallback(async (): Promise<void> => {
    const session = captureRef.current
    captureRef.current = null
    if (session) await session.cancel()
    const stream = streamRef.current
    streamRef.current = null
    if (stream) {
      for (const track of stream.getTracks()) track.stop()
    }
  }, [])

  useEffect(() => {
    return () => {
      runRef.current += 1
      void releaseCapture()
    }
  }, [releaseCapture])

  useEffect(() => {
    if (!open) {
      runRef.current += 1
      void releaseCapture()
      setStatus('idle')
      setProgress(0)
      setErrorKey(null)
      setResult(null)
    }
  }, [open, releaseCapture])

  useEffect(() => {
    if (!open) return
    let cancelled = false
    listRecognizeHistory()
      .then((entries) => {
        if (!cancelled) setHistory(entries)
      })
      .catch((error: unknown) => {
        // Local history is a convenience cache; without IndexedDB recognition itself still works.
        logger.debug('music/recognize', '[inkstone] Recognition history unavailable:', error)
      })
    return () => { cancelled = true }
  }, [open])

  const busy = status === 'capturing' || status === 'processing'

  const handleClose = (): void => {
    runRef.current += 1
    void releaseCapture()
    onClose()
  }

  const handleCancel = async (): Promise<void> => {
    runRef.current += 1
    await releaseCapture()
    setProgress(0)
    setErrorKey(null)
    setStatus('idle')
  }

  const finishRequest = async (
    token: number,
    source: RecognizeHistorySource,
    compute: () => Promise<{ fingerprint: string; durationMs: number }>,
  ): Promise<void> => {
    setStatus('processing')
    setErrorKey(null)
    try {
      const input = await compute()
      if (token !== runRef.current) return
      const response = await musicApi.recognizeAudio({
        fingerprint: input.fingerprint,
        durationMs: input.durationMs,
      })
      if (token !== runRef.current) return
      setResult(response)
      setStatus('ready')
      setProgress(1)
      void saveRecognizeHistory(response, source)
        .then((entry) => {
          setHistory((previous) => [entry, ...previous].slice(0, RECOGNIZE_HISTORY_LIMIT))
        })
        .catch((error: unknown) => {
          // Failing to cache the local history entry must not hide a completed recognition result.
          logger.debug('music/recognize', '[inkstone] Recognition history save failed:', error)
        })
    } catch (error) {
      if (token !== runRef.current) return
      setErrorKey(error instanceof RecognizePipelineError ? error.code : 'request_failed')
      setStatus('error')
    }
  }

  const startMicrophone = async (): Promise<void> => {
    const token = ++runRef.current
    await releaseCapture()
    setResult(null)
    setActionError(null)
    setErrorKey(null)
    setProgress(0)

    if (!microphoneSupported()) {
      setErrorKey('unsupported_mic')
      setStatus('error')
      return
    }

    setStatus('capturing')
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch (error) {
      if (token !== runRef.current) return
      const name = errorNameOf(error)
      setErrorKey(name === 'NotAllowedError' || name === 'PermissionDeniedError' ? 'mic_denied' : 'mic_failed')
      setStatus('error')
      return
    }

    if (token !== runRef.current) {
      for (const track of stream.getTracks()) track.stop()
      return
    }

    let session: MicrophoneCaptureHandle
    try {
      streamRef.current = stream
      session = startMicrophoneCapture(stream, RECOGNIZE_CLIP_SECONDS, (_ratio, seconds) => {
        if (token === runRef.current) setProgress(Math.min(0.98, seconds / RECOGNIZE_CLIP_SECONDS))
      })
      captureRef.current = session
    } catch (error) {
      streamRef.current = null
      for (const track of stream.getTracks()) track.stop()
      if (token !== runRef.current) return
      setErrorKey('mic_failed')
      setStatus('error')
      return
    }

    const samples = await session.done
    if (captureRef.current === session) captureRef.current = null
    streamRef.current = null
    if (token !== runRef.current || !samples) return

    await finishRequest(token, 'microphone', () => Promise.resolve(fingerprintFromMonoSamples(samples)))
  }

  const startCurrentTrack = async (): Promise<void> => {
    const track = currentTrack
    if (!track) return
    const token = ++runRef.current
    await releaseCapture()
    setResult(null)
    setActionError(null)
    setProgress(1)
    await finishRequest(token, 'current', () => fingerprintFromStreamUrl(streamUrlFor(track)))
  }

  const pickFile = async (file: File | undefined): Promise<void> => {
    if (fileRef.current) fileRef.current.value = ''
    if (!file) return
    const token = ++runRef.current
    await releaseCapture()
    setResult(null)
    setActionError(null)
    setProgress(1)
    await finishRequest(token, 'file', async () => {
      const bytes = await file.arrayBuffer()
      return fingerprintFromAudioBytes(bytes)
    })
  }

  const restoreHistory = (entry: RecognizeHistoryEntry): void => {
    setErrorKey(null)
    setActionError(null)
    setResult(entry.result)
    setStatus('ready')
    setProgress(1)
  }

  const handleClearHistory = async (): Promise<void> => {
    setActionError(null)
    try {
      await clearRecognizeHistory()
      setHistory([])
    } catch (error) {
      logger.debug('music/recognize', '[inkstone] Recognition history clear failed:', error)
      setActionError(musicText('music.recognize.history_clear_failed'))
    }
  }

  const handleFavorite = async (track: MusicTrack): Promise<void> => {
    setActionError(null)
    try {
      const added = await useMusicLibrary.getState().toggleFavorite(track)
      setFavoritedIds((prev) => {
        const next = new Set(prev)
        if (added) next.add(track.id)
        else next.delete(track.id)
        return next
      })
    } catch {
      // The favorite store action reports network errors by throwing; surface it on this dialog.
      setActionError(musicText('music.recognize.error.request_failed'))
    }
  }

  const percent = Math.round(progress * 100)
  const capturedSeconds = Math.round(progress * RECOGNIZE_CLIP_SECONDS)
  const showResults = status === 'ready' && result !== null && !busy
  const hasCandidates = showResults && result.matched && result.candidates.length > 0

  return (
    <Modal
      open={open}
      onClose={handleClose}
      title={musicText('music.recognize.title')}
      width={560}
      footer={(
        <div className="flex justify-end">
          {busy ? (
            <Button variant="secondary" onClick={() => { void handleCancel() }}>
              {musicText('music.recognize.cancel')}
            </Button>
          ) : (
            <Button variant="ghost" onClick={handleClose}>
              {musicText('music.recognize.close')}
            </Button>
          )}
        </div>
      )}
    >
      <div className="flex flex-col gap-[var(--sp-3)]">
        <div className="flex flex-col gap-[var(--sp-1)]">
          <p className="text-[length:var(--text-12)] text-[var(--text-secondary)]">
            {musicText('music.recognize.hint')}
          </p>
          <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            <span className="me-[var(--sp-1)] rounded-[var(--r-sm)] border border-[var(--border-subtle)] px-1.5 py-0.5 text-[var(--text-secondary)]">
              {musicText('music.recognize.ambient_only')}
            </span>
            {musicText('music.recognize.humming_unavailable')}
          </p>
        </div>

        <div className="flex flex-wrap gap-[var(--sp-2)]" role="group" aria-label={musicText('music.recognize.title')}>
          <Button
            size="sm"
            variant="primary"
            disabled={busy}
            onClick={() => { void startMicrophone() }}
          >
            {musicText('music.recognize.mic')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={busy || !currentTrack}
            onClick={() => { void startCurrentTrack() }}
          >
            {musicText('music.recognize.current')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={() => fileRef.current?.click()}
          >
            {musicText('music.recognize.file')}
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept="audio/*"
            aria-label={musicText('music.recognize.file_label')}
            hidden
            onChange={(event) => { void pickFile(event.target.files?.[0]) }}
          />
        </div>

        {!currentTrack && (
          <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
            {musicText('music.recognize.no_current')}
          </p>
        )}

        {busy && (
          <div role="status" aria-live="polite" className="flex flex-col gap-[var(--sp-2)]">
            <span className="text-[length:var(--text-13)] text-[var(--text-primary)]">
              {status === 'capturing'
                ? musicText('music.recognize.capturing', { seconds: capturedSeconds, total: RECOGNIZE_CLIP_SECONDS })
                : musicText('music.recognize.processing')}
            </span>
            <progress
              max={100}
              value={percent}
              aria-label={musicText('music.recognize.progress_label')}
              className="h-2 w-full"
            />
          </div>
        )}

        {status === 'error' && errorKey && (
          <div
            className="flex flex-wrap items-center justify-between gap-[var(--sp-2)] rounded-[var(--r-md)] border border-[var(--danger)]/30 bg-[var(--danger)]/8 px-3 py-2"
            role="alert"
          >
            <span className="text-[length:var(--text-12)] text-[var(--danger)]">
              {musicText(ERROR_MESSAGE_KEYS[errorKey])}
            </span>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setErrorKey(null)
                setStatus('idle')
              }}
            >
              {musicText('music.recognize.retry')}
            </Button>
          </div>
        )}

        {actionError && (
          <div role="alert" className="rounded-[var(--r-md)] border border-[var(--danger)]/30 bg-[var(--danger)]/8 px-3 py-2 text-[length:var(--text-12)] text-[var(--danger)]">
            {actionError}
          </div>
        )}

        {showResults && !hasCandidates && (
          <div role="status" aria-live="polite" className="text-[length:var(--text-13)] text-[var(--text-secondary)]">
            {musicText('music.recognize.no_match')}
          </div>
        )}

        {hasCandidates && result && (
          <div className="flex flex-col gap-[var(--sp-2)]">
            {result.best && (
              <p className="text-[length:var(--text-12)] text-[var(--text-secondary)]">
                {musicText('music.recognize.best_match', {
                  title: result.best.title,
                  artist: result.best.artist,
                })}
              </p>
            )}
            <h3 className="text-[length:var(--text-13)] font-medium text-[var(--text-primary)]">
              {musicText('music.recognize.candidates')}
            </h3>
            <ul className="flex flex-col gap-[var(--sp-2)]">
              {result.candidates.map((candidate) => {
                const saved = favoritedIds.has(candidate.track.id)
                return (
                  <li
                    key={`${candidate.source}:${candidate.track.id}`}
                    className="flex flex-wrap items-center justify-between gap-[var(--sp-2)] rounded-[var(--r-md)] border border-[var(--border-subtle)] p-[var(--sp-2)]"
                  >
                    <div className="flex min-w-0 flex-col">
                      <span className="truncate text-[length:var(--text-13)] text-[var(--text-primary)]">
                        {candidate.track.title}
                      </span>
                      <span className="truncate text-[length:var(--text-12)] text-[var(--text-secondary)]">
                        {candidate.track.artists.map((artist) => artist.name).join(' / ')}
                        {' · '}
                        {musicText('music.recognize.match_score', { score: candidate.score })}
                        {' · '}
                        {candidate.source}
                      </span>
                    </div>
                    <div className="flex items-center gap-[var(--sp-2)]">
                      <Button
                        size="sm"
                        variant="primary"
                        onClick={() => { void useMusicPlayer.getState().playTrack(candidate.track) }}
                      >
                        {musicText('music.recognize.play')}
                      </Button>
                      <Button
                        size="sm"
                        variant={saved ? 'secondary' : 'ghost'}
                        aria-pressed={saved}
                        onClick={() => { void handleFavorite(candidate.track) }}
                      >
                        {musicText(saved ? 'music.recognize.favorited' : 'music.recognize.favorite')}
                      </Button>
                    </div>
                  </li>
                )
              })}
            </ul>
          </div>
        )}

        {history.length > 0 && (
          <section
            aria-label={musicText('music.recognize.history')}
            className="flex flex-col gap-[var(--sp-2)] border-t border-[var(--border-subtle)] pt-[var(--sp-3)]"
          >
            <div className="flex items-center justify-between gap-[var(--sp-2)]">
              <h3 className="text-[length:var(--text-13)] font-medium text-[var(--text-primary)]">
                {musicText('music.recognize.history')}
              </h3>
              <Button size="sm" variant="ghost" onClick={() => { void handleClearHistory() }}>
                {musicText('music.recognize.history_clear')}
              </Button>
            </div>
            <ul className="flex max-h-[240px] flex-col gap-[var(--sp-1)] overflow-y-auto overscroll-contain">
              {history.map((entry) => {
                const best = entry.result.best
                const firstCandidate = entry.result.candidates[0]
                return (
                  <li
                    key={entry.id}
                    className="flex flex-wrap items-center justify-between gap-[var(--sp-2)] rounded-[var(--r-sm)] px-[var(--sp-1)] py-[var(--sp-1)] hover:bg-[var(--bg-hover)]"
                  >
                    <div className="flex min-w-0 flex-col">
                      <span className="truncate text-[length:var(--text-12)] text-[var(--text-primary)]">
                        {entry.result.matched && best
                          ? musicText('music.recognize.history_match', { title: best.title, artist: best.artist })
                          : musicText('music.recognize.history_no_match')}
                      </span>
                      <span className="text-[length:var(--text-11)] tabular text-[var(--text-tertiary)]">
                        {formatDateTime(entry.recognizedAt)}
                      </span>
                    </div>
                    <div className="flex items-center gap-[var(--sp-1)]">
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`${musicText('music.recognize.history_view')} ${best?.title ?? ''}`.trim()}
                        onClick={() => restoreHistory(entry)}
                      >
                        {musicText('music.recognize.history_view')}
                      </Button>
                      {firstCandidate && (
                        <Button
                          size="sm"
                          variant="secondary"
                          aria-label={`${musicText('music.recognize.play')} ${firstCandidate.track.title}`}
                          onClick={() => { void useMusicPlayer.getState().playTrack(firstCandidate.track) }}
                        >
                          {musicText('music.recognize.play')}
                        </Button>
                      )}
                    </div>
                  </li>
                )
              })}
            </ul>
          </section>
        )}
      </div>
    </Modal>
  )
}
