import { useEffect, useState, type ReactElement } from 'react'
import type { MusicPlaylist } from '@shared/music/model'
import { Button } from '../../../components/primitives'
import { Field, Input, Select } from '../../../components/form'
import { downloadBlobFile } from '../download-bundle'
import { formatDateTime } from '../pages/parts/P2QueryState'
import { buildPlaylistSharePosterSvg } from '../playlist-share-poster'
import { musicText } from './labels'

type ExpiryChoice = 'never' | '7' | '30'

function choiceDays(choice: ExpiryChoice): number | null {
  return choice === 'never' ? null : Number(choice)
}

export function PlaylistShareControls({ playlist, url, busy, onCreate, onUpdateExpiry, onRotate, onStop, onCopy, onUpdateOptions }: {
  playlist: MusicPlaylist
  url: string
  busy: boolean
  onCreate: (expiresInDays: number | null, options?: { mode?: 'catalog' | 'stream'; password?: string }) => void
  onUpdateExpiry: (expiresInDays: number | null) => void
  onRotate: () => void
  onStop: () => void
  onCopy: () => void
  onUpdateOptions?: (options: { mode?: 'catalog' | 'stream'; password?: string | null }) => void
}): ReactElement {
  const [choice, setChoice] = useState<ExpiryChoice>('never')
  const [mode, setMode] = useState<'catalog' | 'stream'>(playlist.shareMode === 'stream' ? 'stream' : 'catalog')
  const [password, setPassword] = useState('')
  useEffect(() => { setChoice('never') }, [playlist.id])
  useEffect(() => { setMode(playlist.shareMode === 'stream' ? 'stream' : 'catalog') }, [playlist.id, playlist.shareMode])

  const expiresAt = playlist.shareExpiresAt ?? null
  const expired = Boolean(playlist.shareSlug && expiresAt !== null && expiresAt <= Date.now())
  const expiryOptions = (
    <>
      <option value="never">{musicText('music.playlist.share_expiry_never')}</option>
      <option value="7">{musicText('music.playlist.share_expiry_7d')}</option>
      <option value="30">{musicText('music.playlist.share_expiry_30d')}</option>
    </>
  )

  return (
    <>
      {url ? (
        <>
          <Input value={url} readOnly aria-label={musicText('music.playlist.share')} onFocus={(event) => event.target.select()} />
          <Field label={musicText('music.playlist.share_expiry')}>
            <Select
              value={choice}
              disabled={busy}
              onChange={(event) => {
                const next = event.target.value as ExpiryChoice
                setChoice(next)
                onUpdateExpiry(choiceDays(next))
              }}
            >
              {expiryOptions}
            </Select>
          </Field>
          {expired ? (
            <p role="status" className="text-[length:var(--text-12)] leading-relaxed text-[var(--danger)]">
              {musicText('music.playlist.share_expired')}
              {' · '}
              {musicText('music.playlist.share_expired_hint')}
            </p>
          ) : (
            <p role="status" className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
              {expiresAt !== null
                ? musicText('music.playlist.share_expires_at', { date: formatDateTime(expiresAt) })
                : musicText('music.playlist.share_expiry_never')}
            </p>
          )}
          <Field label={musicText('music.playlist.share_mode')} hint={musicText('music.playlist.share_mode_hint')}>
            <Select
              value={mode}
              disabled={busy}
              onChange={(event) => {
                const next = event.target.value === 'stream' ? 'stream' : 'catalog'
                setMode(next)
                onUpdateOptions?.({ mode: next })
              }}
            >
              <option value="catalog">{musicText('music.playlist.share_mode_catalog')}</option>
              <option value="stream">{musicText('music.playlist.share_mode_stream')}</option>
            </Select>
          </Field>
          {mode === 'stream' && (
            <p role="note" className="text-[length:var(--text-11-5)] leading-relaxed text-[var(--warning)]">
              {musicText('music.playlist.share_stream_copyright')}
            </p>
          )}
          <Field label={musicText('music.playlist.share_password')} hint={musicText('music.playlist.share_password_hint')}>
            <div className="flex items-center gap-[var(--sp-2)]">
              <Input
                value={password}
                type="password"
                aria-label={musicText('music.playlist.share_password')}
                placeholder={playlist.sharePasswordProtected ? musicText('music.playlist.share_password_set') : ''}
                onChange={(event) => setPassword(event.target.value)}
              />
              <Button
                size="sm"
                variant="secondary"
                disabled={busy || password.trim().length < 4}
                onClick={() => {
                  onUpdateOptions?.({ password: password.trim() })
                  setPassword('')
                }}
              >
                {musicText('music.playlist.share_password_save')}
              </Button>
              {playlist.sharePasswordProtected && (
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => onUpdateOptions?.({ password: null })}>
                  {musicText('music.playlist.share_password_clear')}
                </Button>
              )}
            </div>
          </Field>
          <div className="flex flex-wrap justify-end gap-2">
            <Button size="sm" variant="ghost" disabled={busy} onClick={onStop}>
              {musicText('music.playlist.share_stop')}
            </Button>
            <Button size="sm" variant="ghost" disabled={busy || !url} onClick={() => {
              const svg = buildPlaylistSharePosterSvg({
                title: playlist.name,
                description: playlist.description,
                url,
                qrLabel: musicText('music.playlist.share_poster_scan'),
              })
              downloadBlobFile(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }), `${playlist.name.slice(0, 60) || 'playlist'}-share-poster.svg`)
            }}>
              {musicText('music.playlist.share_poster')}
            </Button>
            <Button size="sm" variant="secondary" disabled={busy} onClick={onRotate}>
              {musicText('music.playlist.share_rotate')}
            </Button>
            <Button size="sm" variant="secondary" onClick={onCopy}>
              {musicText('music.playlist.share_copy')}
            </Button>
          </div>
        </>
      ) : (
        <>
          <Field label={musicText('music.playlist.share_expiry')}>
            <Select value={choice} onChange={(event) => setChoice(event.target.value as ExpiryChoice)}>
              {expiryOptions}
            </Select>
          </Field>
          <Field label={musicText('music.playlist.share_mode')} hint={musicText('music.playlist.share_mode_hint')}>
            <Select value={mode} onChange={(event) => setMode(event.target.value === 'stream' ? 'stream' : 'catalog')}>
              <option value="catalog">{musicText('music.playlist.share_mode_catalog')}</option>
              <option value="stream">{musicText('music.playlist.share_mode_stream')}</option>
            </Select>
          </Field>
          {mode === 'stream' && (
            <p role="note" className="text-[length:var(--text-11-5)] leading-relaxed text-[var(--warning)]">
              {musicText('music.playlist.share_stream_copyright')}
            </p>
          )}
          <Field label={musicText('music.playlist.share_password')} hint={musicText('music.playlist.share_password_hint')}>
            <Input
              value={password}
              type="password"
              aria-label={musicText('music.playlist.share_password')}
              onChange={(event) => setPassword(event.target.value)}
            />
          </Field>
          <div className="flex justify-end">
            <Button
              size="sm"
              variant="primary"
              loading={busy}
              onClick={() => {
                const options: { mode?: 'catalog' | 'stream'; password?: string } = {
                  ...(mode !== 'catalog' ? { mode } : {}),
                  ...(password.trim() ? { password: password.trim() } : {}),
                }
                if (Object.keys(options).length > 0) onCreate(choiceDays(choice), options)
                else onCreate(choiceDays(choice))
              }}
            >
              {musicText('music.playlist.share_create')}
            </Button>
          </div>
        </>
      )}
    </>
  )
}
