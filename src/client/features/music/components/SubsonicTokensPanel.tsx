/** Settings panel for dedicated OpenSubsonic API tokens and connection details. */
import { useState, type ReactElement } from 'react'
import type { MusicSubsonicTokenCreated } from '@shared/music/api'
import { Button } from '../../../components/primitives'
import { Input, SettingRow } from '../../../components/form'
import { useUi } from '../../../store/ui'
import { formatDateTime } from '../pages/parts/P2QueryState'
import { musicApi } from '../api'
import { useMusicQuery } from '../query'
import { musicText } from './labels'

export function SubsonicTokensPanel(): ReactElement {
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [created, setCreated] = useState<MusicSubsonicTokenCreated | null>(null)
  const [version, setVersion] = useState(0)
  const query = useMusicQuery(() => musicApi.subsonicTokens(), [version])
  const toast = useUi((state) => state.toast)
  const data = query.data
  const origin = typeof window === 'undefined' ? '' : window.location.origin
  const endpoint = `${origin}${data?.endpoint ?? '/api/subsonic/rest'}`

  const createToken = (): void => {
    const trimmed = name.trim()
    if (!trimmed || busy) return
    setBusy(true)
    void musicApi.createSubsonicToken(trimmed).then((answer) => {
      setCreated(answer.item)
      setName('')
      setVersion((current) => current + 1)
    }).catch((error: unknown) => {
      toast({ title: musicText('music.subsonic.create_failed'), description: error instanceof Error ? error.message : String(error), tone: 'danger' })
    }).finally(() => setBusy(false))
  }

  const revoke = (id: string): void => {
    setBusy(true)
    void musicApi.revokeSubsonicToken(id).then(() => {
      toast({ title: musicText('music.subsonic.revoked'), tone: 'success' })
      setVersion((current) => current + 1)
    }).catch((error: unknown) => {
      toast({ title: musicText('music.subsonic.revoke_failed'), description: error instanceof Error ? error.message : String(error), tone: 'danger' })
    }).finally(() => setBusy(false))
  }

  return (
    <div className="flex flex-col gap-[var(--sp-3)] py-3">
      <p className="m-0 text-[length:var(--text-12)] leading-relaxed text-[var(--text-tertiary)]">
        {musicText('music.subsonic.description')}
      </p>
      <SettingRow title={musicText('music.subsonic.endpoint')}>
        <Input readOnly value={endpoint} aria-label={musicText('music.subsonic.endpoint')} className="max-w-[360px]" />
      </SettingRow>
      <SettingRow title={musicText('music.subsonic.username')}>
        <Input readOnly value={data?.username ?? ''} aria-label={musicText('music.subsonic.username')} className="max-w-[220px]" />
      </SettingRow>
      <p className="m-0 text-[length:var(--text-11)] leading-relaxed text-[var(--text-quaternary)]">
        {musicText('music.subsonic.note')}
      </p>

      {created && (
        <div className="flex flex-col gap-[var(--sp-1)] rounded-[var(--r-md)] border border-[var(--border-default)] bg-[var(--bg-inset)] px-[var(--sp-3)] py-[var(--sp-2)]">
          <span className="text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">
            {musicText('music.subsonic.created')}
          </span>
          <Input readOnly value={created.token} aria-label={musicText('music.subsonic.created')} />
          <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            {musicText('music.subsonic.created_hint')}
          </span>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-[var(--sp-2)]">
        <Input
          value={name}
          maxLength={80}
          placeholder={musicText('music.subsonic.token_name_placeholder')}
          aria-label={musicText('music.subsonic.token_name_placeholder')}
          onChange={(event) => setName(event.target.value)}
        />
        <Button size="sm" variant="primary" loading={busy} disabled={!name.trim()} onClick={createToken}>
          {musicText('music.subsonic.create')}
        </Button>
      </div>

      {query.status === 'error' && !data ? (
        <div role="alert" className="flex items-center justify-between gap-[var(--sp-2)] text-[length:var(--text-12)] text-[var(--danger)]">
          <span>{musicText('music.subsonic.load_failed')}</span>
          <Button size="sm" variant="secondary" onClick={query.reload}>
            {musicText('common.retry')}
          </Button>
        </div>
      ) : !data ? (
        <p className="m-0 text-[length:var(--text-12)] text-[var(--text-tertiary)]">{musicText('common.loading')}</p>
      ) : data.items.length === 0 ? (
        <p className="m-0 text-[length:var(--text-12)] text-[var(--text-tertiary)]">
          {musicText('music.subsonic.empty')}
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-[var(--sp-2)] p-0">
          {data.items.map((item) => (
            <li
              key={item.id}
              className="flex flex-wrap items-center justify-between gap-[var(--sp-2)] rounded-[var(--r-md)] border border-[var(--border-subtle)] px-[var(--sp-3)] py-[var(--sp-2)]"
            >
              <div className="min-w-0 flex-1">
                <p className="m-0 text-[length:var(--text-12-5)] font-medium text-[var(--text-primary)]">{item.name}</p>
                <p className="m-0 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                  {musicText('music.subsonic.created_at', { date: formatDateTime(item.createdAt) })}
                  {' · '}
                  {item.lastUsedAt > 0
                    ? musicText('music.subsonic.last_used', { date: formatDateTime(item.lastUsedAt) })
                    : musicText('music.subsonic.never_used')}
                </p>
              </div>
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => revoke(item.id)}>
                {musicText('music.subsonic.revoke')}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
