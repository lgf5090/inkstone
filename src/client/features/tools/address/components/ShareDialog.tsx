import { useEffect, useState } from 'react'
import type { AddressShare } from '@shared/tools/address/types'
import { ADDRESS_SHARE_EXPIRY_DAYS } from '@shared/tools/address/constants'
import { Button } from '../../../../components/primitives'
import { Input } from '../../../../components/form'
import { SelectMenu } from '../../../../components/select-menu'
import { Modal } from '../../../../components/overlay'
import { CopyButton } from '../../../../components/copy-button'
import { QRCodeSVG } from 'qrcode.react'
import { copyText } from '../../../../lib/clipboard'
import { getLocale, t } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'
import { addressApi } from '../api'
import { formatDateTime } from '../lib'

export function ShareDialog({
  open,
  recordId,
  defaultExpiryDays,
  onClose,
}: {
  open: boolean
  recordId: string | null
  defaultExpiryDays: number
  onClose: () => void
}) {
  const [expiryDays, setExpiryDays] = useState<1 | 7 | 30>(
    ADDRESS_SHARE_EXPIRY_DAYS.includes(defaultExpiryDays as 1 | 7 | 30)
      ? (defaultExpiryDays as 1 | 7 | 30)
      : 7,
  )
  const [shares, setShares] = useState<AddressShare[]>([])
  const [link, setLink] = useState('')
  const [loading, setLoading] = useState(false)
  const [creating, setCreating] = useState(false)
  const [revoking, setRevoking] = useState<string | null>(null)
  const [error, setError] = useState(false)

  useEffect(() => {
    setExpiryDays(
      ADDRESS_SHARE_EXPIRY_DAYS.includes(defaultExpiryDays as 1 | 7 | 30)
        ? (defaultExpiryDays as 1 | 7 | 30)
        : 7,
    )
  }, [defaultExpiryDays])

  useEffect(() => {
    if (!open) return
    setLink('')
    setError(false)
    if (!recordId) {
      setShares([])
      return
    }
    let cancelled = false
    setLoading(true)
    addressApi
      .listShares(recordId)
      .then((items) => {
        if (!cancelled) setShares(items)
      })
      .catch(() => {
        if (!cancelled) setError(true)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [open, recordId])

  const refresh = async () => {
    if (!recordId) return
    try {
      setShares(await addressApi.listShares(recordId))
    } catch {
      setError(true)
    }
  }

  const create = async () => {
    if (!recordId) return
    setCreating(true)
    setError(false)
    try {
      const created = await addressApi.createShare(recordId, expiryDays)
      const absolute = `${window.location.origin}${created.url}`
      setLink(absolute)
      const copied = await copyText(absolute)
      useUi.getState().toast({
        title: copied ? t('tools.address.toast.share_created') : t('tools.address.toast.copy_failed'),
        tone: copied ? 'success' : 'danger',
      })
      await refresh()
    } catch {
      setError(true)
    } finally {
      setCreating(false)
    }
  }

  const revoke = async (token: string) => {
    setRevoking(token)
    setError(false)
    try {
      await addressApi.revokeShare(token)
      useUi.getState().toast({ title: t('tools.address.toast.share_revoked'), tone: 'success' })
      await refresh()
    } catch {
      setError(true)
    } finally {
      setRevoking(null)
    }
  }

  const active = shares.filter((share) => !share.revokedAt && share.expiresAt > Date.now())

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('tools.address.share.title')}
      description={t('tools.address.share.desc')}
      width={560}
      footer={
        <Button variant="secondary" onClick={onClose}>
          {t('tools.address.record.cancel')}
        </Button>
      }
    >
      <div className="space-y-4">
        <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
          {t('tools.address.share.hint')}
        </p>

        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-[160px] flex-1">
            <span className="mb-1 block text-[length:var(--text-12)] text-[var(--text-secondary)]">
              {t('tools.address.share.expiry')}
            </span>
            <SelectMenu<'1' | '7' | '30'>
              label={t('tools.address.share.expiry')}
              value={String(expiryDays) as '1' | '7' | '30'}
              options={ADDRESS_SHARE_EXPIRY_DAYS.map((days) => ({
                value: String(days) as '1' | '7' | '30',
                label: t('tools.address.share.expiry_days', { days }),
              }))}
              onChange={(value) => setExpiryDays(Number(value) as 1 | 7 | 30)}
              disabled={loading || creating || revoking !== null}
            />
          </div>
          <Button
            variant="primary"
            onClick={() => void create()}
            loading={creating}
            disabled={!recordId || loading || revoking !== null}
          >
            {t('tools.address.share.create')}
          </Button>
        </div>

        {link && (
          <div className="space-y-3">
            <div className="flex items-end gap-2">
              <div className="min-w-0 flex-1">
                <span className="mb-1 block text-[length:var(--text-12)] text-[var(--text-secondary)]">
                  {t('tools.address.share.created')}
                </span>
                <Input value={link} readOnly aria-label={t('tools.address.share.copy')} />
              </div>
              <CopyButton text={link} label={t('tools.address.share.copy')} />
            </div>
            <div
              role="img"
              aria-label={t('tools.address.share.qr_label')}
              className="inline-flex rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-white p-2"
            >
              <QRCodeSVG value={link} size={112} marginSize={2} />
            </div>
          </div>
        )}

        {error && (
          <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">
            {t('tools.address.share.failed')}
          </p>
        )}

        <div className="space-y-2">
          <h3 className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
            {t('tools.address.share.title')}
          </h3>
          {active.length === 0 ? (
            <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
              {t('tools.address.share.empty')}
            </p>
          ) : (
            <ul className="space-y-1.5">
              {active.map((share) => (
                <li
                  key={share.token}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--r-sm)] border border-[var(--border-subtle)] px-2.5 py-2"
                >
                  <span className="text-[length:var(--text-12)] text-[var(--text-secondary)]">
                    {formatDateTime(share.createdAt, getLocale())} ·{' '}
                    {t('tools.address.share.expiry_days', {
                      days: Math.max(1, Math.ceil((share.expiresAt - Date.now()) / 86_400_000)),
                    })}
                  </span>
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={() => void revoke(share.token)}
                    loading={revoking === share.token}
                    disabled={creating || (revoking !== null && revoking !== share.token)}
                  >
                    {t('tools.address.share.revoke')}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </Modal>
  )
}
