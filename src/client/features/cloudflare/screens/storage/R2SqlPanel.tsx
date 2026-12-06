/**
 * R2 SQL and the R2 Data Catalog.
 *
 * The catalog is an R2 bucket that holds Apache Iceberg metadata. This panel reads it as three
 * columns — catalogs, namespaces, tables — and lets a table name be sent to the SQL box. Queries go
 * through the worker's proxy because the R2 SQL host is not the Cloudflare API host and asks for the
 * account's token.
 *
 * The result table is built from whatever rows the API returned. When the body is an unfamiliar
 * shape the raw JSON is shown instead, so a reader never sees an empty panel after a successful call.
 */
import { useCallback, useEffect, useState } from 'react'
import { Loader2, Play, RefreshCw } from 'lucide-react'
import type { CloudflareAccount } from '@shared/cloudflare/model'
import { Empty } from '../../../../components/feedback'
import { Button, IconButton } from '../../../../components/primitives'
import { Input, Textarea } from '../../../../components/form'
import { t as uiT } from '../../../../lib/i18n'
import { cn } from '../../../../lib/cn'
import { useUi } from '../../../../store/ui'
import { cfErrorText } from '../../api/client'
import {
  storageApi,
  type R2CatalogInfo,
  type R2CatalogNamespace,
  type R2CatalogTable,
  type R2SqlResult,
} from '../../api/storage'
import { Table, TableScroll, TBody, Td, Th, THead, Tr } from '../../components/Table'
import { useCfT } from '../../i18n'
import { StorageError } from './StorageError'

function namespaceLabel(namespace: string[]): string {
  return namespace.join('.')
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) return '—'
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

