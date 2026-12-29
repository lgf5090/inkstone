/**
 * The sleep timer: a deadline or the end of the queue, then a short fade and a pause.
 *
 * The timer lives outside React so closing the panel does not cancel it. It persists for the session
 * only; a deadline surviving a reload would be a surprise the reader cannot see, and the panel is the
 * only place that explains one.
 *
 * The fade runs inside the audio engine so it never rewrites the user's saved volume. Once the
 * element is paused, the engine restores the baseline volume and the store moves to `paused`.
 */
import { useEffect, useId, useState, useSyncExternalStore, type FormEvent, type ReactElement } from 'react'
import { ListEnd, Timer } from 'lucide-react'
import { formatDuration } from '@shared/music/format'
import { Button } from '../../../components/primitives'
import { Input, Select, SettingRow, Slider, Switch } from '../../../components/form'
import { cn } from '../../../lib/cn'
import { musicAudioEngine } from '../player/engine'
import {
  MUSIC_NOISE_CONTINUE_MAX_MINUTES,
  MUSIC_NOISE_CONTINUE_MIN_MINUTES,
  MUSIC_NOISE_TYPES,
  musicAmbientNoise,
  type MusicNoiseType,
} from '../player/ambient-noise'
import { selectCurrentTrack, useMusicPlayer } from '../store/player'
import { useMusicSettings } from '../store/settings'
import { musicText, type MusicMessageKey } from './labels'

export const MUSIC_SLEEP_PRESETS_MINUTES = [15, 30, 60, 90] as const
export const MUSIC_SLEEP_MIN_MINUTES = 1
export const MUSIC_SLEEP_MAX_MINUTES = 720

const SLEEP_FADE_MS = 1_200
const END_OF_QUEUE_POLL_MS = 1_000

const NOISE_TYPE_KEYS: Record<MusicNoiseType, MusicMessageKey> = {
  pink: 'music.noise.type.pink',
  brown: 'music.noise.type.brown',
  white: 'music.noise.type.white',
}

export interface MusicSleepTimerState {
  /** Epoch milliseconds, or null when no deadline is set. */
  endsAt: number | null
  untilQueueEnd: boolean
  untilCurrentTrack: boolean
}

export function sleepTimerRemainingMs(state: MusicSleepTimerState, now: number): number | null {
  if (state.endsAt === null) return null
  return Math.max(0, state.endsAt - now)
}

class MusicSleepTimer {
  private state: MusicSleepTimerState = { endsAt: null, untilQueueEnd: false, untilCurrentTrack: false }
  private listeners = new Set<() => void>()
  private deadlineTimer: number | null = null
  private queuePoll: number | null = null
  private fadeGeneration = 0

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getSnapshot = (): MusicSleepTimerState => this.state

  /** Start a countdown of `minutes`. Values outside the offered range are ignored. */
  start(minutes: number): void {
    if (typeof window === 'undefined') return
    if (!Number.isFinite(minutes) || minutes < MUSIC_SLEEP_MIN_MINUTES || minutes > MUSIC_SLEEP_MAX_MINUTES) return
    this.clearTimers()
    const endsAt = Date.now() + Math.round(minutes * 60_000)
    this.publish({ endsAt, untilQueueEnd: false, untilCurrentTrack: false })
    this.deadlineTimer = window.setTimeout(() => this.finish(), Math.max(0, endsAt - Date.now()))
  }

  /** Pause when the current queue reaches its natural end. */
  startUntilQueueEnd(): void {
    if (typeof window === 'undefined') return
    if (!selectCurrentTrack(useMusicPlayer.getState())) return
    this.clearTimers()
    this.publish({ endsAt: null, untilQueueEnd: true, untilCurrentTrack: false })
    this.queuePoll = window.setInterval(() => {
      const player = useMusicPlayer.getState()
      if (!selectCurrentTrack(player) || player.status === 'ended' || player.status === 'idle') this.finish()
    }, END_OF_QUEUE_POLL_MS)
  }

  /** Pause when the current track ends or another track takes its place. */
  startUntilCurrentTrack(): void {
    if (typeof window === 'undefined') return
    const current = selectCurrentTrack(useMusicPlayer.getState())
    if (!current) return
    const trackId = current.id
    this.clearTimers()
    this.publish({ endsAt: null, untilQueueEnd: false, untilCurrentTrack: true })
    this.queuePoll = window.setInterval(() => {
      const player = useMusicPlayer.getState()
      const playing = selectCurrentTrack(player)
      if (!playing || playing.id !== trackId || player.status === 'ended' || player.status === 'idle') this.finish()
    }, END_OF_QUEUE_POLL_MS)
  }

  cancel(): void {
    this.clearTimers()
    this.publish({ endsAt: null, untilQueueEnd: false, untilCurrentTrack: false })
  }

  private publish(next: MusicSleepTimerState): void {
    this.state = next
    for (const listener of this.listeners) listener()
  }

