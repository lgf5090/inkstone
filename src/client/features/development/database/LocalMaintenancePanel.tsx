import { useCallback, useEffect, useState } from 'react'
import { Loader2, RefreshCw } from 'lucide-react'
import type { SchemaModel } from '@shared/development/database/types'
import { quoteIdent } from '@shared/development/database/sql-utils'
import { t } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import { Button } from '../../../components/primitives'
import { Field, Input } from '../../../components/form'
import type { LocalSqliteStorageInfo, StudioDriver } from './drivers'
import { cleanupLocalSqliteStorage, getLocalSqliteStorageInfo } from './drivers'
import { sqlLiteral } from './export-utils'
import { MaskRulesSection } from './MaskRulesSection'
import { ConnectionVaultSection } from './ConnectionVaultSection'

function formatBytes(size: number): string {
  if (!Number.isFinite(size) || size < 0) return '—'
  if (size < 1024) return `${size} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = size / 1024
  let index = 0
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024
    index += 1
  }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[index]}`
}

function LocalStorageSection() {
  const [info, setInfo] = useState<LocalSqliteStorageInfo | null>(null)
  const [loading, setLoading] = useState(false)
  const [cleaning, setCleaning] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setInfo(await getLocalSqliteStorageInfo())
      setError(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void load() }, [load])

  const clean = async () => {
    setCleaning(true)
    try {
      const result = await cleanupLocalSqliteStorage()
      await load()
      useUi.getState().toast({
        title: t('development.database.local.storage_cleanup_done', {
          count: result.removed,
          size: formatBytes(result.freedBytes),
        }),
        tone: 'success',
      })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setCleaning(false)
    }
  }

  const usageText = info && info.usage !== null && info.quota !== null
    ? t('development.database.local.storage_usage', { used: formatBytes(info.usage), quota: formatBytes(info.quota) })
    : t('development.database.local.storage_unavailable')

  return (
    <section aria-label={t('development.database.local.storage_title')} className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold text-[var(--text-primary)]">{t('development.database.local.storage_title')}</h3>
        <Button variant="ghost" size="sm" onClick={() => void load()} disabled={loading || cleaning}>
          <RefreshCw size={13} className={loading ? 'animate-spin' : undefined} />
          {t('common.retry')}
        </Button>
      </div>
      <p className="text-[var(--text-tertiary)]">{t('development.database.local.storage_privacy_note')}</p>
      <p className="text-[var(--text-secondary)]">{usageText}</p>
      {info && (
        <p className="text-[var(--text-tertiary)]">
          {t('development.database.local.storage_snapshots', { count: info.snapshots, size: formatBytes(info.snapshotBytes) })}
        </p>
      )}
      {info && info.orphanSnapshots > 0 && (
        <p className="text-[var(--warning)]">
          {t('development.database.local.storage_unreferenced', { count: info.orphanSnapshots, size: formatBytes(info.orphanBytes) })}
        </p>
      )}
      {error && <p role="alert" className="text-[var(--danger)]">{error}</p>}
      <Button
        variant="secondary"
        size="sm"
        loading={cleaning}
        disabled={loading || !info || info.orphanSnapshots === 0}
        onClick={() => void clean()}
      >
        {t('development.database.local.storage_cleanup')}
      </Button>
    </section>
  )
}

export interface LocalMaintenancePanelProps {
  driver: StudioDriver
  schema: SchemaModel
  ensureWritable?: () => Promise<boolean>
  onSchemaChanged?: () => void
  onError: (message: string) => void
}

