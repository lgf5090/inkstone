import { useRef, useState } from 'react'
import { FileUp } from 'lucide-react'
import { t } from '../../../lib/i18n'
import { Button } from '../../../components/primitives'
import { Modal } from '../../../components/overlay'
import type { DatabaseConnectionView } from '@shared/development/database/types'
import { createConnection, describeError } from './api'
import { parseConnectionExport, type ImportedConnection } from './connection-import'

export function ConnectionImportDialog({ onSaved, onError }: {
  onSaved: (connection: DatabaseConnectionView) => void
  onError: (message: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [entries, setEntries] = useState<ImportedConnection[]>([])
  const [invalid, setInvalid] = useState(false)
  const [busy, setBusy] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const supported = entries.filter((entry) => entry.kind === 'turso')

  const choose = async (file: File | undefined) => {
    if (!file) return
    setInvalid(false)
    setEntries([])
    try {
      const content = await file.text()
      const parsed = parseConnectionExport(content)
      setEntries(parsed.entries)
      setInvalid(parsed.entries.length === 0)
    } catch (cause) {
      setInvalid(true)
      onError(describeError(cause))
    }
  }

  const runImport = async () => {
    if (supported.length === 0) return
    setBusy(true)
    for (const entry of supported) {
      try {
        const created = await createConnection({ type: 'turso', name: entry.name.slice(0, 80), tursoUrl: entry.url, secret: entry.token })
        onSaved(created)
      } catch (cause) {
        onError(describeError(cause))
      }
    }
    setBusy(false)
    setOpen(false)
    setEntries([])
  }

  return (
    <>
      <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
        <FileUp size={13} />
        {t('development.database.import_conn.open')}
      </Button>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title={t('development.database.import_conn.title')}
        description={t('development.database.import_conn.description')}
        width={560}
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>{t('development.database.common.cancel')}</Button>
            <Button size="sm" loading={busy} disabled={supported.length === 0} onClick={() => void runImport()}>
              {t('development.database.import_conn.import_count', { count: supported.length })}
            </Button>
          </>
        }
      >
        <input
          ref={inputRef}
          type="file"
          accept=".json,.xml,.ncx"
          className="hidden"
          onChange={(event) => void choose(event.target.files?.[0])}
        />
        <Button variant="secondary" size="sm" onClick={() => inputRef.current?.click()}>
          <FileUp size={13} />
          {t('development.database.import_conn.choose_file')}
        </Button>
        {invalid && <p role="alert" className="mt-2 text-[length:var(--text-11)] text-[var(--danger)]">{t('development.database.import_conn.invalid')}</p>}
        {entries.length > 0 && (
          <ul className="mt-3 max-h-64 space-y-1 overflow-auto">
            {entries.map((entry, index) => (
              <li key={`${entry.name}:${index}`} className="flex items-center gap-2 rounded-[var(--r-md)] bg-[var(--bg-inset)] px-2 py-1.5 text-[length:var(--text-11)]">
                <span className="min-w-0 flex-1 truncate font-medium text-[var(--text-primary)]">{entry.name}</span>
                <span className="shrink-0 text-[var(--text-tertiary)]">{entry.driver || t('development.database.import_conn.unknown_driver')}</span>
                <span className={entry.kind === 'turso' ? 'shrink-0 text-[var(--success)]' : 'shrink-0 text-[var(--warning)]'}>
                  {entry.kind === 'turso'
                    ? t('development.database.import_conn.supported')
                    : t(`development.database.import_conn.reason_${entry.reason ?? 'unsupported_driver'}`)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Modal>
    </>
  )
}