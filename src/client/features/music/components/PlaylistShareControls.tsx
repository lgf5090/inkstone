import { useEffect, useState, type ReactElement } from 'react'
import type { MusicPlaylist } from '@shared/music/model'
import { Button } from '../../../components/primitives'
import { Field, Input, Select } from '../../../components/form'
import { formatDateTime } from '../pages/parts/P2QueryState'
import { musicText } from './labels'

type ExpiryChoice = 'never' | '7' | '30'

function choiceDays(choice: ExpiryChoice): number | null {
  return choice === 'never' ? null : Number(choice)
}

export function PlaylistShareControls({ playlist, url, busy, onCreate, onUpdateExpiry, onRotate, onStop, onCopy }: {
  playlist: MusicPlaylist
  url: string
  busy: boolean
  onCreate: (expiresInDays: number | null) => void
  onUpdateExpiry: (expiresInDays: number | null) => void
  onRotate: () => void
  onStop: () => void
  onCopy: () => void
}): ReactElement {
  const [choice, setChoice] = useState<ExpiryChoice>('never')
  useEffect(() => { setChoice('never') }, [playlist.id])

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
          <div className="flex flex-wrap justify-end gap-2">
            <Button size="sm" variant="ghost" disabled={busy} onClick={onStop}>
              {musicText('music.playlist.share_stop')}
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
          <div className="flex justify-end">
            <Button size="sm" variant="primary" loading={busy} onClick={() => onCreate(choiceDays(choice))}>
              {musicText('music.playlist.share_create')}
            </Button>
          </div>
        </>
      )}
    </>
  )
}