interface AttachedDatabase {
  name: string
  file: string
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/

export function LocalMaintenancePanel({ driver, schema, ensureWritable, onSchemaChanged, onError }: LocalMaintenancePanelProps) {
  const [attached, setAttached] = useState<AttachedDatabase[]>([])
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [ftsName, setFtsName] = useState('')
  const [ftsColumns, setFtsColumns] = useState('')
  const [ftsContent, setFtsContent] = useState('')
  const ftsTables = schema.tables.filter((table) => /\bUSING\s+fts[45]\b/i.test(table.sql))

  const refreshAttached = useCallback(async () => {
    setLoading(true)
    try {
      const result = await driver.query('PRAGMA database_list')
      const nameIndex = result.columns.indexOf('name')
      const fileIndex = result.columns.indexOf('file')
      setAttached(result.rows.map((row) => ({
        name: String(row[nameIndex] ?? ''),
        file: String(row[fileIndex] ?? ''),
      })).filter((entry) => entry.name))
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error))
    } finally {
      setLoading(false)
    }
  }, [driver, onError])

  useEffect(() => { void refreshAttached() }, [refreshAttached])

  const run = async (id: string, operation: () => Promise<void>) => {
    if (busy) return
    setBusy(id)
    try {
      if (ensureWritable && !(await ensureWritable())) return
      await operation()
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(null)
    }
  }

  const createFts = () => {
    const name = ftsName.trim()
    const columns = ftsColumns.split(',').map((column) => column.trim()).filter(Boolean)
    const content = ftsContent.trim()
    if (!IDENTIFIER.test(name) || columns.length === 0 || columns.some((column) => !IDENTIFIER.test(column)) || (content && !IDENTIFIER.test(content))) {
      onError(t('development.database.local.identifier_required'))
      return
    }
    void run('fts', async () => {
      const definition = [...columns.map(quoteIdent), ...(content ? [`content=${sqlLiteral(content)}`] : [])].join(', ')
      await driver.query(`CREATE VIRTUAL TABLE ${quoteIdent(name)} USING fts4(${definition})`, undefined, { confirmProduction: true })
      setFtsName('')
      setFtsColumns('')
      setFtsContent('')
      onSchemaChanged?.()
    })
  }

  const integrityCheck = () => {
    void run('integrity', async () => {
      const result = await driver.query('PRAGMA integrity_check')
      const value = result.rows[0]?.[0]
      useUi.getState().toast({
        title: String(value ?? t('development.database.local.integrity_empty')),
        tone: value === 'ok' ? 'success' : 'warning',
      })
    })
  }

  return (
    <section aria-label={t('development.database.local.maintenance')} className="space-y-3 p-3 text-[length:var(--text-12)]">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold text-[var(--text-primary)]">{t('development.database.local.attached')}</h3>
        <Button variant="ghost" size="sm" onClick={() => void refreshAttached()} disabled={loading}>
          <RefreshCw size={13} className={loading ? 'animate-spin' : undefined} />
          {t('common.retry')}
        </Button>
      </div>
      {attached.length > 0 && (
        <ul className="space-y-1">
          {attached.map((database) => (
            <li key={`${database.name}:${database.file}`} className="flex min-w-0 gap-2 rounded-[var(--r-md)] bg-[var(--bg-inset)] px-2 py-1">
              <span className="font-mono text-[var(--text-secondary)]">{database.name}</span>
              <span className="min-w-0 flex-1 truncate font-mono text-[var(--text-tertiary)]">{database.file || t('development.database.local.memory')}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-2 text-[length:var(--text-11)] leading-relaxed text-[var(--text-tertiary)]">
        {t('development.database.local.attach_unavailable')}
      </p>

      <div className="border-t border-[var(--border-subtle)] pt-3">
        <h3 className="mb-2 font-semibold text-[var(--text-primary)]">{t('development.database.local.fts5')}</h3>
        {ftsTables.length > 0 && (
          <ul className="mb-2 space-y-1">
            {ftsTables.map((table) => (
              <li key={table.name} className="truncate font-mono text-[var(--text-tertiary)]">{table.name}</li>
            ))}
          </ul>
        )}
        <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => { event.preventDefault(); createFts() }}>
          <Field label={t('development.database.local.fts_name')}>
            <Input value={ftsName} onChange={(event) => setFtsName(event.target.value)} aria-label={t('development.database.local.fts_name')} className="h-8 w-40" spellCheck={false} />
          </Field>
          <Field label={t('development.database.local.fts_columns')}>
            <Input value={ftsColumns} onChange={(event) => setFtsColumns(event.target.value)} placeholder={t('development.database.local.fts_columns_placeholder')} aria-label={t('development.database.local.fts_columns')} className="h-8 min-w-48 flex-1" spellCheck={false} />
          </Field>
          <Field label={t('development.database.local.fts_content')}>
            <Input value={ftsContent} onChange={(event) => setFtsContent(event.target.value)} aria-label={t('development.database.local.fts_content')} className="h-8 w-40" spellCheck={false} />
          </Field>
          <Button type="submit" size="sm" loading={busy === 'fts'}>{t('development.database.local.fts_create')}</Button>
        </form>
      </div>

      <div className="flex flex-wrap gap-2 border-t border-[var(--border-subtle)] pt-3">
        <Button variant="secondary" size="sm" loading={busy === 'integrity'} onClick={integrityCheck}>{t('development.database.local.integrity')}</Button>
        <Button variant="secondary" size="sm" loading={busy === 'optimize'} onClick={() => void run('optimize', async () => {
          await driver.query('PRAGMA optimize', undefined, { confirmProduction: true })
          onSchemaChanged?.()
        })}>{t('development.database.local.optimize')}</Button>
      </div>
      {busy && busy !== 'integrity' && <Loader2 size={13} className="animate-spin text-[var(--text-tertiary)]" aria-hidden="true" />}
      <MaskRulesSection />
      <ConnectionVaultSection />
      <LocalStorageSection />
    </section>
  )
}
