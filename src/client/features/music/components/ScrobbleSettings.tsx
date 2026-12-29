/** Scrobbling account setup and the server-side delivery queue for this listener. */
import { useEffect, useId, useState, type ReactElement } from 'react'
import { RefreshCw } from 'lucide-react'
import type {
  MusicScrobbleAccount,
  MusicScrobbleEvent,
  MusicScrobbleProviderSetting,
  MusicScrobbleStatus,
} from '@shared/music/scrobble'
import { ApiError } from '../../../lib/api'
import { isEnterKey, isImeComposing } from '../../../lib/ime'
import { useUi } from '../../../store/ui'
import { Badge, Button, buttonClass } from '../../../components/primitives'
import { Input, Segmented, SettingRow } from '../../../components/form'
import { musicApi } from '../api'
import { useMusicQuery } from '../query'
import { SectionHeader } from './SectionHeader'
import { musicText } from './labels'

const VISIBLE_EVENTS = 20
const STATUS_TONES: Record<MusicScrobbleStatus, 'neutral' | 'success' | 'warning' | 'danger'> = {
  pending: 'neutral',
  sent: 'success',
  failed: 'warning',
  auth_failed: 'danger',
}

function failureDescription(error: unknown): string | undefined {
  return error instanceof ApiError ? error.serverMessage : undefined
}

function retryable(event: MusicScrobbleEvent): boolean {
  return event.status === 'failed' || event.status === 'auth_failed'
}

