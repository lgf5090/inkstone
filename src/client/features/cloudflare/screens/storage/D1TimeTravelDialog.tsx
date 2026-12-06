/**
 * D1 time travel: read the current bookmark and restore the database to a bookmark or timestamp.
 *
 * A restore is a destructive write, so it goes through the shared confirm dialog and the server's
 * demo/write checks. The bookmark is shown with a copy control because it is the value a rollback
 * after a mistaken restore needs.
 */
import { useEffect, useState } from 'react'
import { LoadingBlock } from '../../../../components/feedback'
import { Field, Input } from '../../../../components/form'
import { Modal, confirm } from '../../../../components/overlay'
import { Button } from '../../../../components/primitives'
import { t as uiT } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'
import { cfErrorText } from '../../api/client'
import { storageApi } from '../../api/storage'
import { useCfT } from '../../i18n'
import { CopyButton } from '../../components/CopyButton'

export function D1TimeTravelDialog({
  accountId,
  databaseId,
  databaseName,
  onClose,
  onRestored,
}: {
  accountId: string
  databaseId: string
  databaseName: string
  onClose: () => void
  onRestored?: () => void
}) {
  const t = useCfT()
  const toast = useUi((state) => state.toast)
  const [bookmark, setBookmark] = useState('')
  const [target, setTarget] = useState('')
  const [timestamp, setTimestamp] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let cancelled = false
    storageApi.getD1Bookmark(accountId, databaseId)
      .then((body) => { if (!cancelled) setBookmark(body.bookmark) })
      .catch((reason: unknown) => { if (!cancelled) setError(cfErrorText(reason)) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [accountId, databaseId])

  async function restore(): Promise<void> {
    if (busy) return
    const selected = target.trim()
    if (!selected && !timestamp) return
    const iso = timestamp ? new Date(timestamp).toISOString() : ''
    const ok = await confirm({
      title: t('cloudflare.storage.d1_time_travel_restore'),
      description: t('cloudflare.storage.d1_time_travel_confirm', {
        name: databaseName,
        target: selected || iso,
      }),
      confirmLabel: t('cloudflare.storage.d1_time_travel_restore'),
      cancelLabel: uiT('common.cancel'),
      tone: 'danger',
    })
    if (!ok) return
    setBusy(true)
    try {
      const result = await storageApi.restoreD1(accountId, databaseId, {
        ...(selected ? { bookmark: selected } : { timestamp: iso }),
      })
      toast({ title: t('cloudflare.storage.d1_time_travel_restored'), tone: 'success' })
      setBookmark(result.bookmark)
      onRestored?.()
    } catch (reason) {
      toast({ title: uiT('common.action_failed'), description: cfErrorText(reason), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={t('cloudflare.storage.d1_time_travel')}
      width={560}
      dismissible={!busy}
      footer={(
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={busy}>{uiT('common.cancel')}</Button>
          <Button variant="danger" loading={busy} disabled={!target.trim() && !timestamp} onClick={() => void restore()}>
            {t('cloudflare.storage.d1_time_travel_restore')}
          </Button>
        </div>
      )}
    >
      <div className="space-y-3">
        {loading ? <LoadingBlock /> : null}
        {error ? <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{error}</p> : null}
        <Field label={t('cloudflare.storage.d1_current_bookmark')}>
          <div className="flex min-w-0 items-center gap-1">
            <Input readOnly value={bookmark} className="font-mono text-[length:var(--text-11)]" />
            {bookmark ? <CopyButton text={bookmark} size="sm" /> : null}
          </div>
        </Field>
        <Field label={t('cloudflare.storage.d1_target_bookmark')} hint={t('cloudflare.storage.d1_target_bookmark_hint')}>
          <Input value={target} onChange={(event) => setTarget(event.target.value)} className="font-mono text-[length:var(--text-11)]" />
        </Field>
        <Field label={t('cloudflare.storage.d1_target_timestamp')} hint={t('cloudflare.storage.d1_target_timestamp_hint')}>
          <Input type="datetime-local" value={timestamp} onChange={(event) => setTimestamp(event.target.value)} />
        </Field>
      </div>
    </Modal>
  )
}
