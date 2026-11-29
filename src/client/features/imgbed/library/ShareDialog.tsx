import { useEffect, useState, type FormEvent, type ReactElement } from 'react'
import { Copy, ExternalLink, Link2, RefreshCw, Trash2 } from 'lucide-react'
import { Button, IconButton } from '../../../components/primitives'
import { Input } from '../../../components/form'
import { DatePicker } from '../../../components/date-picker'
import { Modal, confirm } from '../../../components/overlay'
import { copyText } from '../../../lib/clipboard'
import { t } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import {
  imgbedCreateAlbumShare,
  imgbedCreateShare,
  imgbedGetAlbum,
  imgbedListShares,
  imgbedRevokeAlbumShare,
  imgbedRevokeShare,
  imgbedRotateAlbumShare,
  imgbedRotateShare,
  type ImgbedShare,
} from '../api'

export interface ShareTarget {
  kind: 'file' | 'album'
  id: string
  name: string
}

export function ShareDialog({ target, open, onClose, onChanged }: {
  target: ShareTarget | null
  open: boolean
  onClose: () => void
  onChanged?: () => void
}): ReactElement {
  const toast = useUi((state) => state.toast)
  const [shares, setShares] = useState<ImgbedShare[]>([])
  const [albumShared, setAlbumShared] = useState(false)
  const [password, setPassword] = useState('')
  const [expires, setExpires] = useState('')
  const [createdUrl, setCreatedUrl] = useState('')
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open || !target) return
    setPassword('')
    setExpires('')
    setCreatedUrl('')
    setError('')
    setLoading(true)
    const load = target.kind === 'file'
      ? imgbedListShares(target.id).then((items) => { setShares(items); setAlbumShared(false) })
      : imgbedGetAlbum(target.id).then(({ album }) => { setShares([]); setAlbumShared(album.hasPublicShare) })
    load.catch((reason: unknown) => setError(reason instanceof Error ? reason.message : t('imgbed.common.error')))
      .finally(() => setLoading(false))
  }, [open, target])

  if (!target) return <Modal open={false} onClose={onClose} title="">{null}</Modal>

  const create = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (password && (password.length < 8 || password.length > 128)) {
      setError(t('imgbed.error.password_length'))
      return
    }
    const expiresAt = expires ? new Date(expires).getTime() : null
    if (expiresAt !== null && (!Number.isFinite(expiresAt) || expiresAt <= Date.now())) {
      setError(t('imgbed.share.expiry_invalid'))
      return
    }
    setBusy(true)
    setError('')
    try {
      const result = target.kind === 'file'
        ? await imgbedCreateShare(target.id, password, expiresAt)
        : await imgbedCreateAlbumShare(target.id, password, expiresAt)
      setCreatedUrl(`${location.origin}${result.url}`)
      setPassword('')
      setExpires('')
      if (target.kind === 'file') setShares(await imgbedListShares(target.id))
      else setAlbumShared(true)
      onChanged?.()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('imgbed.common.error'))
    } finally {
      setBusy(false)
    }
  }

  const revoke = async (id?: string): Promise<void> => {
    const label = target.kind === 'file' ? t('imgbed.share.revoke') : t('imgbed.album.revoke_share')
    if (!await confirm({ title: label, tone: 'danger', confirmLabel: label })) return
    setBusy(true)
    setError('')
    try {
      if (target.kind === 'file' && id) await imgbedRevokeShare(id)
      if (target.kind === 'album') await imgbedRevokeAlbumShare(target.id)
      if (target.kind === 'file') setShares(await imgbedListShares(target.id))
      else setAlbumShared(false)
      setCreatedUrl('')
      onChanged?.()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('imgbed.common.error'))
    } finally {
      setBusy(false)
    }
  }

  const rotate = async (id?: string): Promise<void> => {
    const label = t('imgbed.share.rotate')
    if (!await confirm({ title: label, description: t('imgbed.share.rotate_confirm_desc'), tone: 'danger', confirmLabel: label })) return
    setBusy(true)
    setError('')
    try {
      const result = target.kind === 'file' && id
        ? await imgbedRotateShare(id)
        : target.kind === 'album' ? await imgbedRotateAlbumShare(target.id) : null
      if (!result) throw new Error(t('imgbed.common.error'))
      setCreatedUrl(`${location.origin}${result.url}`)
      if (target.kind === 'file') setShares(await imgbedListShares(target.id))
      else setAlbumShared(true)
      onChanged?.()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('imgbed.common.error'))
    } finally { setBusy(false) }
  }

  const copy = async (): Promise<void> => {
    const ok = await copyText(createdUrl)
    toast({ title: t(ok ? 'imgbed.upload.copied' : 'imgbed.common.error'), tone: ok ? 'success' : 'danger' })
  }

  return (
    <Modal open={open} onClose={onClose} title={t('imgbed.share.title')} description={target.name} width={560}>
      <div className="space-y-3">
        {error ? <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{error}</p> : null}
        {createdUrl ? (
          <div className="space-y-2 rounded-[var(--r-md)] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3">
            <label htmlFor="imgbed-created-share-url" className="text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">{t('imgbed.share.created')}</label>
            <div className="flex items-center gap-2">
              <Input id="imgbed-created-share-url" readOnly value={createdUrl} className="min-w-0 flex-1" />
              <IconButton label={t('imgbed.upload.copy')} onClick={() => void copy()}><Copy size={14} /></IconButton>
              <a href={createdUrl} target="_blank" rel="noreferrer" aria-label={t('imgbed.library.open_new_tab')} className="inline-flex size-9 items-center justify-center rounded-[var(--r-md)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"><ExternalLink size={14} /></a>
            </div>
          </div>
        ) : null}
        <form className="space-y-3" onSubmit={(event) => void create(event)}>
          <label className="block space-y-1">
            <span className="text-[length:var(--text-12)] text-[var(--text-secondary)]">{t('imgbed.share.password')}</span>
            <Input type="password" autoComplete="new-password" minLength={8} maxLength={128} value={password} onChange={(event) => setPassword(event.target.value)} placeholder={t('imgbed.share.password_optional')} />
          </label>
          <label className="block space-y-1">
            <span className="text-[length:var(--text-12)] text-[var(--text-secondary)]">{t('imgbed.share.expires')}</span>
            <DatePicker label={t('imgbed.share.expires')} withTime value={expires} onChange={setExpires} />
          </label>
          <Button type="submit" variant="primary" icon={<Link2 size={13} />} loading={busy}>{t('imgbed.share.create')}</Button>
        </form>
        <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
          <h3 className="text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">{t('imgbed.share.active')}</h3>
          {loading ? <span className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('imgbed.common.loading')}</span> : null}
          {!loading && target.kind === 'file' && shares.map((share) => (
            <div key={share.id} className="flex items-center gap-2 text-[length:var(--text-12)] text-[var(--text-secondary)]">
              <Link2 size={13} aria-hidden="true" />
              <span className="min-w-0 flex-1">{share.hasPassword ? t('imgbed.share.password_set') : t('imgbed.share.no_password')} · {share.expiresAt ? new Date(share.expiresAt).toLocaleString() : t('imgbed.settings.token_never_expires')}</span>
              <IconButton size="sm" label={t('imgbed.share.rotate')} disabled={busy} onClick={() => void rotate(share.id)}><RefreshCw size={13} /></IconButton>
              <IconButton size="sm" label={t('imgbed.share.revoke')} disabled={busy} onClick={() => void revoke(share.id)}><Trash2 size={13} /></IconButton>
            </div>
          ))}
          {!loading && target.kind === 'album' && albumShared ? (
            <div className="flex items-center gap-2 text-[length:var(--text-12)] text-[var(--text-secondary)]">
              <Link2 size={13} aria-hidden="true" />
              <span className="min-w-0 flex-1">{t('imgbed.share.active')}</span>
              <IconButton size="sm" label={t('imgbed.share.rotate')} disabled={busy} onClick={() => void rotate()}><RefreshCw size={13} /></IconButton>
              <IconButton size="sm" label={t('imgbed.album.revoke_share')} disabled={busy} onClick={() => void revoke()}><Trash2 size={13} /></IconButton>
            </div>
          ) : null}
          {!loading && ((target.kind === 'file' && !shares.length) || (target.kind === 'album' && !albumShared)) ? (
            <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('imgbed.share.empty')}</p>
          ) : null}
        </div>
      </div>
    </Modal>
  )
}
