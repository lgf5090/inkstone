import { useCallback, useEffect, useRef, useState } from 'react'
import { Download, Loader2, RefreshCw, Trash2 } from 'lucide-react'
import type { DatabaseExportFile, ExportFormat } from '@shared/development/database/types'
import { MAX_EXPORT_BYTES } from '@shared/development/database/types'
import { utf8ByteLength } from '@shared/text-utils'
import { t } from '../../../lib/i18n'
import { copyText } from '../../../lib/clipboard'
import { useUi } from '../../../store/ui'
import { Button, IconButton } from '../../../components/primitives'
import { Input, Segmented } from '../../../components/form'
import { confirm } from '../../../components/overlay'
import { ToolbarPanel } from './ToolbarPanel'
import { clearExports, createExport, deleteExport, fetchExportBlob, listExports } from './api'
import { downloadBlob, exportFilename, exportMimeType, selectExportRows, toCsv, toDelimited, toHtmlTable, toInsertSql, toJson, toJsonLines, toMarkdown, toXml, toXlsxBytes, type ExportRowScope } from './export-utils'
import { createExportSink, JsonStreamEncoder, type ExportSink } from './export-stream'
import { maskRows } from './sensitive-columns'
import { readJsonPreference, writeJsonPreference } from './preferences'
import type { StreamTableRowsResult } from './table-export'
import { TABLE_EXPORT_MAX_ROWS } from './table-export'

type UiFormat = 'csv' | 'delimited' | 'tsv' | 'json' | 'jsonl' | 'sql' | 'xlsx' | 'xml' | 'html' | 'markdown'
const UI_FORMATS: readonly UiFormat[] = ['csv', 'delimited', 'tsv', 'json', 'jsonl', 'sql', 'xlsx', 'xml', 'html', 'markdown']
type Target = 'clipboard' | 'file'
type Scope = ExportRowScope | 'table'

interface ExportSettings {
  format: UiFormat
  target: Target
  scope: Scope
  delimiter: string
  lineTerminator: string
  encloser: string
  nullText: string
}

const STORAGE_KEY = 'inkstone.development.database.export'

const DEFAULTS: ExportSettings = {
  format: 'csv',
  target: 'clipboard',
  scope: 'visible',
  delimiter: ',',
  lineTerminator: '\\r\\n',
  encloser: '"',
  nullText: 'NULL',
}

function loadSettings(): ExportSettings {
  const parsed = readJsonPreference<Partial<Record<keyof ExportSettings, unknown>>>(STORAGE_KEY, {})
  const format = UI_FORMATS.includes(parsed.format as UiFormat) ? (parsed.format as UiFormat) : DEFAULTS.format
  const target = parsed.target === 'clipboard' || parsed.target === 'file' ? parsed.target : DEFAULTS.target
  const scope = parsed.scope === 'page' || parsed.scope === 'selected' || parsed.scope === 'visible' || parsed.scope === 'table'
    ? parsed.scope
    : DEFAULTS.scope
  return {
    format,
    target,
    scope,
    delimiter: typeof parsed.delimiter === 'string' ? parsed.delimiter : DEFAULTS.delimiter,
    lineTerminator: typeof parsed.lineTerminator === 'string' ? parsed.lineTerminator : DEFAULTS.lineTerminator,
    encloser: typeof parsed.encloser === 'string' ? parsed.encloser : DEFAULTS.encloser,
    nullText: typeof parsed.nullText === 'string' ? parsed.nullText : DEFAULTS.nullText,
  }
}

function parseEscapes(value: string): string {
  return value.replace(/\\r/g, '\r').replace(/\\n/g, '\n').replace(/\\t/g, '\t')
}

