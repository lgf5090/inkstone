import { useEffect, useState } from 'react'
import type { AddressShare } from '@shared/tools/address/types'
import { ADDRESS_SHARE_EXPIRY_DAYS } from '@shared/tools/address/constants'
import { Button } from '../../../../components/primitives'
import { Input } from '../../../../components/form'
import { SelectMenu } from '../../../../components/select-menu'
import { Modal } from '../../../../components/overlay'
import { CopyButton } from '../../../../components/copy-button'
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
  const [error, setError] = useState(false)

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
    setLoading(true)
    setError(false)
    try {
      const created = await addressApi.createShare(recordId, expiryDays)
      const absolute = `${window.location.origin}${created.url}`
      setLink(absolute)
      await copyText(absolute)
      useUi.getState().toast({ title: t('tools.address.toast.share_created'), tone: 'success' })
      await refresh()
    } catch {
      setError(true)
    } finally {
      setLoading(false)
    }
  }

  const revoke = async (token: string) => {
    setLoading(true)
    try {
      await addressApi.revokeShare(token)
      useUi.getState().toast({ title: t('tools.address.toast.share_revoked'), tone: 'success' })
      await refresh()
    } catch {
      setError(true)
    } finally {
      setLoading(false)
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
              disabled={loading}
            />
          </div>
          <Button variant="primary" onClick={() => void create()} loading={loading} disabled={!recordId}>
            {t('tools.address.share.create')}
          </Button>
        </div>

        {link && (
          <div className="flex items-end gap-2">
            <div className="min-w-0 flex-1">
              <span className="mb-1 block text-[length:var(--text-12)] text-[var(--text-secondary)]">
                {t('tools.address.share.created')}
              </span>
              <Input value={link} readOnly aria-label={t('tools.address.share.copy')} />
            </div>
            <CopyButton text={link} label={t('tools.address.share.copy')} />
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
                  <Button size="sm" variant="danger" onClick={() => void revoke(share.token)} loading={loading}>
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
