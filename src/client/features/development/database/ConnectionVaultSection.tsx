import { useRef, useState } from 'react'
import { Download, Upload } from 'lucide-react'
import { t } from '../../../lib/i18n'
import { Button } from '../../../components/primitives'
import { Input } from '../../../components/form'
import { downloadTextFile } from './export-utils'
import { readConnectionMetadata, writeConnectionMetadata } from './connection-metadata'
import { decryptVault, encryptVault } from './connection-vault'

export function ConnectionVaultSection() {
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState<'export' | 'import' | null>(null)
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const exportVault = async () => {
    setMessage(null)
    if (password.length < 8) {
      setMessage({ tone: 'error', text: t('development.database.vault.weak_password') })
      return
    }
    setBusy('export')
    try {
      const serialized = await encryptVault(readConnectionMetadata(), password)
      downloadTextFile('inkstone-connections.inkstone-vault.json', serialized, 'application/json')
      setMessage({ tone: 'ok', text: t('development.database.vault.exported') })
    } catch {
      setMessage({ tone: 'error', text: t('development.database.vault.export_failed') })
    } finally {
      setBusy(null)
    }
  }

  const importVault = async (file: File | undefined) => {
    if (!file) return
    setMessage(null)
    if (password.length < 8) {
      setMessage({ tone: 'error', text: t('development.database.vault.weak_password') })
      return
    }
    setBusy('import')
    try {
      const payload = await decryptVault(await file.text(), password)
      writeConnectionMetadata(payload.metadata)
      setMessage({ tone: 'ok', text: t('development.database.vault.imported', { count: Object.keys(payload.metadata).length }) })
    } catch {
      setMessage({ tone: 'error', text: t('development.database.vault.import_failed') })
    } finally {
      setBusy(null)
      if (inputRef.current) inputRef.current.value = ''
    }
  }

  return (
    <section aria-label={t('development.database.vault.title')} className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
      <h3 className="font-semibold text-[var(--text-primary)]">{t('development.database.vault.title')}</h3>
      <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.vault.hint')}</p>
      <div className="flex flex-wrap items-end gap-2">
        <Input
          type="password"
          aria-label={t('development.database.vault.password')}
          placeholder={t('development.database.vault.password')}
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          className="h-8 min-w-44 flex-1 text-[length:var(--text-11)]"
        />
        <Button variant="secondary" size="sm" loading={busy === 'export'} onClick={() => void exportVault()}>
          <Download size={13} />
          {t('development.database.vault.export')}
        </Button>
        <Button variant="secondary" size="sm" loading={busy === 'import'} onClick={() => inputRef.current?.click()}>
          <Upload size={13} />
          {t('development.database.vault.import')}
        </Button>
        <input ref={inputRef} type="file" accept=".json" className="hidden" onChange={(event) => void importVault(event.target.files?.[0])} />
      </div>
      {message && <p role={message.tone === 'error' ? 'alert' : 'status'} className={message.tone === 'error' ? 'text-[length:var(--text-11)] text-[var(--danger)]' : 'text-[length:var(--text-11)] text-[var(--success)]'}>{message.text}</p>}
    </section>
  )
}