export function ScrobbleSettings(): ReactElement {
  const headingId = useId()
  const tokenId = useId()
  const toast = useUi((state) => state.toast)
  const query = useMusicQuery(() => musicApi.scrobble(), [])
  const account: MusicScrobbleAccount | null = query.data?.account ?? null
  const connectedProvider = account?.enabled ? account.provider : null
  const [provider, setProvider] = useState<MusicScrobbleProviderSetting>('off')
  const [listenBrainzToken, setListenBrainzToken] = useState('')
  const [lastfmAuthorization, setLastfmAuthorization] = useState<{
    token: string
    authorizationUrl: string
  } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  useEffect(() => {
    setProvider(connectedProvider ?? 'off')
  }, [connectedProvider])

  useEffect(() => {
    const timer = window.setInterval(() => query.reload(), 15_000)
    return () => window.clearInterval(timer)
  }, [query.reload])

  const fail = (error: unknown): void => {
    toast({
      title: musicText('music.settings.scrobble.action_failed'),
      description: failureDescription(error),
      tone: 'danger',
    })
  }

  const run = async (key: string, action: () => Promise<void>, success: import('./labels').MusicMessageKey): Promise<boolean> => {
    setBusy(key)
    try {
      await action()
      toast({ title: musicText(success), tone: 'success' })
      query.reload()
      return true
    } catch (error) {
      fail(error)
      return false
    } finally {
      setBusy(null)
    }
  }

  const chooseProvider = (next: MusicScrobbleProviderSetting): void => {
    if (next === provider) return
    setProvider(next)
    setLastfmAuthorization(null)
    if (next === 'off') {
      if (!connectedProvider) return
      void run('off', () => musicApi.saveScrobbleAccount({ provider: 'off' }).then(() => undefined), 'music.settings.scrobble.disabled_toast')
        .then((saved) => { if (!saved) setProvider(connectedProvider) })
    }
  }

  const authorizeLastfm = async (): Promise<void> => {
    setBusy('lastfm-authorize')
    try {
      const authorization = await musicApi.createLastfmAuthorization()
      const url = new URL(authorization.authorizationUrl)
      if (url.protocol !== 'https:' || url.hostname !== 'www.last.fm' || url.pathname !== '/api/auth/') {
        throw new Error(musicText('music.settings.scrobble.authorization_invalid'))
      }
      setLastfmAuthorization(authorization)
      window.open(authorization.authorizationUrl, '_blank', 'noopener,noreferrer')
    } catch (error) {
      fail(error)
    } finally {
      setBusy(null)
    }
  }

  const completeLastfm = async (): Promise<void> => {
    if (!lastfmAuthorization) return
    await run('lastfm-complete', async () => {
      await musicApi.completeLastfmAuthorization(lastfmAuthorization.token)
      setLastfmAuthorization(null)
    }, 'music.settings.scrobble.lastfm_connected_toast')
  }

  const saveListenBrainz = async (): Promise<void> => {
    const token = listenBrainzToken.trim()
    if (!token) {
      toast({ title: musicText('music.settings.scrobble.token_required'), tone: 'warning' })
      return
    }
    await run('listenbrainz', async () => {
      await musicApi.saveScrobbleAccount({ provider: 'listenbrainz', token })
      setListenBrainzToken('')
    }, 'music.settings.scrobble.listenbrainz_connected_toast')
  }

  const retryEvent = async (event: MusicScrobbleEvent): Promise<void> => {
    await run(`retry:${event.eventId}`, () => musicApi.retryScrobbleEvent(event.eventId).then(() => undefined), 'music.settings.scrobble.retry_toast')
  }

  const events = query.data?.events ?? []
  const controlsDisabled = busy !== null || !query.data

  return (
    <section
      aria-labelledby={headingId}
      className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4"
    >
      <SectionHeader
        id={headingId}
        title={musicText('music.settings.scrobble.title')}
        description={musicText('music.settings.scrobble.description')}
        className="pt-4"
      />
      <p className="pb-2 text-[length:var(--text-11-5)] leading-relaxed text-[var(--text-tertiary)]">
        {musicText('music.settings.scrobble.privacy')}
      </p>

      {query.status === 'error' && (
        <div role="alert" className="mb-2 flex items-center justify-between gap-3 rounded-[var(--r-md)] bg-[var(--danger)]/8 px-3 py-2 text-[length:var(--text-12)] text-[var(--danger)]">
          <span>{musicText('music.settings.scrobble.load_failed')}</span>
          <Button size="sm" variant="secondary" onClick={query.reload}>
            {musicText('music.error.retry')}
          </Button>
        </div>
      )}

      <SettingRow title={musicText('music.settings.scrobble.service')} description={musicText('music.settings.scrobble.service_hint')}>
        <Segmented
          value={provider}
          label={musicText('music.settings.scrobble.service')}
          disabled={controlsDisabled}
          options={[
            { value: 'off', label: musicText('music.settings.scrobble.off') },
            { value: 'lastfm', label: musicText('music.settings.scrobble.lastfm') },
            { value: 'listenbrainz', label: musicText('music.settings.scrobble.listenbrainz') },
          ]}
          onChange={chooseProvider}
        />
      </SettingRow>

      {provider === 'lastfm' && (
        <SettingRow
          title={musicText('music.settings.scrobble.lastfm')}
          description={musicText('music.settings.scrobble.lastfm_hint')}
        >
          <div className="flex flex-wrap items-center justify-end gap-2">
            {connectedProvider === 'lastfm' && <Badge tone="success">{musicText('music.settings.scrobble.connected')}</Badge>}
            <Button
              size="sm"
              variant="secondary"
              loading={busy === 'lastfm-authorize'}
              disabled={controlsDisabled}
              onClick={() => { void authorizeLastfm() }}
            >
              {musicText(connectedProvider === 'lastfm' ? 'music.settings.scrobble.lastfm_reconnect' : 'music.settings.scrobble.lastfm_connect')}
            </Button>
            {lastfmAuthorization && (
              <>
                <a
                  href={lastfmAuthorization.authorizationUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={buttonClass({ variant: 'secondary', size: 'sm' })}
                >
                  {musicText('music.settings.scrobble.lastfm_open')}
                </a>
                <Button
                  size="sm"
                  variant="primary"
                  loading={busy === 'lastfm-complete'}
                  disabled={controlsDisabled}
                  onClick={() => { void completeLastfm() }}
                >
                  {musicText('music.settings.scrobble.lastfm_complete')}
                </Button>
              </>
            )}
          </div>
        </SettingRow>
      )}

      {provider === 'listenbrainz' && (
        <>
          <SettingRow
            title={musicText('music.settings.scrobble.listenbrainz')}
            description={musicText('music.settings.scrobble.listenbrainz_hint')}
          >
            {connectedProvider === 'listenbrainz'
              ? <Badge tone="success">{musicText('music.settings.scrobble.connected')}</Badge>
              : <span className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{musicText('music.settings.scrobble.not_connected')}</span>}
          </SettingRow>
          <SettingRow
            title={musicText('music.settings.scrobble.listenbrainz_token')}
            description={musicText('music.settings.scrobble.listenbrainz_token_hint')}
            controlId={tokenId}
          >
            <Input
              id={tokenId}
              type="password"
              autoComplete="off"
              maxLength={4_096}
              value={listenBrainzToken}
              placeholder={musicText('music.settings.scrobble.listenbrainz_token_placeholder')}
              disabled={controlsDisabled}
              onChange={(event) => setListenBrainzToken(event.target.value)}
              onKeyDown={(event) => {
                if (isImeComposing(event)) return
                if (isEnterKey(event)) {
                  event.preventDefault()
                  void saveListenBrainz()
                }
              }}
            />
          </SettingRow>
          <div className="flex justify-end py-3">
            <Button
              size="sm"
              variant="primary"
              loading={busy === 'listenbrainz'}
              disabled={controlsDisabled || !listenBrainzToken.trim()}
              onClick={() => { void saveListenBrainz() }}
            >
              {musicText('music.settings.scrobble.save')}
            </Button>
          </div>
        </>
      )}

      <div className="border-t border-[var(--border-subtle)] py-3">
        <div className="mb-2 flex items-center justify-between gap-3">
          <h3 className="text-[length:var(--text-13)] font-medium text-[var(--text-primary)]">
            {musicText('music.settings.scrobble.events')}
          </h3>
          <Button
            size="sm"
            variant="ghost"
            icon={<RefreshCw size={13} aria-hidden="true" />}
            disabled={!query.data || busy !== null}
            onClick={query.reload}
          >
            {musicText('music.settings.scrobble.refresh')}
          </Button>
        </div>
        <p className="mb-2 text-[length:var(--text-11.5)] leading-relaxed text-[var(--text-tertiary)]">
          {musicText('music.settings.scrobble.events_hint')}
        </p>
        {!query.data && query.status === 'loading' && (
          <p role="status" className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{musicText('common.loading')}</p>
        )}
        {query.status === 'ready' && events.length === 0 && (
          <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{musicText('music.settings.scrobble.events_empty')}</p>
        )}
        {events.length > 0 && (
          <ul className="divide-y divide-[var(--border-subtle)]">
            {events.slice(0, VISIBLE_EVENTS).map((event) => (
              <li key={event.eventId} className="flex flex-wrap items-center gap-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[length:var(--text-12.5)] text-[var(--text-primary)]">{event.payload.title}</p>
                  <p className="truncate text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                    {event.payload.artists.join(', ')} · {musicText(`music.settings.scrobble.kind.${event.kind === 'now-playing' ? 'now_playing' : 'scrobble'}`)}
                  </p>
                </div>
                <Badge tone={STATUS_TONES[event.status]}>{musicText(`music.settings.scrobble.status.${event.status}`)}</Badge>
                {retryable(event) && (
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={busy === `retry:${event.eventId}`}
                    disabled={busy !== null}
                    aria-label={musicText('music.settings.scrobble.retry_event', { title: event.payload.title })}
                    onClick={() => { void retryEvent(event) }}
                  >
                    {musicText('music.settings.scrobble.retry')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}
