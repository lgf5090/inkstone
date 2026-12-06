/**
 * D1 export: starts a polling export and follows it until Cloudflare returns a signed download URL.
 *
 * The loop is bounded; a task that never completes shows the last status instead of holding the
 * dialog open forever. Closing the dialog stops the loop at the next tick.
 */
import { useEffect, useRef, useState } from 'react'
import { Field, Input, Switch } from '../../../../components/form'
import { Modal } from '../../../../components/overlay'
import { Button } from '../../../../components/primitives'
import { t as uiT } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'
import { cfErrorText } from '../../api/client'
import { storageApi, type D1ExportState } from '../../api/storage'
import { useCfT } from '../../i18n'
import { CopyButton } from '../../components/CopyButton'

const POLL_INTERVAL_MS = 2_000
const MAX_POLLS = 30

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => { window.setTimeout(resolve, ms) })
}

export function D1ExportDialog({
  accountId,
  databaseId,
  databaseName,
  onClose,
}: {
  accountId: string
  databaseId: string
  databaseName: string
  onClose: () => void
}) {
  const t = useCfT()
  const toast = useUi((state) => state.toast)
  const [tableFilter, setTableFilter] = useState('')
  const [noData, setNoData] = useState(false)
  const [noSchema, setNoSchema] = useState(false)
  const [state, setState] = useState<D1ExportState | null>(null)
  const [running, setRunning] = useState(false)
  const [error, setError] = useState('')
  const active = useRef(true)

  useEffect(() => () => { active.current = false }, [])

  async function start(): Promise<void> {
    if (running) return
    setRunning(true)
    setError('')
    try {
      const tables = tableFilter.split(',').map((name) => name.trim()).filter(Boolean)
      let current = await storageApi.exportD1(accountId, databaseId, {
        noData,
        noSchema,
        ...(tables.length > 0 ? { tables } : {}),
      })
      setState(current)
      let attempts = 0
      while (active.current && current.status !== 'complete' && current.status !== 'error' && current.bookmark && attempts < MAX_POLLS) {
        attempts += 1
        await delay(POLL_INTERVAL_MS)
        if (!active.current) return
        current = await storageApi.exportD1(accountId, databaseId, { currentBookmark: current.bookmark })
        setState(current)
      }
      if (current.status === 'complete') {
        toast({ title: t('cloudflare.storage.d1_export_done'), tone: 'success' })
      } else if (current.status === 'error') {
        setError(current.error || t('cloudflare.storage.d1_export_failed'))
      } else {
        setError(t('cloudflare.storage.d1_export_timeout'))
      }
    } catch (reason) {
      setError(cfErrorText(reason))
    } finally {
      if (active.current) setRunning(false)
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={t('cloudflare.storage.d1_export', { name: databaseName })}
      width={600}
      dismissible={!running}
      footer={(
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={running}>{uiT('common.close')}</Button>
          <Button variant="primary" loading={running} onClick={() => void start()}>
            {state?.status === 'complete' ? t('cloudflare.storage.d1_export_again') : t('cloudflare.storage.d1_export_start')}
          </Button>
        </div>
      )}
    >
      <div className="space-y-3">
        <Field label={t('cloudflare.storage.d1_export_tables')} hint={t('cloudflare.storage.d1_export_tables_hint')}>
          <Input value={tableFilter} onChange={(event) => setTableFilter(event.target.value)} placeholder={t('cloudflare.storage.d1_export_tables_placeholder')} disabled={running} />
        </Field>
        <div className="flex flex-wrap gap-4">
          <div className="flex items-center gap-2">
            <Switch checked={noData} onChange={setNoData} label={t('cloudflare.storage.d1_export_no_data')} disabled={running} />
            <span className="text-[length:var(--text-12)] text-[var(--text-secondary)]">{t('cloudflare.storage.d1_export_no_data')}</span>
          </div>
          <div className="flex items-center gap-2">
            <Switch checked={noSchema} onChange={setNoSchema} label={t('cloudflare.storage.d1_export_no_schema')} disabled={running} />
            <span className="text-[length:var(--text-12)] text-[var(--text-secondary)]">{t('cloudflare.storage.d1_export_no_schema')}</span>
          </div>
        </div>
        {state ? (
          <div className="space-y-1 rounded-[var(--r-md)] border border-[var(--border-subtle)] p-3 text-[length:var(--text-12)]">
            <p className="text-[var(--text-secondary)]">{t('cloudflare.storage.d1_export_status')}: {state.status || '—'}</p>
            {state.messages.map((message, index) => (
              <p key={`${message}-${index}`} className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{message}</p>
            ))}
            {state.signedUrl ? (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <span className="min-w-0 truncate font-mono text-[length:var(--text-11)]">{state.filename || 'export.sql'}</span>
                <a
                  href={state.signedUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-[var(--accent)] hover:underline"
                >
                  {t('cloudflare.storage.d1_export_download')}
                </a>
                <CopyButton text={state.signedUrl} size="sm" />
              </div>
            ) : null}
          </div>
        ) : null}
        {error ? <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{error}</p> : null}
      </div>
    </Modal>
  )
}
