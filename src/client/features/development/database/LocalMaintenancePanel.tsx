import { useCallback, useEffect, useState } from 'react'
import { Loader2, RefreshCw } from 'lucide-react'
import type { SchemaModel } from '@shared/development/database/types'
import { quoteIdent } from '@shared/development/database/sql-utils'
import { t } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import { Button } from '../../../components/primitives'
import { Field, Input } from '../../../components/form'
import type { StudioDriver } from './drivers'
import { sqlLiteral } from './export-utils'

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
  const [attachPath, setAttachPath] = useState('')
  const [attachAlias, setAttachAlias] = useState('')
  const [ftsName, setFtsName] = useState('')
  const [ftsColumns, setFtsColumns] = useState('')
  const [ftsContent, setFtsContent] = useState('')
  const ftsTables = schema.tables.filter((table) => /\bUSING\s+fts5\b/i.test(table.sql))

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

  const attach = () => {
    const path = attachPath.trim()
    const alias = attachAlias.trim()
    if (!path) {
      onError(t('development.database.local.attach_path_required'))
      return
    }
    if (!IDENTIFIER.test(alias)) {
      onError(t('development.database.local.identifier_required'))
      return
    }
    void run('attach', async () => {
      await driver.query(`ATTACH DATABASE ? AS ${quoteIdent(alias)}`, [path], { confirmProduction: true })
      setAttachPath('')
      setAttachAlias('')
      await refreshAttached()
    })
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
      await driver.query(`CREATE VIRTUAL TABLE ${quoteIdent(name)} USING fts5(${definition})`, undefined, { confirmProduction: true })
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
      <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => { event.preventDefault(); attach() }}>
        <Field label={t('development.database.local.attach_path')}>
          <Input value={attachPath} onChange={(event) => setAttachPath(event.target.value)} aria-label={t('development.database.local.attach_path')} className="h-8 min-w-48 flex-1" />
        </Field>
        <Field label={t('development.database.local.attach_alias')}>
          <Input value={attachAlias} onChange={(event) => setAttachAlias(event.target.value)} aria-label={t('development.database.local.attach_alias')} className="h-8 w-32" spellCheck={false} />
        </Field>
        <Button type="submit" size="sm" loading={busy === 'attach'}>{t('development.database.local.attach_action')}</Button>
      </form>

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
    </section>
  )
}