function escapeXmlText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function formatSize(size: number): string {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / (1024 * 1024)).toFixed(1)} MB`
}

export interface ExportPanelProps {
  columns: string[]
  rows: unknown[][]
  tableName: string
  selectedRows: Set<number>
  pageRows?: unknown[][]
  truncated?: boolean
  /** Keeps password/token columns out of the exported text while the mask toggle is on. */
  maskSensitive?: boolean
  /** Reads the whole table page by page; supplying it enables the "whole table" scope. */
  streamTable?: (onChunk: (columns: string[], rows: unknown[][]) => void | Promise<void>) => Promise<StreamTableRowsResult>
}

export function ExportPanel({ columns, rows, tableName, selectedRows, pageRows = rows, truncated = false, maskSensitive = false, streamTable }: ExportPanelProps) {
  const anchor = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [settings, setSettings] = useState<ExportSettings>(loadSettings)
  const [busy, setBusy] = useState(false)
  const [recent, setRecent] = useState<DatabaseExportFile[]>([])
  const [recentLoading, setRecentLoading] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [recentError, setRecentError] = useState<string | null>(null)

  const refreshRecent = useCallback(async () => {
    setRecentLoading(true)
    try {
      setRecent(await listExports())
      setRecentError(null)
    } catch (error) {
      setRecentError(error instanceof Error ? error.message : String(error))
    } finally {
      setRecentLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!open) return
    void refreshRecent()
  }, [open, refreshRecent])

  const downloadRecent = async (file: DatabaseExportFile) => {
    try {
      downloadBlob(file.filename, await fetchExportBlob(file.id))
    } catch (error) {
      useUi.getState().toast({
        title: t('development.database.export.download_failed'),
        description: error instanceof Error ? error.message : String(error),
        tone: 'danger',
      })
    }
  }

  const removeRecent = async (file: DatabaseExportFile) => {
    const ok = await confirm({
      title: t('development.database.export.delete_title', { name: file.filename }),
      description: t('development.database.export.delete_description'),
      confirmLabel: t('development.database.export.delete_confirm'),
      tone: 'danger',
    })
    if (!ok) return
    try {
      await deleteExport(file.id)
      setRecent((current) => current.filter((entry) => entry.id !== file.id))
      useUi.getState().toast({ title: t('development.database.export.deleted'), tone: 'success' })
    } catch (error) {
      useUi.getState().toast({
        title: t('development.database.export.delete_failed'),
        description: error instanceof Error ? error.message : String(error),
        tone: 'danger',
      })
    }
  }

  const clearRecent = async () => {
    const ok = await confirm({
      title: t('development.database.export.clear_title'),
      description: t('development.database.export.clear_description'),
      confirmLabel: t('development.database.export.clear_confirm'),
      tone: 'danger',
    })
    if (!ok) return
    setClearing(true)
    try {
      const count = await clearExports()
      setRecent([])
      useUi.getState().toast({ title: t('development.database.export.cleared', { count }), tone: 'success' })
    } catch (error) {
      useUi.getState().toast({
        title: t('development.database.export.clear_failed'),
        description: error instanceof Error ? error.message : String(error),
        tone: 'danger',
      })
    } finally {
      setClearing(false)
    }
  }

  useEffect(() => {
    writeJsonPreference(STORAGE_KEY, settings)
  }, [settings])

  // The scope preference is shared with the query result panel, which has no whole-table reader.
  const effectiveScope: Scope = settings.scope === 'table' && !streamTable ? 'visible' : settings.scope

  const selected = effectiveScope === 'table'
    ? []
    : maskSensitive
      ? maskRows(columns, selectExportRows(rows, selectedRows, effectiveScope, pageRows))
      : selectExportRows(rows, selectedRows, effectiveScope, pageRows)

  const content = (): string => {
    if (settings.format === 'json') return toJson(columns, selected)
    if (settings.format === 'jsonl') return toJsonLines(columns, selected)
    if (settings.format === 'sql') return toInsertSql(tableName || 'data', columns, selected)
    if (settings.format === 'xml') return toXml(tableName, columns, selected)
    if (settings.format === 'html') return toHtmlTable(tableName, columns, selected)
    if (settings.format === 'markdown') return toMarkdown(columns, selected)
    if (settings.format === 'tsv') {
      return toDelimited(columns, selected, { delimiter: '\t', lineTerminator: '\r\n', encloser: settings.encloser, nullText: settings.nullText, bom: false })
    }
    if (settings.format === 'delimited') {
      return toDelimited(columns, selected, {
        delimiter: parseEscapes(settings.delimiter),
        lineTerminator: parseEscapes(settings.lineTerminator),
        encloser: settings.encloser,
        nullText: settings.nullText,
      })
    }
    return toCsv(columns, selected, {
      lineTerminator: parseEscapes(settings.lineTerminator),
      encloser: settings.encloser,
      nullText: settings.nullText,
    })
  }

  const extension = settings.format === 'delimited' ? 'csv' : settings.format
  const filename = exportFilename(tableName, extension, truncated)
  const formatForServer: ExportFormat | null = settings.format === 'delimited' || settings.format === 'tsv'
    ? 'csv'
    : settings.format === 'csv' || settings.format === 'json' || settings.format === 'sql'
      ? settings.format
      : null

  const invalidSettings = (settings.format === 'csv' || settings.format === 'delimited')
    && (!parseEscapes(settings.delimiter) || !parseEscapes(settings.lineTerminator) || settings.encloser.length !== 1)

  const runTableExport = async () => {
    if (!streamTable) return
    if (settings.target === 'clipboard') {
      useUi.getState().toast({ title: t('development.database.export.table_use_file'), tone: 'warning' })
      return
    }
    if (invalidSettings) {
      useUi.getState().toast({ title: t('development.database.export.invalid_settings'), tone: 'danger' })
      return
    }
    setBusy(true)
    let sink: ExportSink | null = null
    try {
      const lineTerminator = parseEscapes(settings.lineTerminator)
      if (settings.format !== 'xlsx') {
        sink = await createExportSink(
          exportFilename(tableName, extension, truncated),
          `${exportMimeType(settings.format)};charset=utf-8`,
        )
        if (!sink) return
      }
      const activeSink = sink as ExportSink
      const jsonEncoder = new JsonStreamEncoder()
      let firstChunk = true
      const htmlRows: unknown[][] = []
      let xlsxColumns: string[] = []
      const outcome = await streamTable(async (chunkColumns, chunkRows) => {
        const masked = maskSensitive ? maskRows(chunkColumns, chunkRows) : chunkRows
        if (settings.format === 'json') {
          await activeSink.write(jsonEncoder.write(chunkColumns, masked))
          return
        }
        if (settings.format === 'sql') {
          const text = toInsertSql(tableName || 'data', chunkColumns, masked)
          if (text) {
            if (!firstChunk) await activeSink.write('\n')
            await activeSink.write(text)
            firstChunk = false
          }
          return
        }
        if (settings.format === 'jsonl') {
          await activeSink.write(toJsonLines(chunkColumns, masked))
          return
        }
        if (settings.format === 'xml') {
          for (const row of masked) {
            const cells = chunkColumns.map((column, index) => `<column name="${escapeXmlText(column)}"><value>${escapeXmlText(row[index] === null || row[index] === undefined ? '' : String(row[index]))}</value></column>`).join('')
            await activeSink.write(`${firstChunk ? '<?xml version="1.0" encoding="UTF-8"?>\n<table>\n' : ''}  <row>${cells}</row>\n`)
            firstChunk = false
          }
          return
        }
        if (settings.format === 'html') {
          for (const row of masked) {
            htmlRows.push(row)
          }
          xlsxColumns = chunkColumns
          return
        }
        if (settings.format === 'xlsx') {
          xlsxColumns = chunkColumns
          for (const row of masked) htmlRows.push(row)
          return
        }
        if (settings.format === 'markdown') {
          const text = toMarkdown(chunkColumns, firstChunk ? masked : masked)
          const lines = text.split('\n')
          await activeSink.write(`${lines.slice(firstChunk ? 0 : 2).join('\n')}\n`)
          firstChunk = false
          return
        }
        const text = toDelimited(chunkColumns, masked, {
          ...(settings.format === 'delimited' ? { delimiter: parseEscapes(settings.delimiter) } : settings.format === 'tsv' ? { delimiter: '\t' } : {}),
          lineTerminator,
          encloser: settings.encloser,
          nullText: settings.nullText,
          includeHeader: firstChunk,
          bom: firstChunk && settings.format !== 'tsv',
        })
        if (text) {
          if (!firstChunk) await activeSink.write(lineTerminator)
          await activeSink.write(text)
          firstChunk = false
        }
      })
      if (settings.format === 'xlsx') {
        const bytes = toXlsxBytes(xlsxColumns, htmlRows)
        downloadBlob(exportFilename(tableName, 'xlsx', truncated || outcome.truncated), new Blob([bytes], { type: exportMimeType('xlsx') }))
      } else if (settings.format === 'json') await activeSink.write(jsonEncoder.finish())
      if (settings.format === 'xml') await activeSink.write(firstChunk ? '<?xml version="1.0" encoding="UTF-8"?>\n<table>\n</table>\n' : '</table>\n')
      if (settings.format === 'html') await activeSink.write(toHtmlTable(tableName, xlsxColumns, htmlRows))
      if (settings.format !== 'xlsx') await activeSink.close(exportFilename(tableName, extension, truncated || outcome.truncated))
      useUi.getState().toast({
        title: t('development.database.export.downloaded', { count: outcome.rows }),
        ...(outcome.truncated ? { description: t('development.database.export.table_truncated', { rows: TABLE_EXPORT_MAX_ROWS }) } : {}),
        tone: outcome.truncated ? 'warning' : 'success',
      })
      setOpen(false)
    } catch (error) {
      if (sink) await sink.abort()
      useUi.getState().toast({
        title: t('development.database.export.failed'),
        description: error instanceof Error ? error.message : String(error),
        tone: 'danger',
      })
    } finally {
      setBusy(false)
    }
  }

  const run = async () => {
    if (effectiveScope === 'table') {
      await runTableExport()
      return
    }
    if (selected.length === 0) {
      useUi.getState().toast({ title: t('development.database.export.no_data'), tone: 'warning' })
      return
    }
    if (invalidSettings) {
      useUi.getState().toast({ title: t('development.database.export.invalid_settings'), tone: 'danger' })
      return
    }
    setBusy(true)
    try {
      const text = content()
      if (settings.target === 'clipboard') {
        const ok = await copyText(text)
        useUi.getState().toast({
          title: ok ? t('development.database.export.copied', { count: selected.length }) : t('development.database.common.copy_failed'),
          ...(ok && truncated ? { description: t('development.database.export.truncated_note') } : {}),
          tone: ok ? 'success' : 'danger',
        })
      } else {
        const localMime = `${exportMimeType(settings.format)};charset=utf-8`
        if (settings.format === 'xlsx') {
          downloadBlob(filename, new Blob([toXlsxBytes(columns, selected)], { type: exportMimeType('xlsx') }))
          useUi.getState().toast({ title: t('development.database.export.downloaded', { count: selected.length }), tone: 'success' })
          setOpen(false)
          return
        }
        if (formatForServer === null || utf8ByteLength(text) > MAX_EXPORT_BYTES) {
          downloadBlob(filename, new Blob([text], { type: localMime }))
          useUi.getState().toast({
            title: t('development.database.export.server_too_large_local', { mb: MAX_EXPORT_BYTES / (1024 * 1024) }),
            ...(formatForServer === null ? { tone: 'success' as const } : { tone: 'warning' as const }),
          })
          setOpen(false)
          return
        }
        try {
          const created = await createExport({ format: formatForServer, filename, content: text })
          const blob = await fetchExportBlob(created.id)
          downloadBlob(filename, blob)
          useUi.getState().toast({
            title: t('development.database.export.downloaded', { count: selected.length }),
            ...(truncated ? { description: t('development.database.export.truncated_note') } : {}),
            tone: 'success',
          })
          void refreshRecent()
        } catch (error) {
          downloadBlob(filename, new Blob([text], { type: `${exportMimeType(formatForServer)};charset=utf-8` }))
          const message = error instanceof Error ? error.message : String(error)
          useUi.getState().toast({
            title: t('development.database.export.local_fallback'),
            description: truncated ? `${message} — ${t('development.database.export.truncated_note')}` : message,
            tone: 'warning',
          })
        }
      }
      setOpen(false)
    } catch (error) {
      useUi.getState().toast({
        title: t('development.database.export.failed'),
        description: error instanceof Error ? error.message : String(error),
        tone: 'danger',
      })
    } finally {
      setBusy(false)
    }
  }

  const set = <K extends keyof ExportSettings>(key: K, value: ExportSettings[K]) => {
    setSettings((current) => ({ ...current, [key]: value }))
  }

  return (
    <>
      <Button ref={anchor} variant="secondary" size="sm" onClick={() => setOpen((value) => !value)} aria-haspopup="dialog" aria-expanded={open}>
        <Download size={14} />
        {t('development.database.export.button')}
      </Button>
      <ToolbarPanel open={open} onClose={() => setOpen(false)} anchor={anchor} label={t('development.database.export.title')} width={380}>
        <h3 className="mb-3 text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">{t('development.database.export.title')}</h3>
        <div className="space-y-3">
          <div>
            <div className="mb-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.export.format')}</div>
            <Segmented
              value={settings.format}
              onChange={(value) => set('format', value)}
              label={t('development.database.export.format')}
              options={[
                { value: 'csv', label: 'CSV' },
                { value: 'tsv', label: 'TSV' },
                { value: 'delimited', label: t('development.database.export.delimited') },
                { value: 'json', label: 'JSON' },
                { value: 'jsonl', label: 'JSONL' },
                { value: 'sql', label: 'SQL' },
                { value: 'xlsx', label: 'XLSX' },
                { value: 'xml', label: 'XML' },
                { value: 'html', label: 'HTML' },
                { value: 'markdown', label: 'Markdown' },
              ]}
            />
          </div>
          <div>
            <div className="mb-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.export.scope')}</div>
            <Segmented
              value={effectiveScope}
              onChange={(value) => set('scope', value)}
              label={t('development.database.export.scope')}
              options={[
                { value: 'page', label: `${t('development.database.table.page')} (${pageRows.length})` },
                { value: 'selected', label: t('development.database.export.selected_rows', { count: selectedRows.size }) },
                { value: 'visible', label: t('development.database.export.all_rows', { count: rows.length }) },
                ...(streamTable ? [{ value: 'table' as const, label: t('development.database.export.all_table') }] : []),
              ]}
            />
          </div>
          <div>
            <div className="mb-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.export.target')}</div>
            <Segmented
              value={settings.target}
              onChange={(value) => set('target', value)}
              label={t('development.database.export.target')}
              options={[
                { value: 'clipboard', label: t('development.database.export.clipboard') },
                { value: 'file', label: t('development.database.export.file') },
              ]}
            />
          </div>
          {(settings.format === 'csv' || settings.format === 'delimited') && (
            <div className="grid grid-cols-2 gap-2">
              {([
                ['delimiter', t('development.database.export.delimiter')],
                ['lineTerminator', t('development.database.export.line_terminator')],
                ['encloser', t('development.database.export.encloser')],
                ['nullText', t('development.database.export.null_value')],
              ] as const).map(([key, label]) => (
                <label key={key} className="block">
                  <span className="mb-0.5 block text-[length:var(--text-11)] text-[var(--text-tertiary)]">{label}</span>
                  <Input
                    value={settings[key]}
                    onChange={(event) => set(key, event.target.value)}
                    className="h-7 font-mono text-[length:var(--text-11)]"
                  />
                </label>
              ))}
            </div>
          )}
          {effectiveScope === 'table' && settings.target === 'clipboard' && (
            <p role="alert" className="rounded-[var(--r-md)] border border-[var(--warning)]/30 bg-[var(--warning-soft)] p-2 text-[length:var(--text-11)] leading-relaxed text-[var(--warning)]">
              {t('development.database.export.table_use_file')}
            </p>
          )}
          {invalidSettings && (
            <p role="alert" className="rounded-[var(--r-md)] border border-[var(--danger)]/30 bg-[var(--danger-soft)] p-2 text-[length:var(--text-11)] leading-relaxed text-[var(--danger)]">
              {t('development.database.export.invalid_settings')}
            </p>
          )}
          {truncated && (
            <p className="rounded-[var(--r-md)] border border-[var(--warning)]/30 bg-[var(--warning-soft)] p-2 text-[length:var(--text-11)] leading-relaxed text-[var(--warning)]">
              {t('development.database.export.truncated_note')}
            </p>
          )}
          <div className="border-t border-[var(--border-subtle)] pt-2">
            <div className="mb-1 flex items-center justify-between">
              <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.export.recent')}</span>
              <span className="flex items-center gap-1">
                <Button variant="ghost" size="sm" onClick={() => void clearRecent()} disabled={recent.length === 0 || recentLoading || clearing}>
                  <Trash2 size={11} />
                  {t('development.database.export.clear_all')}
                </Button>
                <IconButton label={t('development.database.export.refresh')} size="xs" onClick={() => void refreshRecent()} disabled={recentLoading}>
                  <RefreshCw size={12} />
                </IconButton>
              </span>
            </div>
            {recentError ? (
              <p role="alert" className="rounded-[var(--r-md)] border border-[var(--danger)]/30 bg-[var(--danger-soft)] p-2 text-[length:var(--text-11)] leading-relaxed text-[var(--danger)]">
                {recentError}
              </p>
            ) : recent.length === 0 ? (
              <p className="py-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                {recentLoading ? t('development.database.export.loading') : t('development.database.export.recent_empty')}
              </p>
            ) : (
              <ul className="max-h-40 overflow-y-auto">
                {recent.map((file) => (
                  <li key={file.id} className="flex items-center gap-1.5">
                    <span className="min-w-0 flex-1 truncate text-[length:var(--text-11)] text-[var(--text-secondary)]" title={file.filename}>{file.filename}</span>
                    <span className="shrink-0 text-[length:var(--text-11)] text-[var(--text-quaternary)]">{formatSize(file.size)}</span>
                    <IconButton label={t('development.database.export.download')} size="xs" onClick={() => void downloadRecent(file)}>
                      <Download size={11} />
                    </IconButton>
                    <IconButton label={t('development.database.export.delete')} size="xs" onClick={() => void removeRecent(file)}>
                      <Trash2 size={11} />
                    </IconButton>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="flex justify-end gap-2 border-t border-[var(--border-subtle)] pt-2">
            <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>{t('development.database.common.cancel')}</Button>
            <Button size="sm" onClick={() => void run()} disabled={busy || invalidSettings || (effectiveScope !== 'table' && selected.length === 0)}>
              {busy && <Loader2 size={13} className="animate-spin" />}
              {t('development.database.export.export')}
            </Button>
          </div>
        </div>
      </ToolbarPanel>
    </>
  )
}
