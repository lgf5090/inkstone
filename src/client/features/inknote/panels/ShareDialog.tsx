import { useCallback, useEffect, useState } from 'react'
import { Copy, Link2, Trash2 } from 'lucide-react'
import type { InknoteShare } from '@shared/inknote/types'
import { Button, IconButton } from '../../../components/primitives'
import { Select } from '../../../components/form'
import { Modal, confirm, Tooltip } from '../../../components/overlay'
import { t } from '../../../lib/i18n'
import { copyText } from '../../../lib/clipboard'
import { useUi } from '../../../store/ui'
import { inknoteApi } from '../api'

export function ShareDialog({ open, onClose, noteId }: { open: boolean; onClose: () => void; noteId: string }) {
  const toast = useUi((state) => state.toast)
  const [shares, setShares] = useState<InknoteShare[]>([])
  const [role, setRole] = useState<InknoteShare['role']>('view')
  const [createdUrl, setCreatedUrl] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setShares((await inknoteApi.shares(noteId)).shares)
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : String(error), tone: 'danger' })
    } finally {
      setLoading(false)
    }
  }, [noteId, toast])

  useEffect(() => {
    if (!open) return
    setCreatedUrl(null)
    void load()
  }, [open, load])

  const create = async () => {
    setBusy(true)
    try {
      const share = await inknoteApi.createShare(noteId, role)
      setCreatedUrl(share.url ? new URL(share.url, window.location.origin).toString() : null)
      await load()
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : String(error), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  const revoke = async (share: InknoteShare) => {
    if (!await confirm({
      title: t('inknote.share.revoke'),
      description: t('inknote.share.revoke_confirm'),
      confirmLabel: t('inknote.share.revoke'),
      tone: 'danger',
    })) return
    setBusy(true)
    try {
      await inknoteApi.revokeShare(noteId, share.id)
      if (createdUrl) setCreatedUrl(null)
      await load()
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : String(error), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  const copy = async () => {
    if (!createdUrl) return
    const copied = await copyText(createdUrl)
    toast({ title: t(copied ? 'inknote.share.copied' : 'inknote.share.copy_failed'), tone: copied ? 'success' : 'danger' })
  }

  return (
    <Modal open={open} onClose={onClose} title={t('inknote.share.manage')} width={560}>
      <div className="space-y-3">
        <div className="flex items-end gap-2">
          <label className="min-w-0 flex-1 text-[length:var(--text-12)] text-[var(--text-secondary)]">
            {t('inknote.share.role')}
            <Select value={role} onChange={(event) => setRole(event.target.value as InknoteShare['role'])} className="mt-1 w-full" aria-label={t('inknote.share.role')}>
              <option value="view">{t('inknote.share.view')}</option>
              <option value="edit">{t('inknote.share.edit')}</option>
            </Select>
          </label>
          <Button size="sm" icon={<Link2 size={13}/>} onClick={() => void create()} disabled={busy || loading}>{t('inknote.share.create')}</Button>
        </div>
        {createdUrl && (
          <div className="flex items-center gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-2">
            <span className="min-w-0 flex-1 truncate text-[length:var(--text-11)]">{createdUrl}</span>
            <Tooltip label={t('inknote.share.copy')}><IconButton label={t('inknote.share.copy')} size="sm" onClick={() => void copy()}><Copy size={13}/></IconButton></Tooltip>
          </div>
        )}
        {loading ? <p className="py-6 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('inknote.share.loading')}</p> : shares.length === 0 ? (
          <p className="py-6 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('inknote.share.empty')}</p>
        ) : (
          <div className="max-h-[50vh] space-y-2 overflow-y-auto">
            {shares.map((share) => (
              <div key={share.id} className="flex items-center gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] p-2">
                <div className="min-w-0 flex-1">
                  <p className="text-[length:var(--text-12)] font-medium">{t(share.role === 'edit' ? 'inknote.share.edit' : 'inknote.share.view')}</p>
                  <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{new Date(share.createdAt * 1000).toLocaleString()}</p>
                </div>
                <Tooltip label={t('inknote.share.revoke')}><IconButton label={t('inknote.share.revoke')} size="sm" onClick={() => void revoke(share)} disabled={busy}><Trash2 size={13}/></IconButton></Tooltip>
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  )
}
