import { useCallback, useEffect, useState, type FormEvent, type ReactElement } from 'react'
import { Download, FileText, Images, Link2, LockKeyhole } from 'lucide-react'
import { Button } from '../../../components/primitives'
import { Input } from '../../../components/form'
import { Empty, LoadingBlock } from '../../../components/feedback'
import { t } from '../../../lib/i18n'

interface PublicFile {
  name: string
  metadata: { FileType?: string; TimeStamp?: number; UpdatedAt?: number; FileSize?: string; Width?: number; Height?: number }
}

interface FileShareResponse {
  passwordRequired: boolean
  expiresAt: number | null
  file?: PublicFile
}

interface AlbumShareResponse {
  passwordRequired: boolean
  expiresAt: number | null
  album?: { id: string; name: string; description: string; fileCount: number; coverFileId?: string | null }
  files?: PublicFile[]
}

interface ErrorBody {
  error?: string | { message?: string }
}

function errorMessage(body: ErrorBody | null, fallback: string): string {
  return typeof body?.error === 'string' ? body.error : body?.error?.message ?? fallback
}

function useSharedAccess<T>(path: string, token: string): {
  data: T | null
  loading: boolean
  error: string
  unlock: (password: string) => Promise<void>
  reload: () => Promise<void>
} {
  const [data, setData] = useState<T | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    setError('')
    try {
      const response = await fetch(`${path}?token=${encodeURIComponent(token)}`, { credentials: 'same-origin', cache: 'no-store' })
      const body = await response.json().catch(() => null) as (T & ErrorBody) | null
      if (!response.ok) throw new Error(errorMessage(body, t('imgbed.share.not_found')))
      setData(body)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('imgbed.common.error'))
    } finally { setLoading(false) }
  }, [path, token])
  useEffect(() => { void load() }, [load])
  const unlock = useCallback(async (password: string): Promise<void> => {
    const response = await fetch(`${path}/unlock`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token, password }),
    })
    const body = await response.json().catch(() => null) as ErrorBody | null
    if (!response.ok) throw new Error(errorMessage(body, t('imgbed.common.error')))
    await load()
  }, [load, path, token])
  return { data, loading, error, unlock, reload: load }
}

function PasswordGate({ onUnlock }: { onUnlock: (password: string) => Promise<void> }): ReactElement {
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    setBusy(true)
    setError('')
    try { await onUnlock(password) }
    catch (reason) { setError(reason instanceof Error ? reason.message : t('imgbed.common.error')) }
    finally { setBusy(false) }
  }
  return (
    <div className="mx-auto flex min-h-[60vh] max-w-sm items-center justify-center p-5">
      <form onSubmit={(event) => void submit(event)} className="w-full space-y-3 rounded-[var(--r-lg)] border border-[var(--border-default)] bg-[var(--bg-surface)] p-5">
        <LockKeyhole size={22} className="text-[var(--accent)]" aria-hidden="true" />
        <h1 className="text-[length:var(--text-16)] font-semibold text-[var(--text-primary)]">{t('imgbed.share.password_required')}</h1>
        <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('imgbed.share.password_hint')}</p>
        <Input autoFocus type="password" autoComplete="current-password" minLength={8} maxLength={128} required value={password} onChange={(event) => setPassword(event.target.value)} aria-label={t('imgbed.share.password')} />
        {error ? <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{error}</p> : null}
        <Button type="submit" variant="primary" block loading={busy}>{t('imgbed.share.unlock')}</Button>
      </form>
    </div>
  )
}

function SharedError({ error, retry }: { error: string; retry: () => Promise<void> }): ReactElement {
  return <div className="flex h-full items-center justify-center p-8"><Empty art="search" title={error} action={<Button onClick={() => void retry()}>{t('imgbed.common.retry')}</Button>} /></div>
}

function filePath(id: string): string {
  return id.split('/').map(encodeURIComponent).join('/')
}

function sharedFileUrl(file: PublicFile, key: 'share' | 'album', token: string): string {
  const query = new URLSearchParams({ [key]: token, v: String(file.metadata.UpdatedAt ?? file.metadata.TimeStamp ?? 0) })
  return `/imgbed/file/${filePath(file.name)}?${query.toString()}`
}

