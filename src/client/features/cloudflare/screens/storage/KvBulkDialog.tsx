/**
 * KV bulk import: a JSON array of `{ key, value, expiration?, expiration_ttl?, metadata? }`.
 *
 * The JSON is validated here for shape and by the server for key/size rules; a failed batch reports
 * which keys Cloudflare rejected instead of a single opaque failure.
 */
import { useState } from 'react'
import { Field, Textarea } from '../../../../components/form'
import { Modal } from '../../../../components/overlay'
import { Button } from '../../../../components/primitives'
import { t as uiT } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'
import { cfErrorText } from '../../api/client'
import { storageApi, type KvBulkEntry } from '../../api/storage'
import { useCfT } from '../../i18n'

const PLACEHOLDER = `[
  { "key": "greeting", "value": "hello" },
  { "key": "session:1", "value": "{}", "expiration_ttl": 3600 }
]`

export function KvBulkDialog({
  accountId,
  namespaceId,
  namespaceTitle,
  onClose,
  onImported,
}: {
  accountId: string
  namespaceId: string
  namespaceTitle: string
  onClose: () => void
  onImported?: () => void
}) {
  const t = useCfT()
  const toast = useUi((state) => state.toast)
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  function parse(): KvBulkEntry[] | null {
    let value: unknown
    try {
      value = JSON.parse(text) as unknown
    } catch {
      setError(t('cloudflare.storage.kv_bulk_invalid_json'))
      return null
    }
    if (!Array.isArray(value) || value.length === 0) {
      setError(t('cloudflare.storage.kv_bulk_invalid_shape'))
      return null
    }
    const entries: KvBulkEntry[] = []
    for (const item of value) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        setError(t('cloudflare.storage.kv_bulk_invalid_shape'))
        return null
      }
      const row = item as Record<string, unknown>
      if (typeof row.key !== 'string' || !row.key || typeof row.value !== 'string') {
        setError(t('cloudflare.storage.kv_bulk_invalid_shape'))
        return null
      }
      entries.push({
        key: row.key,
        value: row.value,
        ...(typeof row.expiration === 'number' ? { expiration: row.expiration } : {}),
        ...(typeof row.expiration_ttl === 'number' ? { expiration_ttl: row.expiration_ttl } : {}),
        ...(row.metadata !== undefined ? { metadata: row.metadata } : {}),
        ...(row.base64 === true ? { base64: true } : {}),
      })
    }
    return entries
  }

  async function submit(): Promise<void> {
    if (busy) return
    const entries = parse()
    if (!entries) return
    setBusy(true)
    setError('')
    try {
      const result = await storageApi.bulkPutKvValues(accountId, namespaceId, entries)
      toast({
        title: result.unsuccessful.length > 0
          ? t('cloudflare.storage.kv_bulk_partial', { successful: result.successful, failed: result.unsuccessful.length })
          : t('cloudflare.storage.kv_bulk_done', { count: result.successful }),
        tone: result.unsuccessful.length > 0 ? 'warning' : 'success',
      })
      onImported?.()
      onClose()
    } catch (reason) {
      setError(cfErrorText(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={t('cloudflare.storage.kv_bulk_title', { name: namespaceTitle })}
      width={680}
      dismissible={!busy}
      footer={(
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={busy}>{uiT('common.cancel')}</Button>
          <Button variant="primary" loading={busy} disabled={!text.trim()} onClick={() => void submit()}>
            {t('cloudflare.storage.kv_bulk_submit')}
          </Button>
        </div>
      )}
    >
      <div className="space-y-3">
        <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('cloudflare.storage.kv_bulk_hint')}</p>
        <Field label={t('cloudflare.storage.kv_bulk_entries')}>
          <Textarea
            value={text}
            rows={14}
            className="font-mono text-[length:var(--text-11)]"
            placeholder={PLACEHOLDER}
            onChange={(event) => setText(event.target.value)}
          />
        </Field>
        {error ? <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{error}</p> : null}
      </div>
    </Modal>
  )
}
