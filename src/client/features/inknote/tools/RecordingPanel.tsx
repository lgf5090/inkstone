/** Audio recordings attached to one ink note. */
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Captions, Mic, RotateCcw, Search, Square, Trash2, X } from 'lucide-react'
import type { InknoteRecording, InknoteRecordingEventTranscript } from '@shared/inknote/types'
import { useVoiceRecorder } from '../../../lib/use-voice-recorder'
import { t, type MessageKey } from '../../../lib/i18n'
import { Button, IconButton } from '../../../components/primitives'
import { LoadingBlock } from '../../../components/feedback'
import { confirm, Tooltip } from '../../../components/overlay'
import { useUi } from '../../../store/ui'
import { inknoteApi } from '../api'
import { useInknoteStore } from '../store'
import type { InknoteEngineApi } from '../engine/inknote-engine'
import { applyTimelineEvent, snapshotReplayPages, strokeEventsForCommit, trimTimeline, type InknoteTimelineEvent } from '../../../lib/inknote/timeline'
import { INKNOTE_LIMITS } from '@shared/inknote/constants'
import { audioPeaksFromSamples, type AudioPeakSample } from '../../../lib/inknote/audio-peaks'
import { Waveform } from './Waveform'
import { cn } from '../../../lib/cn'
import { inknoteDisplayName } from '../names'
import { Input } from '../../../components/form'
import { createInknoteSpeechRecognition, type InknoteSpeechRecognition } from '../../../lib/inknote/speech-recognition'
import { useSession } from '../../../store/session'
import { readCachedRecordings, saveCachedRecordings } from '../offline-library'
import { cacheInknoteAssetUrl, resolveInknoteAssetUrl } from '../offline-assets'