export function SharedFilePage({ token }: { token: string }): ReactElement {
  const access = useSharedAccess<FileShareResponse>('/api/imgbed/public/share', token)
  if (access.loading && !access.data) return <div className="flex h-full items-center justify-center"><LoadingBlock label={t('imgbed.common.loading')} /></div>
  if (access.error) return <SharedError error={access.error} retry={access.reload} />
  if (access.data?.passwordRequired) return <PasswordGate onUnlock={access.unlock} />
  const file = access.data?.file
  if (!file) return <SharedError error={t('imgbed.share.not_found')} retry={access.reload} />
  const url = sharedFileUrl(file, 'share', token)
  const expiresAt = access.data?.expiresAt
  const type = file.metadata.FileType ?? ''
  const name = file.name.split('/').pop() ?? file.name
  return (
    <div className="min-h-full bg-[var(--bg-base)] p-3 md:p-6">
      <div className="mx-auto max-w-5xl space-y-4">
        <header className="flex flex-wrap items-center gap-2">
          <Link2 size={16} className="text-[var(--accent)]" aria-hidden="true" />
          <h1 className="min-w-0 flex-1 truncate text-[length:var(--text-16)] font-semibold text-[var(--text-primary)]">{name}</h1>
          <a href={`${url}&download=1`} className="inline-flex min-h-9 items-center gap-1.5 rounded-[var(--r-md)] border border-[var(--border-default)] px-3 text-[length:var(--text-12)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"><Download size={14} />{t('imgbed.library.download')}</a>
        </header>
        <div className="flex min-h-[320px] items-center justify-center overflow-hidden rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-3">
          {type.startsWith('image/') ? <img src={url} alt={name} className="max-h-[75vh] max-w-full object-contain" />
            : type.startsWith('video/') ? <video src={url} controls autoPlay className="max-h-[75vh] w-full" />
              : type.startsWith('audio/') ? <audio src={url} controls autoPlay className="w-full" />
                : <FileText size={36} className="text-[var(--text-quaternary)]" />}
        </div>
        {expiresAt ? <p className="text-center text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('imgbed.share.expires_at', { time: new Date(expiresAt).toLocaleString() })}</p> : null}
      </div>
    </div>
  )
}

export function SharedAlbumPage({ token }: { token: string }): ReactElement {
  const access = useSharedAccess<AlbumShareResponse>('/api/imgbed/public/album', token)
  if (access.loading && !access.data) return <div className="flex h-full items-center justify-center"><LoadingBlock label={t('imgbed.common.loading')} /></div>
  if (access.error) return <SharedError error={access.error} retry={access.reload} />
  if (access.data?.passwordRequired) return <PasswordGate onUnlock={access.unlock} />
  const album = access.data?.album
  const files = access.data?.files ?? []
  const expiresAt = access.data?.expiresAt
  if (!album) return <SharedError error={t('imgbed.share.not_found')} retry={access.reload} />
  const cover = files.find((file) => file.name === album.coverFileId)
  return (
    <div className="min-h-full bg-[var(--bg-base)] p-3 md:p-6">
      <div className="mx-auto max-w-6xl space-y-4">
        <header className="space-y-1">
          <div className="flex items-center gap-2"><Images size={18} className="text-[var(--accent)]" aria-hidden="true" /><h1 className="text-[length:var(--text-18)] font-semibold text-[var(--text-primary)]">{album.name}</h1></div>
          {album.description ? <p className="whitespace-pre-wrap text-[length:var(--text-12)] text-[var(--text-tertiary)]">{album.description}</p> : null}
          <p className="text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">{t('imgbed.album.file_count', { count: album.fileCount })}</p>
        </header>
        {cover ? <div className="flex aspect-[16/6] items-center justify-center overflow-hidden rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-inset)]"><img src={sharedFileUrl(cover, 'album', token)} alt={album.name} className="size-full object-cover" /></div> : null}
        {files.length ? (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
            {files.map((file) => {
              const url = sharedFileUrl(file, 'album', token)
              const type = file.metadata.FileType ?? ''
              const name = file.name.split('/').pop() ?? file.name
              return (
                <a key={file.name} href={url} target="_blank" rel="noreferrer" className="overflow-hidden rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]">
                  <div className="flex aspect-[4/3] items-center justify-center bg-[var(--bg-inset)]">
                    {type.startsWith('image/') && type !== 'image/svg+xml' ? <img src={url} alt="" loading="lazy" className="size-full object-cover" /> : <FileText size={26} className="text-[var(--text-quaternary)]" />}
                  </div>
                  <span className="block truncate px-2 py-2 text-[length:var(--text-11-5)] text-[var(--text-secondary)]">{name}</span>
                </a>
              )
            })}
          </div>
        ) : <Empty art="search" title={t('imgbed.public.empty')} />}
        {expiresAt ? <p className="text-center text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('imgbed.share.expires_at', { time: new Date(expiresAt).toLocaleString() })}</p> : null}
      </div>
    </div>
  )
}