  private clearTimers(): void {
    if (typeof window !== 'undefined') {
      if (this.deadlineTimer !== null) window.clearTimeout(this.deadlineTimer)
      if (this.queuePoll !== null) window.clearInterval(this.queuePoll)
    }
    this.deadlineTimer = null
    this.queuePoll = null
    this.fadeGeneration += 1
    musicAudioEngine.cancelFadeOutAndPause()
  }

  private finish(): void {
    if (typeof window === 'undefined') return
    const status = useMusicPlayer.getState().status
    this.clearTimers()
    this.publish({ endsAt: null, untilQueueEnd: false, untilCurrentTrack: false })
    if (status !== 'playing' && status !== 'loading') {
      musicAmbientNoise.continueAfterMusic()
      return
    }

    const generation = this.fadeGeneration
    void musicAudioEngine.fadeOutAndPause(SLEEP_FADE_MS).then((paused) => {
      if (generation !== this.fadeGeneration || !paused) return
      useMusicPlayer.getState().pause({ immediate: true })
      musicAmbientNoise.continueAfterMusic()
    })
  }
}

export const musicSleepTimer = new MusicSleepTimer()

function useSleepTimerState(): MusicSleepTimerState {
  return useSyncExternalStore(
    musicSleepTimer.subscribe,
    musicSleepTimer.getSnapshot,
    musicSleepTimer.getSnapshot,
  )
}

export interface SleepTimerProps {
  className?: string
}