export function RecordingPanel({ open, noteId, onClose, getEngine, onPage }: { open: boolean; noteId: string | null; onClose: () => void; getEngine: () => InknoteEngineApi | null; onPage: (pageId: string) => void }) {
  const [items, setItems] = useState<InknoteRecording[]>([])
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState(false)
  const [playing, setPlaying] = useState<string | null>(null)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const audioObjectUrlRef = useRef<string | null>(null)
  const recordingRef = useRef<{ start: number; events: InknoteTimelineEvent[] } | null>(null)
  const peakSamplesRef = useRef<AudioPeakSample[]>([])
  const recognitionRef = useRef<InknoteSpeechRecognition | null>(null)
  const [transcriptId, setTranscriptId] = useState<string | null>(null)
  const [transcriptItems, setTranscriptItems] = useState<InknoteRecordingEventTranscript[]>([])
  const [transcriptQuery, setTranscriptQuery] = useState('')
  const [transcriptLoading, setTranscriptLoading] = useState(false)
  const [speechUnavailable, setSpeechUnavailable] = useState(false)
  const [replayId, setReplayId] = useState<string | null>(null)
  const [progress, setProgress] = useState(0)
  const [speed, setSpeed] = useState(1)
  const replayTimers = useRef<number[]>([])
  const replaySnapshot = useRef<Map<string, ReturnType<typeof JSON.parse>> | null>(null)
  const toast = useUi((state) => state.toast)
  const recorder = useVoiceRecorder({
    filePrefix: 'inknote-recording',
    audioBitsPerSecond: 64_000,
    onAudioPeak: (sample) => peakSamplesRef.current.push(sample),
    errorKeys: {
      unsupported: 'inknote.recording.unsupported',
      denied: 'inknote.recording.denied',
      noMic: 'inknote.recording.unsupported',
      failed: 'inknote.recording.unsupported',
    },
  })
  const load = () => {
    if (!noteId) return
    setLoading(true)
    setLoadError(false)
    void inknoteApi.recordings(noteId).then((response) => {
      setItems(response.recordings)
      setLoading(false)
    }).catch(async () => {
      try {
        const userId = useSession.getState().user?.id
        const cached = userId ? await readCachedRecordings(userId, noteId) : undefined
        if (cached) {
          setItems(cached.recordings)
          setLoadError(false)
        } else {
          setLoadError(true)
        }
      } catch {
        setLoadError(true)
      } finally {
        setLoading(false)
      }
    })
  }
  useEffect(() => {
    // The panel stays mounted while closed; only an opened panel needs the note's recording list.
    if (!open || !noteId) return
    load()
  }, [noteId, open])
  useEffect(() => {
    if (!recorder.error) return
    toast({ title: t(recorder.error as MessageKey), tone: 'danger' })
    recorder.clearError()
  }, [recorder, toast])
  useEffect(() => {
    const active = (event: Event) => {
      const timing = recordingRef.current
      if (!timing) return
      const detail = (event as CustomEvent<{ pageId: string; before: string; after: string; at: number }>).detail
      if (!detail?.pageId) return
      timing.events.push(...strokeEventsForCommit(detail.before, detail.after, detail.pageId, Math.max(0, detail.at - timing.start)))
    }
    const page = (event: Event) => {
      const timing = recordingRef.current
      if (!timing) return
      const detail = (event as CustomEvent<{ pageId: string; to: number; at: number }>).detail
      if (!detail?.pageId) return
      timing.events.push({ t: Math.max(0, detail.at - timing.start), type: 'page', pageId: detail.pageId, data: { to: detail.to } })
    }
    window.addEventListener('inknote:content', active)
    window.addEventListener('inknote:page', page)
    return () => {
      window.removeEventListener('inknote:content', active)
      window.removeEventListener('inknote:page', page)
    }
  }, [])

  const stopReplay = () => {
    for (const timer of replayTimers.current) window.clearTimeout(timer)
    replayTimers.current = []
    audioRef.current?.pause()
    audioRef.current = null
    if (audioObjectUrlRef.current) URL.revokeObjectURL(audioObjectUrlRef.current)
    audioObjectUrlRef.current = null
    getEngine()?.setPlaybackLock(false)
    const snapshot = replaySnapshot.current
    replaySnapshot.current = null
    if (snapshot) useInknoteStore.getState().endReplay(snapshot)
    setReplayId(null)
    setPlaying(null)
  }

  useEffect(() => {
    if (!open) stopReplay()
    return () => stopReplay()
  }, [open, noteId])

  const toggle = async () => {
    if (recorder.status === 'recording') {
      recognitionRef.current?.stop()
      const file = await recorder.stop()
      recognitionRef.current = null
      const timeline = recordingRef.current ? trimTimeline(recordingRef.current.events, INKNOTE_LIMITS.timelineMaxBytes) : []
      recordingRef.current = null
      if (!file || !noteId) return
      try {
        const peaks = audioPeaksFromSamples(peakSamplesRef.current)
        const asset = await inknoteApi.uploadAsset(file, 'audio', noteId)
        await inknoteApi.createRecording({ noteId, title: `${t('inknote.default_recording')} ${items.length + 1}`, durationMs: recorder.seconds * 1000, audioAssetId: asset.id, timeline, peaks })
        const userId = useSession.getState().user?.id
        if (userId) {
          try {
            await cacheInknoteAssetUrl(asset.url)
            const latest = await inknoteApi.recordings(noteId)
            await saveCachedRecordings(userId, noteId, latest.recordings)
          } catch {
            toast({ title: t('inknote.offline_cache_failed'), tone: 'danger' })
          }
        }
        load()
      } catch (error) {
        toast({ title: String(error), tone: 'danger' })
      }
      return
    }
    if (!noteId) { toast({ title: t('inknote.recording.no_note'), tone: 'danger' }); return }
    peakSamplesRef.current = []
    const failure = await recorder.start()
    if (failure) { toast({ title: t(failure as MessageKey), tone: 'danger' }); return }
    recordingRef.current = { start: Date.now(), events: [] }
    const recognition = createInknoteSpeechRecognition(document.documentElement.lang || 'zh-CN')
    if (!recognition) {
      setSpeechUnavailable(true)
    } else {
      recognition.onresult = (event) => {
        const timing = recordingRef.current
        if (!timing) return
        const pageId = useInknoteStore.getState().activePageId ?? useInknoteStore.getState().pages[0]?.id
        if (!pageId) return
        for (let index = event.resultIndex; index < event.results.length; index += 1) {
          const result = event.results[index]
          if (!result?.isFinal) continue
          const text = result[0]?.transcript.trim().slice(0, INKNOTE_LIMITS.transcriptMaxLength)
          if (text) timing.events.push({ t: Math.max(0, Date.now() - timing.start), type: 'transcript', pageId, data: { text } })
        }
      }
      recognition.onerror = () => {
        recognitionRef.current = null
        setSpeechUnavailable(true)
      }
      try {
        recognition.start()
        recognitionRef.current = recognition
      } catch {
        setSpeechUnavailable(true)
      }
    }
  }
  const replay = async (item: InknoteRecording) => {
    if (replayId) { stopReplay(); return }
    try {
      const response = await inknoteApi.timeline(item.id)
      const events = response.events.toSorted((a, b) => a.t - b.t)
      if (events.length === 0) { toast({ title: t('inknote.recording.no_timeline') }); return }
      const store = useInknoteStore.getState()
      const snapshot = snapshotReplayPages(store.pages) as Map<string, ReturnType<typeof JSON.parse>>
      replaySnapshot.current = snapshot
      store.beginReplay()
      getEngine()?.setPlaybackLock(true)
      const first = events[0]!.pageId
      onPage(first)
      const resolved = await resolveInknoteAssetUrl(item.audioUrl).catch(() => ({ url: item.audioUrl, release: () => {} }))
      if (!resolved.url.startsWith('blob:')) void cacheInknoteAssetUrl(item.audioUrl).catch(() => {})
      const audio = new Audio(resolved.url)
      audioObjectUrlRef.current = resolved.url.startsWith('blob:') ? resolved.url : null
      audioRef.current = audio
      void audio.play().catch((error) => { console.warn('[inkstone] Recording playback refused to start:', error) })
      setPlaying(item.id)
      setReplayId(item.id)
      const apply = (event: InknoteTimelineEvent) => {
        if (event.type === 'page') { onPage(event.pageId); return }
        const page = useInknoteStore.getState().pages.find((entry) => entry.id === event.pageId)
        if (!page) return
        const next = applyTimelineEvent(page.content, event)
        if (next !== page.content) useInknoteStore.getState().applyReplayContent(event.pageId, next)
      }
      for (const event of events) replayTimers.current.push(window.setTimeout(() => apply(event), Math.max(0, event.t)))
      const last = events[events.length - 1]!.t
      replayTimers.current.push(window.setTimeout(() => stopReplay(), last + 600))
    } catch (error) {
      stopReplay()
      toast({ title: String(error), tone: 'danger' })
    }
  }

  const play = async (item: InknoteRecording) => {
    if (playing === item.id) {
      audioRef.current?.pause()
      audioRef.current = null
      if (audioObjectUrlRef.current) URL.revokeObjectURL(audioObjectUrlRef.current)
      audioObjectUrlRef.current = null
      setPlaying(null)
      return
    }
    stopReplay()
    audioRef.current?.pause()
    const resolved = await resolveInknoteAssetUrl(item.audioUrl).catch(() => ({ url: item.audioUrl, release: () => {} }))
    if (!resolved.url.startsWith('blob:')) void cacheInknoteAssetUrl(item.audioUrl).catch(() => {})
    const audio = new Audio(resolved.url)
    audioObjectUrlRef.current = resolved.url.startsWith('blob:') ? resolved.url : null
    audio.playbackRate = speed
    audio.ontimeupdate = () => setProgress(audio.duration ? audio.currentTime / audio.duration : 0)
    audio.onended = () => {
      if (audioObjectUrlRef.current) URL.revokeObjectURL(audioObjectUrlRef.current)
      audioObjectUrlRef.current = null
      setPlaying(null)
      setProgress(0)
    }
    audio.onerror = () => {
      if (audioObjectUrlRef.current) URL.revokeObjectURL(audioObjectUrlRef.current)
      audioObjectUrlRef.current = null
      setPlaying(null)
      setProgress(0)
    }
    audioRef.current = audio
    setProgress(0)
    void audio.play().catch((error) => { console.warn('[inkstone] Recording playback refused to start:', error); setPlaying(null) })
    setPlaying(item.id)
  }

  const seek = (item: InknoteRecording, fraction: number) => {
    const audio = audioRef.current
    if (!audio || playing !== item.id) return
    const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : item.durationMs / 1000
    audio.currentTime = Math.max(0, Math.min(duration, fraction * duration))
    setProgress(fraction)
  }

  const showTranscript = async (item: InknoteRecording) => {
    if (transcriptId === item.id) {
      setTranscriptId(null)
      return
    }
    setTranscriptId(item.id)
    setTranscriptQuery('')
    setTranscriptLoading(true)
    try {
      const response = await inknoteApi.timeline(item.id)
      setTranscriptItems(response.events.filter((event): event is InknoteRecordingEventTranscript => event.type === 'transcript'))
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : String(error), tone: 'danger' })
      setTranscriptId(null)
    } finally {
      setTranscriptLoading(false)
    }
  }

  const jumpTranscript = async (item: InknoteRecording, event: InknoteRecordingEventTranscript) => {
    if (playing !== item.id) await play(item)
    const audio = audioRef.current
    if (audio) {
      const seekTo = () => {
        audio.currentTime = event.t / 1000
        setProgress(audio.duration ? event.t / 1000 / audio.duration : 0)
      }
      if (audio.readyState >= 1) seekTo()
      else audio.addEventListener('loadedmetadata', seekTo, { once: true })
    }
    onPage(event.pageId)
  }

  const changeSpeed = (next: number) => {
    setSpeed(next)
    if (audioRef.current) audioRef.current.playbackRate = next
  }
  const close = () => {
    recognitionRef.current?.stop()
    recognitionRef.current = null
    recorder.cancel()
    stopReplay()
    onClose()
  }
  useEffect(() => {
    if (!open) return
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      close()
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  })
  if (!open) return null
  return createPortal(
    <aside role="dialog" aria-modal="false" aria-label={t('inknote.recording.title')} className="fixed bottom-0 right-0 top-0 z-[var(--z-panel)] flex w-[min(360px,100vw)] flex-col border-l border-[var(--border-default)] bg-[var(--bg-surface)] pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] shadow-[var(--shadow-modal)]">
      <header className="flex h-11 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-3">
        <span className="text-[length:var(--text-13)] font-semibold">{t('inknote.recording.title')}</span>
        <Tooltip label={t('common.close')}><IconButton label={t('common.close')} size="sm" onClick={close}><X size={15}/></IconButton></Tooltip>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="space-y-2 p-3" data-replay={replayId ?? ''}>
        <div className="flex items-center gap-2">
          <IconButton label={recorder.status === 'recording' ? t('inknote.recording.stop') : t('inknote.recording.start')} size="lg" active={recorder.status === 'recording'} onClick={() => void toggle()}>
            {recorder.status === 'recording' ? <Square size={16}/> : <Mic size={16}/>}
          </IconButton>
          <span className="text-[length:var(--text-13)] tabular-nums">{Math.floor(recorder.seconds / 60)}:{String(recorder.seconds % 60).padStart(2, '0')}</span>
          <span className="ml-auto flex items-center gap-0.5" role="group" aria-label={t('inknote.recording.speed')}>
            {[1, 1.5, 2].map((value) => (
              <button key={value} type="button" aria-pressed={speed === value} onClick={() => changeSpeed(value)} className={cn('rounded-[var(--r-xs)] px-1 py-0.5 text-[length:var(--text-10-5)]', speed === value ? 'bg-[var(--bg-active)]' : 'text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)]')}>{`${value}x`}</button>
            ))}
          </span>
        </div>
        {speechUnavailable && <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('inknote.recording.transcript_unavailable')}</p>}
        {loading && <LoadingBlock />}
        {loadError && (
          <div role="alert" className="py-4 text-center">
            <p className="text-[length:var(--text-12)] text-[var(--danger)]">{t('inknote.load_failed')}</p>
            <Button size="sm" variant="secondary" className="mt-2" onClick={load}>{t('inknote.retry')}</Button>
          </div>
        )}
        {!loading && !loadError && items.length === 0 && <p className="py-6 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('inknote.recording.empty')}</p>}
        {!loading && !loadError && items.map((item) => (
          <div key={item.id} className="space-y-1 rounded-[var(--r-sm)] border border-[var(--border-subtle)] p-2">
            <div className="flex items-center gap-2">
              <button type="button" className="min-w-0 flex-1 truncate text-left text-[length:var(--text-12)]" onClick={() => void play(item)}>{playing === item.id ? '■ ' : '▶ '}{inknoteDisplayName(item.title)}</button>
              <span className="text-[length:var(--text-10-5)] text-[var(--text-tertiary)]">{`${Math.floor(item.durationMs / 1000)}s`}</span>
              <IconButton label={t('inknote.recording.replay')} size="xs" active={replayId === item.id} onClick={() => void replay(item)}><RotateCcw size={11}/></IconButton>
              <IconButton label={t('inknote.recording.transcript')} size="xs" active={transcriptId === item.id} onClick={() => void showTranscript(item)}><Captions size={11}/></IconButton>
              <IconButton label={t('inknote.recording.export')} size="xs" onClick={() => { const anchor = document.createElement('a'); anchor.href = item.audioUrl; anchor.download = `${inknoteDisplayName(item.title)}.webm`; anchor.click() }}>⤓</IconButton>
              <IconButton label={t('inknote.delete')} size="xs" onClick={() => void confirm({ title: t('inknote.delete'), description: t('inknote.recording.delete_confirm'), confirmLabel: t('inknote.delete'), tone: 'danger' }).then((ok) => ok ? inknoteApi.deleteRecording(item.id).then(load) : undefined).catch((error) => toast({ title: error instanceof Error ? error.message : String(error), tone: 'danger' }))}><Trash2 size={11}/></IconButton>
            </div>
            {item.peaks.length > 0 && <Waveform peaks={item.peaks} progress={playing === item.id ? progress : 0} label={t('inknote.recording.seek', { title: inknoteDisplayName(item.title) })} onSeek={(fraction) => seek(item, fraction)}/>}
            {transcriptId === item.id && (
              <div className="space-y-2 border-t border-[var(--border-subtle)] pt-2">
                <div className="relative">
                  <Search size={12} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[var(--text-tertiary)]" aria-hidden="true"/>
                  <Input value={transcriptQuery} onChange={(event) => setTranscriptQuery(event.target.value)} placeholder={t('inknote.recording.transcript_search')} aria-label={t('inknote.recording.transcript_search')} className="pl-7"/>
                </div>
                {transcriptLoading ? <LoadingBlock/> : transcriptItems.length === 0 ? (
                  <p className="py-2 text-center text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('inknote.recording.transcript_empty')}</p>
                ) : (
                  <div className="max-h-48 space-y-1 overflow-y-auto">
                    {transcriptItems.filter((event) => event.data.text.toLocaleLowerCase().includes(transcriptQuery.toLocaleLowerCase())).map((event, index) => (
                      <button key={`${event.t}-${index}`} type="button" onClick={() => void jumpTranscript(item, event)} className="block w-full rounded-[var(--r-xs)] px-2 py-1 text-left hover:bg-[var(--bg-hover)]">
                        <span className="me-2 text-[length:var(--text-10)] tabular-nums text-[var(--text-tertiary)]">{Math.floor(event.t / 60000)}:{String(Math.floor(event.t / 1000) % 60).padStart(2, '0')}</span>
                        <span className="text-[length:var(--text-12)]">{event.data.text}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        ))}
      </div>
      </div>
    </aside>,
    document.body,
  )
}