export function R2SqlPanel({ account }: { account: CloudflareAccount }) {
  const t = useCfT()
  const toast = useUi((state) => state.toast)

  const [catalogs, setCatalogs] = useState<R2CatalogInfo[]>([])
  const [catalogLoading, setCatalogLoading] = useState(true)
  const [catalogError, setCatalogError] = useState<string | null>(null)
  const [bucket, setBucket] = useState('')

  const [namespaces, setNamespaces] = useState<R2CatalogNamespace[]>([])
  const [namespaceLoading, setNamespaceLoading] = useState(false)
  const [namespaceError, setNamespaceError] = useState<string | null>(null)
  const [namespace, setNamespace] = useState<string[] | null>(null)

  const [tables, setTables] = useState<R2CatalogTable[]>([])
  const [tableLoading, setTableLoading] = useState(false)
  const [tableError, setTableError] = useState<string | null>(null)

  const [warehouse, setWarehouse] = useState('')
  const [query, setQuery] = useState('SHOW TABLES')
  const [result, setResult] = useState<R2SqlResult | null>(null)
  const [querying, setQuerying] = useState(false)
  const [queryError, setQueryError] = useState<string | null>(null)

  const loadCatalogs = useCallback(async () => {
    setCatalogLoading(true)
    setCatalogError(null)
    try {
      const data = await storageApi.listR2Catalogs(account.id)
      setCatalogs(data.catalogs)
      setBucket((current) => (
        current && data.catalogs.some((catalog) => catalog.bucket === current)
          ? current
          : data.catalogs[0]?.bucket ?? ''
      ))
    } catch (reason) {
      setCatalogError(cfErrorText(reason))
      setCatalogs([])
      setBucket('')
    } finally {
      setCatalogLoading(false)
    }
  }, [account.id])

  useEffect(() => {
    void loadCatalogs()
  }, [loadCatalogs])

  useEffect(() => {
    if (!bucket) {
      setNamespaces([])
      setNamespace(null)
      return
    }
    setWarehouse(bucket)
    setNamespace(null)
    setTables([])
    let cancelled = false
    setNamespaceLoading(true)
    setNamespaceError(null)
    void storageApi.listR2CatalogNamespaces(account.id, bucket)
      .then((data) => {
        if (cancelled) return
        setNamespaces(data.namespaces)
      })
      .catch((reason: unknown) => {
        if (cancelled) return
        setNamespaceError(cfErrorText(reason))
        setNamespaces([])
      })
      .finally(() => {
        if (!cancelled) setNamespaceLoading(false)
      })
    return () => { cancelled = true }
  }, [account.id, bucket])

  useEffect(() => {
    if (!bucket || !namespace) {
      setTables([])
      return
    }
    let cancelled = false
    setTableLoading(true)
    setTableError(null)
    void storageApi.listR2CatalogTables(account.id, bucket, namespace)
      .then((data) => {
        if (cancelled) return
        setTables(data.tables)
      })
      .catch((reason: unknown) => {
        if (cancelled) return
        setTableError(cfErrorText(reason))
        setTables([])
      })
      .finally(() => {
        if (!cancelled) setTableLoading(false)
      })
    return () => { cancelled = true }
  }, [account.id, bucket, namespace])

  function fillQueryFromTable(table: R2CatalogTable): void {
    setQuery(`SELECT * FROM ${namespaceLabel(table.namespace)}.${table.name} LIMIT 100`)
  }

  async function runQuery(): Promise<void> {
    const warehouseValue = warehouse.trim()
    if (!warehouseValue) {
      toast({ title: t('cloudflare.storage.r2_sql_warehouse_required'), tone: 'warning' })
      return
    }
    if (!query.trim()) {
      toast({ title: t('cloudflare.storage.r2_sql_query_required'), tone: 'warning' })
      return
    }
    setQuerying(true)
    setQueryError(null)
    try {
      const next = await storageApi.runR2Sql(account.id, { warehouse: warehouseValue, query: query.trim() })
      setResult(next)
    } catch (reason) {
      setResult(null)
      const message = cfErrorText(reason)
      setQueryError(message)
      toast({ title: t('cloudflare.storage.r2_sql_failed'), description: message, tone: 'danger' })
    } finally {
      setQuerying(false)
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 p-3 lg:flex-row">
      <aside className="flex w-full shrink-0 flex-col gap-3 overflow-y-auto lg:w-72">
        <section className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
          <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-2">
            <h2 className="text-[length:var(--text-12-5)] font-semibold text-[var(--text-primary)]">
              {t('cloudflare.storage.r2_catalog')}
            </h2>
            <IconButton label={uiT('common.refresh')} size="xs" onClick={() => { void loadCatalogs() }}>
              <RefreshCw size={13} />
            </IconButton>
          </div>
          <div className="p-2">
            {catalogError ? (
              <StorageError message={catalogError} onRetry={() => { void loadCatalogs() }} />
            ) : catalogLoading && catalogs.length === 0 ? (
              <div className="flex justify-center py-6">
                <Loader2 size={16} className="animate-spin text-[var(--text-tertiary)]" />
              </div>
            ) : catalogs.length === 0 ? (
              <Empty compact title={t('cloudflare.storage.r2_no_catalog')} />
            ) : (
              <ul className="space-y-0.5">
                {catalogs.map((catalog) => {
                  const active = bucket === catalog.bucket
                  return (
                    <li key={catalog.id}>
                      <button
                        type="button"
                        aria-current={active ? 'true' : undefined}
                        onClick={() => setBucket(catalog.bucket)}
                        className={cn(
                          'w-full rounded-[var(--r-md)] px-2 py-1.5 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]',
                          active ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--bg-hover)]',
                        )}
                      >
                        <span className="block truncate text-[length:var(--text-12)] text-[var(--text-primary)]">
                          {catalog.bucket}
                        </span>
                        <span className="mt-0.5 flex flex-wrap items-center gap-1 text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">
                          <span>{catalog.status}</span>
                          {catalog.credentialStatus ? <span>· {catalog.credentialStatus}</span> : null}
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </section>

        <section className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
          <div className="border-b border-[var(--border-subtle)] px-3 py-2">
            <h2 className="text-[length:var(--text-12-5)] font-semibold text-[var(--text-primary)]">
              {t('cloudflare.storage.r2_namespaces')}
            </h2>
          </div>
          <div className="p-2">
            {namespaceError ? (
              <StorageError message={namespaceError} />
            ) : namespaceLoading ? (
              <div className="flex justify-center py-4">
                <Loader2 size={15} className="animate-spin text-[var(--text-tertiary)]" />
              </div>
            ) : namespaces.length === 0 ? (
              <Empty compact title={t('cloudflare.storage.r2_no_namespace')} />
            ) : (
              <ul className="space-y-0.5">
                {namespaces.map((item) => {
                  const key = namespaceLabel(item.namespace)
                  const active = namespace !== null && namespaceLabel(namespace) === key
                  return (
                    <li key={key}>
                      <button
                        type="button"
                        aria-current={active ? 'true' : undefined}
                        onClick={() => setNamespace(item.namespace)}
                        className={cn(
                          'w-full truncate rounded-[var(--r-md)] px-2 py-1.5 text-left font-mono text-[length:var(--text-11-5)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]',
                          active
                            ? 'bg-[var(--accent-soft)] text-[var(--text-primary)]'
                            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]',
                        )}
                      >
                        {key}
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </section>

        <section className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
          <div className="border-b border-[var(--border-subtle)] px-3 py-2">
            <h2 className="text-[length:var(--text-12-5)] font-semibold text-[var(--text-primary)]">
              {t('cloudflare.storage.r2_tables')}
            </h2>
          </div>
          <div className="p-2">
            {tableError ? (
              <StorageError message={tableError} />
            ) : tableLoading ? (
              <div className="flex justify-center py-4">
                <Loader2 size={15} className="animate-spin text-[var(--text-tertiary)]" />
              </div>
            ) : tables.length === 0 ? (
              <Empty compact title={t('cloudflare.storage.r2_no_table')} />
            ) : (
              <ul className="space-y-0.5">
                {tables.map((table) => (
                  <li key={`${namespaceLabel(table.namespace)}.${table.name}`}>
                    <button
                      type="button"
                      onClick={() => fillQueryFromTable(table)}
                      title={t('cloudflare.storage.r2_use_table')}
                      className="w-full truncate rounded-[var(--r-md)] px-2 py-1.5 text-left font-mono text-[length:var(--text-11-5)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                    >
                      {table.name}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      </aside>

      <section className="flex min-h-0 flex-1 flex-col gap-3">
        <div className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
          <div className="flex flex-wrap items-end gap-2">
            <div className="w-56">
              <label
                htmlFor="r2-sql-warehouse"
                className="mb-1 block text-[length:var(--text-11)] text-[var(--text-tertiary)]"
              >
                {t('cloudflare.storage.r2_sql_warehouse')}
              </label>
              <Input
                id="r2-sql-warehouse"
                value={warehouse}
                onChange={(event) => setWarehouse(event.target.value)}
                placeholder={t('cloudflare.storage.r2_sql_warehouse_placeholder')}
                className="font-mono text-[length:var(--text-11-5)]"
              />
            </div>
            <p className="min-w-0 flex-1 pb-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
              {t('cloudflare.storage.r2_sql_readonly_hint')}
            </p>
            <Button
              variant="primary"
              size="sm"
              icon={<Play size={13} />}
              loading={querying}
              onClick={() => { void runQuery() }}
            >
              {t('cloudflare.storage.r2_sql_run')}
            </Button>
          </div>
          <Textarea
            value={query}
            rows={7}
            aria-label={t('cloudflare.storage.r2_sql_query')}
            placeholder={t('cloudflare.storage.r2_sql_placeholder')}
            onChange={(event) => setQuery(event.target.value)}
            className="mt-2 font-mono text-[length:var(--text-11-5)]"
          />
          {queryError ? (
            <p role="alert" className="mt-2 text-[length:var(--text-11-5)] text-[var(--danger)]">{queryError}</p>
          ) : null}
        </div>

        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
          <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-2">
            <h2 className="text-[length:var(--text-12-5)] font-semibold text-[var(--text-primary)]">
              {t('cloudflare.storage.r2_sql_result')}
            </h2>
            {result ? (
              <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                {t('cloudflare.storage.r2_sql_rows', { count: result.rows.length })}
              </span>
            ) : null}
          </div>
          <div className="min-h-0 flex-1 overflow-auto p-3">
            {!result ? (
              <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
                {t('cloudflare.storage.r2_sql_intro')}
              </p>
            ) : result.rows.length === 0 ? (
              <div className="space-y-2">
                <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
                  {t('cloudflare.storage.r2_sql_empty')}
                </p>
                {result.raw !== null ? (
                  <pre className="overflow-auto rounded-[var(--r-md)] bg-[var(--bg-sunken)] p-2 font-mono text-[length:var(--text-11)] text-[var(--text-secondary)]">
                    {JSON.stringify(result.raw, null, 2)}
                  </pre>
                ) : null}
              </div>
            ) : (
              <TableScroll label={t('cloudflare.storage.r2_sql_result')}>
                <Table>
                  <THead>
                    <Tr>
                      {result.columns.map((column) => <Th key={column}>{column}</Th>)}
                    </Tr>
                  </THead>
                  <TBody>
                    {result.rows.map((row, rowIndex) => (
                      <Tr key={rowIndex}>
                        {result.columns.map((column) => (
                          <Td
                            key={column}
                            className="max-w-72 truncate font-mono text-[length:var(--text-11-5)]"
                            title={cellText(row[column])}
                          >
                            {cellText(row[column])}
                          </Td>
                        ))}
                      </Tr>
                    ))}
                  </TBody>
                </Table>
              </TableScroll>
            )}
          </div>
        </div>
      </section>
    </div>
  )
}