export function SleepTimer({ className }: SleepTimerProps): ReactElement {
  const state = useSleepTimerState()
  const noise = useMusicSettings((settings) => settings.local.noise)
  const setNoise = useMusicSettings((settings) => settings.setNoise)
  const noiseState = useSyncExternalStore(
    musicAmbientNoise.subscribe,
    musicAmbientNoise.getSnapshot,
    musicAmbientNoise.getSnapshot,
  )
  const current = useMusicPlayer(selectCurrentTrack)
  const customId = useId()
  const hintId = useId()
  const noiseTypeId = useId()
  const [minutes, setMinutes] = useState('45')
  const [error, setError] = useState<'invalid' | null>(null)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (state.endsAt === null) return
    setNow(Date.now())
    const tick = window.setInterval(() => setNow(Date.now()), 1_000)
    return () => window.clearInterval(tick)
  }, [state.endsAt])

  useEffect(() => {
    if (noiseState.continueEndsAt === null) return
    setNow(Date.now())
    const tick = window.setInterval(() => setNow(Date.now()), 1_000)
    return () => window.clearInterval(tick)
  }, [noiseState.continueEndsAt])

  const remaining = sleepTimerRemainingMs(state, now)
  const noiseRemaining = noiseState.continueEndsAt === null
    ? null
    : Math.max(0, noiseState.continueEndsAt - now)
  const noiseSupported = musicAmbientNoise.isSupported()

  const startCustom = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    const value = Number(minutes)
    if (!Number.isFinite(value) || value < MUSIC_SLEEP_MIN_MINUTES || value > MUSIC_SLEEP_MAX_MINUTES) {
      setError('invalid')
      return
    }
    setError(null)
    musicSleepTimer.start(value)
  }

  return (
    <section aria-label={musicText('music.sleep.title')} className={cn('flex flex-col gap-3', className)}>
      <header className="flex items-start gap-2">
        <Timer size={15} aria-hidden="true" className="mt-0.5 shrink-0 text-[var(--text-tertiary)]" />
        <p className="min-w-0 text-[length:var(--text-11-5)] leading-relaxed text-[var(--text-tertiary)]">
          {musicText('music.sleep.description')}
        </p>
      </header>

      {remaining !== null && (
        <div role="timer" className="flex items-center justify-between gap-3 rounded-[var(--r-md)] bg-[var(--bg-inset)] px-3 py-2">
          <span className="text-[length:var(--text-12)] text-[var(--text-secondary)]">
            {musicText('music.sleep.remaining')} <span className="tabular-nums text-[var(--text-primary)]">{formatDuration(remaining)}</span>
          </span>
          <Button size="sm" variant="ghost" onClick={() => musicSleepTimer.cancel()}>
            {musicText('music.sleep.cancel')}
          </Button>
        </div>
      )}

      {state.untilQueueEnd && (
        <div role="status" className="flex items-center justify-between gap-3 rounded-[var(--r-md)] bg-[var(--bg-inset)] px-3 py-2">
          <span className="text-[length:var(--text-12)] text-[var(--text-secondary)]">
            {musicText('music.sleep.end_of_list_active')}
          </span>
          <Button size="sm" variant="ghost" onClick={() => musicSleepTimer.cancel()}>
            {musicText('music.sleep.cancel')}
          </Button>
        </div>
      )}

      {state.untilCurrentTrack && (
        <div role="status" className="flex items-center justify-between gap-3 rounded-[var(--r-md)] bg-[var(--bg-inset)] px-3 py-2">
          <span className="text-[length:var(--text-12)] text-[var(--text-secondary)]">
            {musicText('music.sleep.end_of_track_active')}
          </span>
          <Button size="sm" variant="ghost" onClick={() => musicSleepTimer.cancel()}>
            {musicText('music.sleep.cancel')}
          </Button>
        </div>
      )}

      <div className="flex flex-wrap gap-1.5">
        {MUSIC_SLEEP_PRESETS_MINUTES.map((value) => (
          <Button key={value} size="sm" variant="secondary" onClick={() => musicSleepTimer.start(value)}>
            {musicText('music.sleep.minutes', { minutes: value })}
          </Button>
        ))}
      </div>

      <form onSubmit={startCustom} className="flex flex-col gap-1.5">
        <label htmlFor={customId} className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
          {musicText('music.sleep.custom_minutes')}
        </label>
        <div className="flex items-center gap-2">
          <Input
            id={customId}
            type="number"
            inputMode="numeric"
            min={MUSIC_SLEEP_MIN_MINUTES}
            max={MUSIC_SLEEP_MAX_MINUTES}
            step={1}
            value={minutes}
            aria-describedby={hintId}
            invalid={error !== null}
            onChange={(event) => {
              setMinutes(event.target.value)
              setError(null)
            }}
            className="w-24"
          />
          <Button type="submit" size="sm" variant="secondary">
            {musicText('music.sleep.start')}
          </Button>
        </div>
        <p id={hintId} className="text-[length:var(--text-11)] text-[var(--text-quaternary)]">
          {musicText('music.sleep.custom_hint', {
            min: MUSIC_SLEEP_MIN_MINUTES,
            max: MUSIC_SLEEP_MAX_MINUTES,
          })}
        </p>
        {error === 'invalid' && (
          <p role="alert" className="text-[length:var(--text-11)] text-[var(--danger)]">
            {musicText('music.sleep.invalid')}
          </p>
        )}
      </form>

      <Button
        size="sm"
        variant={state.untilQueueEnd ? 'primary' : 'secondary'}
        icon={<ListEnd size={14} />}
        disabled={!current}
        onClick={() => musicSleepTimer.startUntilQueueEnd()}
      >
        {musicText('music.sleep.end_of_list')}
      </Button>

      <Button
        size="sm"
        variant={state.untilCurrentTrack ? 'primary' : 'secondary'}
        icon={<Timer size={14} />}
        disabled={!current}
        onClick={() => musicSleepTimer.startUntilCurrentTrack()}
      >
        {musicText('music.sleep.end_of_track')}
      </Button>

      <section
        aria-label={musicText('music.noise.title')}
        className="flex flex-col gap-3 border-t border-[var(--border-subtle)] pt-3"
      >
        <header className="flex flex-col gap-1">
          <h3 className="m-0 text-[length:var(--text-12-5)] font-medium text-[var(--text-primary)]">
            {musicText('music.noise.title')}
          </h3>
          <p className="m-0 text-[length:var(--text-11)] leading-relaxed text-[var(--text-tertiary)]">
            {musicText('music.noise.description')}
          </p>
        </header>

        {!noiseSupported && (
          <p role="status" className="m-0 text-[length:var(--text-11)] text-[var(--warning)]">
            {musicText('music.noise.unsupported')}
          </p>
        )}

        <SettingRow title={musicText('music.noise.enabled')}>
          <Switch
            checked={noise.enabled}
            disabled={!noiseSupported}
            label={musicText('music.noise.enabled')}
            onChange={(enabled) => setNoise({ enabled })}
          />
        </SettingRow>

        {noiseRemaining !== null && (
          <div role="status" className="rounded-[var(--r-md)] bg-[var(--bg-inset)] px-3 py-2 text-[length:var(--text-12)] text-[var(--text-secondary)]">
            {musicText('music.noise.continuing', { remaining: formatDuration(noiseRemaining) })}
          </div>
        )}

        <SettingRow title={musicText('music.noise.type')} controlId={noiseTypeId}>
          <Select
            id={noiseTypeId}
            value={noise.type}
            onChange={(event) => setNoise({ type: event.target.value as MusicNoiseType })}
          >
            {MUSIC_NOISE_TYPES.map((type) => (
              <option key={type} value={type}>{musicText(NOISE_TYPE_KEYS[type])}</option>
            ))}
          </Select>
        </SettingRow>

        <Slider
          label={musicText('music.noise.volume')}
          min={0}
          max={100}
          step={5}
          value={Math.round(noise.volume * 100)}
          suffix="%"
          onChange={(value) => setNoise({ volume: value / 100 })}
        />

        <Slider
          label={musicText('music.noise.continue_minutes')}
          min={MUSIC_NOISE_CONTINUE_MIN_MINUTES}
          max={MUSIC_NOISE_CONTINUE_MAX_MINUTES}
          step={5}
          value={noise.continueMinutes}
          suffix={musicText('music.noise.minutes_unit')}
          onChange={(value) => setNoise({ continueMinutes: Math.round(value) })}
        />
        <p className="m-0 text-[length:var(--text-11)] leading-relaxed text-[var(--text-quaternary)]">
          {musicText('music.noise.continue_hint')}
        </p>
      </section>
    </section>
  )
}
