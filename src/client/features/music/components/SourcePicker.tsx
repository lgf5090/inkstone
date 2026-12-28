/**
 * Which resolver the player asks first, plus the current track's source override.
 *
 * The account preference is a real server setting. The per-track control writes the same
 * `music_source_override` row that playback reads before resolving a stream.
 */
import { useEffect, useState, type ReactElement } from 'react'
import { CircleAlert, RefreshCw, ServerCog } from 'lucide-react'
import { IconButton, Spinner } from '../../../components/primitives'
import { Segmented, SettingRow } from '../../../components/form'
import { cn } from '../../../lib/cn'
import { musicTrackKey } from '@shared/music/model'
import { musicApi } from '../api'
import { selectCurrentTrack, useMusicPlayer } from '../store/player'
import { useMusicSettings } from '../store/settings'
import { musicText } from './labels'

type MusicSourceKind = 'official' | 'custom'

function sourceOptions(): Array<{ value: MusicSourceKind; label: string }> {
  return [
    { value: 'official', label: musicText('music.source.official') },
    { value: 'custom', label: musicText('music.source.custom') },
  ]
}

export interface SourcePickerProps {
  className?: string
}

export function SourcePicker({ className }: SourcePickerProps): ReactElement {
  const current = useMusicPlayer(selectCurrentTrack)
  const settings = useMusicSettings((state) => state.server)
  const status = useMusicSettings((state) => state.serverStatus)
  const streamQuality = useMusicPlayer((state) => state.streamQuality)
  const streamGain = useMusicPlayer((state) => state.streamGain)
  const preview = useMusicPlayer((state) => state.preview)
  const playbackError = useMusicPlayer((state) => state.error)
  const serverError = useMusicSettings((state) => state.serverError)
  const loadServer = useMusicSettings((state) => state.loadServer)
  const saveServer = useMusicSettings((state) => state.saveServer)
  const [loaded, setLoaded] = useState(false)
  const [override, setOverride] = useState<MusicSourceKind | null>(null)
  const [overrideError, setOverrideError] = useState<string | null>(null)
  const [overrideSaving, setOverrideSaving] = useState(false)
  const trackKey = current ? musicTrackKey(current.provider, current.providerId) : ''

  // A panel opened straight from the player has not necessarily loaded the account row yet. Editing
  // is held back until that read succeeds, because a save writes the whole settings document and a
  // default-filled one would replace choices the reader made elsewhere.
  const reload = (): void => {
    void loadServer().then(() => {
      setLoaded(useMusicSettings.getState().serverStatus === 'idle')
    })
  }

  useEffect(() => {
    let active = true
    void loadServer().then(() => {
      if (active) setLoaded(useMusicSettings.getState().serverStatus === 'idle')
    })
    return () => {
      active = false
    }
  }, [loadServer])

  useEffect(() => {
    let active = true
    setOverride(null)
    setOverrideError(null)
    if (!trackKey) return
    void musicApi.sourceOverride(trackKey)
      .then((answer) => {
        if (active) setOverride(answer.override?.source === 'custom' ? 'custom' : answer.override?.source === 'official' ? 'official' : null)
      })
      .catch((reason: unknown) => {
        if (active) setOverrideError(reason instanceof Error ? reason.message : String(reason))
      })
    return () => {
      active = false
    }
  }, [trackKey])

  const preferred: MusicSourceKind = settings.sourcePriority[0] === 'custom' ? 'custom' : 'official'
  const customConfigured = settings.customResolverEnabled && settings.customResolverUrl.trim() !== ''
  const preferredIsUnavailable = preferred === 'custom' && !customConfigured
  const options = sourceOptions()

  const choose = (source: MusicSourceKind): void => {
    if (source === preferred) return
    saveServer({
      sourcePriority: [source, ...settings.sourcePriority.filter((entry) => entry !== source)],
    })
  }

  const chooseOverride = async (source: MusicSourceKind): Promise<void> => {
    if (!trackKey || overrideSaving || source === override) return
    setOverrideSaving(true)
    setOverrideError(null)
    try {
      await musicApi.saveSourceOverride(trackKey, source)
      setOverride(source)
    } catch (reason) {
      setOverrideError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setOverrideSaving(false)
    }
  }

  return (
    <section aria-label={musicText('music.source.title')} className={cn('flex flex-col gap-3', className)}>
      <header className="flex items-start gap-2">
        <ServerCog size={15} aria-hidden="true" className="mt-0.5 shrink-0 text-[var(--text-tertiary)]" />
        <p className="min-w-0 flex-1 text-[length:var(--text-11-5)] leading-relaxed text-[var(--text-tertiary)]">
          {musicText('music.source.description')}
        </p>
        <IconButton
          size="xs"
          label={musicText('music.source.retry')}
          disabled={status === 'loading' || status === 'saving'}
          onClick={reload}
        >
          <RefreshCw size={13} />
        </IconButton>
      </header>

      {!loaded && status !== 'error' && (
        <p role="status" className="flex items-center gap-2 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
          <Spinner size={12} />
          {musicText('music.source.loading')}
        </p>
      )}

      {status === 'saving' && (
        <p role="status" className="flex items-center gap-2 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
          <Spinner size={12} />
          {musicText('music.source.saving')}
        </p>
      )}

      {status === 'error' && (
        <p role="alert" className="flex items-start gap-1.5 text-[length:var(--text-11-5)] leading-relaxed text-[var(--danger)]">
          <CircleAlert size={13} aria-hidden="true" className="mt-0.5 shrink-0" />
          {musicText(serverError ?? 'music.source.error')}
        </p>
      )}

      <section aria-label={musicText('music.quality.open_card')} className="flex flex-col gap-1.5 rounded-[var(--r-md)] bg-[var(--bg-inset)] p-3 text-[length:var(--text-11-5)]">
        <div className="flex items-center justify-between gap-2">
          <span className="font-medium text-[var(--text-primary)]">{musicText('music.quality.open_card')}</span>
          {preview
            ? <span className="text-[var(--warning)]">{musicText('music.playbar.preview')}</span>
            : <span className="text-[var(--text-tertiary)]">{musicText('music.quality.full_stream')}</span>}
        </div>
        {current ? (
          <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-[var(--text-secondary)]">
            <dt className="text-[var(--text-tertiary)]">{musicText('music.quality.requested')}</dt>
            <dd>{(settings.sourceQuality as Record<string, string> | undefined)?.[current.provider] || settings.quality || '—'}</dd>
            <dt className="text-[var(--text-tertiary)]">{musicText('music.quality.actual')}</dt>
            <dd>{streamQuality || current.sourceQuality || '—'}</dd>
            <dt className="text-[var(--text-tertiary)]">{musicText('music.quality.format_bitrate')}</dt>
            <dd>{current.format.toUpperCase()}{current.bitrate ? ' · ' + Math.round(current.bitrate / 1000) + ' kbps' : ''}</dd>
            <dt className="text-[var(--text-tertiary)]">{musicText('music.quality.loudness_gain')}</dt>
            <dd>{streamGain !== null && streamGain !== undefined ? Number(streamGain).toFixed(2) + ' dB' : '0.00 dB'}</dd>
          </dl>
        ) : (
          <p className="text-[var(--text-tertiary)]">{musicText('music.source.track_override_unavailable')}</p>
        )}
        {playbackError && (
          <p role="alert" className="text-[var(--danger)]">{musicText('music.quality.unavailable_reason')}: {playbackError}</p>
        )}
      </section>

      <SettingRow title={musicText('music.source.preferred')} description={musicText('music.source.preferred_hint')}>
        <Segmented
          value={preferred}
          options={options}
          label={musicText('music.source.preferred')}
          disabled={!loaded}
          onChange={choose}
        />
      </SettingRow>

      {preferredIsUnavailable && (
        <p role="status" className="rounded-[var(--r-md)] bg-[var(--bg-inset)] px-3 py-2 text-[length:var(--text-11-5)] leading-relaxed text-[var(--warning)]">
          {musicText('music.source.custom_unconfigured')}
        </p>
      )}

      {!preferredIsUnavailable && preferred === 'custom' && (
        <p role="status" className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
          {musicText('music.source.custom_ready')}
        </p>
      )}

      <div className="border-t border-[var(--border-subtle)] pt-3">
        <h4 className="text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">
          {musicText('music.source.track_override')}
        </h4>
        <p className="mt-0.5 text-[length:var(--text-11-5)] leading-relaxed text-[var(--text-tertiary)]">
          {musicText('music.source.track_override_hint')}
        </p>
        <p className="mt-1.5 text-[length:var(--text-11-5)] text-[var(--text-secondary)]">
          {musicText('music.source.current', { source: override ?? current?.source ?? '—' })}
        </p>
        <Segmented
          className="mt-2"
          value={override ?? preferred}
          options={options}
          label={musicText('music.source.track_override')}
          disabled={!trackKey || overrideSaving}
          onChange={(source) => { void chooseOverride(source) }}
        />
        {overrideError && (
          <p role="alert" className="mt-1.5 text-[length:var(--text-11)] text-[var(--danger)]">
            {overrideError}
          </p>
        )}
        {!trackKey && (
          <p role="note" className="mt-1.5 text-[length:var(--text-11)] leading-relaxed text-[var(--text-quaternary)]">
            {musicText('music.source.track_override_unavailable')}
          </p>
        )}
      </div>
    </section>
  )
}
