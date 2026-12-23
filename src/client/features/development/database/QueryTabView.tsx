
import { useRef, useState } from 'react'
import { Bookmark, Blocks, Eraser, History, Loader2, MoreHorizontal, Play, Save, Search, Sparkles, Square, BarChart3, Camera, Code2, FileUp, Table2, Wand2, X, ListTodo } from 'lucide-react'
import type { QueryHistoryEntry, QueryResult, SavedQuery } from '@shared/development/database/types'
import { isImeComposing, isEnterKey } from '../../../lib/ime'
import { cn } from '../../../lib/cn'
import { t } from '../../../lib/i18n'
import { Button } from '../../../components/primitives'
import { Input } from '../../../components/form'
import { confirm, Drawer, Menu } from '../../../components/overlay'
import { SqlEditor } from './SqlEditor'
import { ResultGrid } from './ResultGrid'
import { RowDetailPanel } from './RowDetailPanel'
import { ExportPanel } from './ExportPanel'
import { DatabaseDumpDialog } from './DatabaseDumpDialog'
import { StructurePeekDialog } from './StructurePeekDialog'
import { ResultChart } from './ResultChart'
import { QueryStatsPanel } from './QueryStatsPanel'
import { TaskTemplatesDialog } from './TaskTemplatesDialog'
import { AggregatePanel } from './AggregatePanel'
import { ExplainPlanView, isExplainPlanResult, toExplainPlanRows } from './ExplainPlanView'
import { type PlaceholderValues } from './placeholders'
import { resultTableName } from './query-tab-support'
import { QueryHistoryPanel, QueryLibraryDialogs, QuerySavedQueriesPanel, QuerySnippetsDialog } from './QueryTabPanels'
import type { SavedParameterTemplate } from './query-tab-support'
import { readSqlFile, useSqlFileDrop } from './use-sql-file-drop'

import type { RefObject, Dispatch, SetStateAction, JSX } from 'react'
import type { SqlDiagnostic } from './sql-diagnostics'
import type { QueryExecutionProgress } from './use-query-execution'
import type { DatabaseCapabilities, SchemaModel } from '@shared/development/database/types'
import type { QueryInsights } from './query-insights'
import type { StudioDriver } from './drivers'
export interface QueryTabViewProps {
  execute: (text?: string) => Promise<void>;
  running: boolean;
  sql: string;
  capabilityLimitReason: string | null;
  capabilityReasonId: string;
  statementCount: number;
  explain: () => Promise<void>;
  queryAbort: RefObject<AbortController | null>;
  canCancelQuery: boolean;
  cancelReasonId: string;
  cancelUnavailableReason: string | undefined;
  setSidePanel: Dispatch<SetStateAction<"ai" | "agent" | null>>;
  sidePanel: "ai" | "agent" | null;
  setRestoreOpen: Dispatch<SetStateAction<boolean>>;
  moreAnchor: RefObject<HTMLButtonElement | null>;
  setMoreOpen: Dispatch<SetStateAction<boolean>>;
  moreOpen: boolean;
  sqlIsWrite: boolean;
  openSaveQuery: (item?: SavedQuery) => void;
  snapshotCode: () => Promise<void>;
  results: QueryResult[];
  setChartOpen: Dispatch<SetStateAction<boolean>>;
  setPeekOpen: Dispatch<SetStateAction<boolean>>;
  format: () => Promise<void>;
  setSnippetsOpen: Dispatch<SetStateAction<boolean>>;
  clearResults: () => void;
  setHistoryOpen: Dispatch<SetStateAction<boolean>>;
  setSavedOpen: Dispatch<SetStateAction<boolean>>;
  setSql: (next: string | ((current: string) => string)) => void;
  namespace: Record<string, string[]>;
  setCursor: Dispatch<SetStateAction<{ line: number; column: number; }>>;
  insertRequest: { text: string; nonce: number; } | undefined;
  cursor: { line: number; column: number; };
  diagnostics: SqlDiagnostic[];
  placeholders: string[];
  placeholderValues: PlaceholderValues;
  setPlaceholderValues: Dispatch<SetStateAction<PlaceholderValues>>;
  progress: QueryExecutionProgress | null;
  error: string | null;
  activeResult: number;
  selectResult: (index: number) => void;
  active: QueryResult;
  setSqlOpen: Dispatch<SetStateAction<boolean>>;
  sqlOpen: boolean;
  filteredRows: unknown[][];
  executedSql: string;
  selectedRows: Set<number>;
  maskSensitive: boolean;
  capabilities: DatabaseCapabilities;
  queryInsights: QueryInsights | null;
  rowsRead: number | null;
  rowsWritten: number | null;
  changes: number | null;
  chartOpen: boolean;
  resultSearch: string;
  setResultSearch: Dispatch<SetStateAction<string>>;
  setSelectedRows: (rows: Set<number>) => void;
  setDetailRow: (row: number | null) => void;
  detailRow: number | null;
  selectDetailRow: (index: number) => void;
  connectionId: string;
  snippetsOpen: boolean;
  snippetSeq: RefObject<number>;
  setInsertRequest: Dispatch<SetStateAction<{ text: string; nonce: number; } | undefined>>;
  peekOpen: boolean;
  schemaModel: SchemaModel;
  onOpenSql: ((sql: string) => void) | undefined;
  detail: unknown[] | null;
  isMobile: boolean;
  anyPanelMounted: boolean;
  sidePanelControls: JSX.Element | null;
  sidePanelContent: JSX.Element;
  historyOpen: boolean;
  settingsOpen: boolean;
  historySearch: string;
  setHistorySearch: Dispatch<SetStateAction<string>>;
  history: QueryHistoryEntry[];
  filteredHistory: QueryHistoryEntry[];
  isLocal: boolean;
  onError: (message: string) => void;
  setHistory: Dispatch<SetStateAction<QueryHistoryEntry[]>>;
  setSettingsOpen: Dispatch<SetStateAction<boolean>>;
  savedOpen: boolean;
  saveOpen: boolean;
  renameNamespace: { old: string; value: string; } | null;
  groupConfirm: boolean;
  groups: (readonly [string, SavedQuery[]])[];
  saved: SavedQuery[];
  libraryInput: RefObject<HTMLInputElement | null>;
  setRenameNamespace: Dispatch<SetStateAction<{ old: string; value: string; } | null>>;
  deleteGroup: (name: string) => Promise<void>;
  openSavedQuery: (item: SavedQuery) => void;
  toggleSavedFavorite: (item: SavedQuery) => void;
  removeSaved: (item: SavedQuery) => Promise<void>;
  exportLibrary: () => void;
  importLibrary: (file: File) => Promise<void>;
  setSaveOpen: Dispatch<SetStateAction<boolean>>;
  editingSaved: SavedQuery | null;
  saveName: string;
  setSaveName: Dispatch<SetStateAction<string>>;
  saveNamespace: string;
  setSaveNamespace: Dispatch<SetStateAction<string>>;
  saveParameters: SavedParameterTemplate;
  setSaveParameters: Dispatch<SetStateAction<SavedParameterTemplate>>;
  saveQuery: () => Promise<void>;
  renameGroup: (oldName: string, value: string) => Promise<void>;
  historyLimited: number;
  setHistoryLimited: Dispatch<SetStateAction<number>>;
  saveHistoryLimit: () => Promise<void>;
  restoreOpen: boolean;
  driver: StudioDriver;
  ensureWritable: (() => Promise<boolean>) | undefined;
  onSchemaChanged: (() => void) | undefined;
}

export function QueryTabView({
  execute,
  running,
  sql,
  capabilityLimitReason,
  capabilityReasonId,
  statementCount,
  explain,
  queryAbort,
  canCancelQuery,
  cancelReasonId,
  cancelUnavailableReason,
  setSidePanel,
  sidePanel,
  setRestoreOpen,
  moreAnchor,
  setMoreOpen,
  moreOpen,
  sqlIsWrite,
  openSaveQuery,
  snapshotCode,
  results,
  setChartOpen,
  setPeekOpen,
  format,
  setSnippetsOpen,
  clearResults,
  setHistoryOpen,
  setSavedOpen,
  setSql,
  namespace,
  setCursor,
  insertRequest,
  cursor,
  diagnostics,
  placeholders,
  placeholderValues,
  setPlaceholderValues,
  progress,
  error,
  activeResult,
  selectResult,
  active,
  setSqlOpen,
  sqlOpen,
  filteredRows,
  executedSql,
  selectedRows,
  maskSensitive,
  capabilities,
  queryInsights,
  rowsRead,
  rowsWritten,
  changes,
  chartOpen,
  resultSearch,
  setResultSearch,
  setSelectedRows,
  setDetailRow,
  detailRow,
  selectDetailRow,
  connectionId,
  snippetsOpen,
  snippetSeq,
  setInsertRequest,
  peekOpen,
  schemaModel,
  onOpenSql,
  detail,
  isMobile,
  anyPanelMounted,
  sidePanelControls,
  sidePanelContent,
  historyOpen,
  settingsOpen,
  historySearch,
  setHistorySearch,
  history,
  filteredHistory,
  isLocal,
  onError,
  setHistory,
  setSettingsOpen,
  savedOpen,
  saveOpen,
  renameNamespace,
  groupConfirm,
  groups,
  saved,
  libraryInput,
  setRenameNamespace,
  deleteGroup,
  openSavedQuery,
  toggleSavedFavorite,
  removeSaved,
  exportLibrary,
  importLibrary,
  setSaveOpen,
  editingSaved,
  saveName,
  setSaveName,
  saveNamespace,
  setSaveNamespace,
  saveParameters,
  setSaveParameters,
  saveQuery,
  renameGroup,
  historyLimited,
  setHistoryLimited,
  saveHistoryLimit,
  restoreOpen,
  driver,
  ensureWritable,
  onSchemaChanged,
}: QueryTabViewProps) {
  const [templatesOpen, setTemplatesOpen] = useState(false)
  const sqlFileInput = useRef<HTMLInputElement>(null)
  const { dragging: sqlDragging, dropProps } = useSqlFileDrop({
    onSql: (text) => setSql(text),
    onError,
    tooLargeMessage: t('development.database.query.drop_sql_too_large'),
    unreadableMessage: t('development.database.query.drop_sql_unreadable'),
  })
  const openAndRunSqlFile = async (file: File): Promise<void> => {
    const result = await readSqlFile(file)
    if (!result.ok) {
      onError(t(result.reason === 'too_large'
        ? 'development.database.query.drop_sql_too_large'
        : result.reason === 'type'
          ? 'development.database.query.drop_sql_invalid_type'
          : 'development.database.query.drop_sql_unreadable'))
      return
    }
    setSql(result.text)
    if (!capabilityLimitReason) await execute(result.text)
  }
  const handleCancelQuery = () => {
    const controller = queryAbort.current
    if (!controller) return
    if (driver.type !== 'sqlite' || !driver.isDirty()) {
      controller.abort()
      return
    }
    void confirm({
      title: t('development.database.query.cancel_dirty_title'),
      description: t('development.database.query.cancel_dirty_description'),
      confirmLabel: t('development.database.query.file_stop'),
      tone: 'danger',
    }).then((accepted) => {
      if (accepted && queryAbort.current === controller) controller.abort()
    })
  }
  return (<div className="relative flex h-full min-h-0" {...dropProps}>
      {sqlDragging && (
        <div className="pointer-events-none absolute inset-2 z-20 flex items-center justify-center rounded-[var(--r-lg)] border-2 border-dashed border-[var(--accent)] bg-[var(--bg-overlay)]/90 text-[length:var(--text-12)] font-medium text-[var(--accent)]">
          {t('development.database.query.drop_sql_hint')}
        </div>
      )}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex min-h-40 shrink-0 flex-col border-b border-[var(--border-subtle)]">
          <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-2 py-1">
            <Button
              size="sm"
              onClick={() => void execute()}
              disabled={running || !sql.trim() || Boolean(capabilityLimitReason)}
              aria-describedby={capabilityLimitReason ? capabilityReasonId : undefined}
              title={capabilityLimitReason ?? undefined}
            >
              {running ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />}
              {statementCount > 1 ? t('development.database.query.run_all') : t('development.database.query.run')}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void explain()}
              disabled={running || !sql.trim() || Boolean(capabilityLimitReason)}
              aria-describedby={capabilityLimitReason ? capabilityReasonId : undefined}
              title={capabilityLimitReason ?? undefined}
            >
              {t('development.database.query.explain')}
            </Button>
            {running && (
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={handleCancelQuery}
                  disabled={!canCancelQuery}
                  aria-describedby={canCancelQuery ? undefined : cancelReasonId}
                  title={canCancelQuery ? undefined : cancelUnavailableReason}
                >
                  <Square size={13} />
                  {t('development.database.query.file_stop')}
                </Button>
                {!canCancelQuery && (
                  <span
                    id={cancelReasonId}
                    role="status"
                    className="max-w-64 text-[length:var(--text-11)] leading-relaxed text-[var(--danger)]"
                  >
                    {cancelUnavailableReason}
                  </span>
                )}
              </>
            )}
            <Button variant="secondary" size="sm" onClick={() => setSidePanel((current) => current ? null : 'ai')} aria-pressed={sidePanel !== null}>
              <Sparkles size={14} />
              {t('development.database.query.ai')}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setRestoreOpen(true)} title={t('development.database.query.run_file')} disabled={running}>
              <FileUp size={14} />
              {t('development.database.query.run_file')}
            </Button>
            <Button ref={moreAnchor} variant="secondary" size="sm" onClick={() => setMoreOpen((value) => !value)} aria-haspopup="menu" aria-expanded={moreOpen}>
              <MoreHorizontal size={14} />
              {t('development.database.query.more')}
            </Button>
            <div className="flex-1" />
            {!sqlIsWrite && sql.trim() && (
              <span className="hidden text-[length:var(--text-11)] text-[var(--text-tertiary)] sm:inline">{t('development.database.query.read_only')}</span>
            )}
            <Button variant="secondary" size="sm" onClick={() => openSaveQuery()}>
              <Save size={14} />
              {t('development.database.query.save')}
            </Button>
          </div>
          {capabilityLimitReason && (
            <p
              id={capabilityReasonId}
              role="alert"
              className="shrink-0 border-b border-[var(--danger)]/30 bg-[var(--danger-soft)] px-3 py-1.5 text-[length:var(--text-11)] leading-relaxed text-[var(--danger)]"
            >
              {capabilityLimitReason}
            </p>
          )}
          <Menu
            anchor={moreAnchor}
            open={moreOpen}
            onClose={() => setMoreOpen(false)}
            label={t('development.database.query.more')}
            items={[
              { id: 'open-sql-run', label: t('development.database.query.open_sql_execute'), icon: <FileUp size={13} />, disabled: running || Boolean(capabilityLimitReason), onSelect: () => { setMoreOpen(false); sqlFileInput.current?.click() } },
              { id: 'snapshot', label: t('development.database.snapshot.code'), icon: <Camera size={13} />, disabled: !sql.trim(), onSelect: () => { setMoreOpen(false); void snapshotCode() } },
              { id: 'chart', label: t('development.database.chart.title'), icon: <BarChart3 size={13} />, disabled: results.length === 0, onSelect: () => { setMoreOpen(false); setChartOpen((value) => !value) } },
              { id: 'peek', label: t('development.database.query.peek_title'), icon: <Table2 size={13} />, onSelect: () => { setMoreOpen(false); setPeekOpen(true) } },
              { id: 'format', label: t('development.database.query.format'), icon: <Wand2 size={13} />, onSelect: () => { setMoreOpen(false); void format() } },
              { id: 'snippets', label: t('development.database.snippets.title'), icon: <Blocks size={13} />, onSelect: () => { setMoreOpen(false); setSnippetsOpen(true) } },
              { id: 'tasks', label: t('development.database.tasks.title'), icon: <ListTodo size={13} />, onSelect: () => { setMoreOpen(false); setTemplatesOpen(true) } },
              { id: 'clear', label: t('development.database.query.clear_results'), icon: <Eraser size={13} />, disabled: results.length === 0, onSelect: () => { setMoreOpen(false); clearResults() } },
              { id: 'history', label: t('development.database.query.history'), icon: <History size={13} />, separatorBefore: true, onSelect: () => { setMoreOpen(false); setHistoryOpen(true) } },
              { id: 'saved', label: t('development.database.query.saved_queries'), icon: <Bookmark size={13} />, onSelect: () => { setMoreOpen(false); setSavedOpen(true) } },
            ]}
          />
          <input
            ref={sqlFileInput}
            type="file"
            accept=".sql,text/plain"
            className="hidden"
            aria-hidden="true"
            tabIndex={-1}
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) void openAndRunSqlFile(file)
            }}
          />
          <div className="min-h-28 flex-1">
            <SqlEditor
              value={sql}
              onChange={setSql}
              schema={namespace}
              ariaLabel={t('development.database.query.editor_label')}
              onExecute={(text) => { if (!capabilityLimitReason) void execute(text) }}
              onFormat={() => void format()}
              onCursorChange={(line, column) => setCursor({ line, column })}
              {...(insertRequest ? { insertRequest } : {})}
              className="h-full min-h-0"
            />
          </div>
          <div className="flex shrink-0 items-center gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-2 py-0.5 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            <span className="tabular-nums">{t('development.database.query.line')} {cursor.line}, {t('development.database.query.column')} {cursor.column + 1}</span>
            <div className="flex-1" />
            {diagnostics.length > 0 && (
              <span className="min-w-0 flex-1 truncate text-[length:var(--text-11)] text-[var(--warning)]" role="status">
                {diagnostics.map((diagnostic) => diagnostic.kind === 'missing_table'
                  ? t('development.database.diag.missing_table', { name: diagnostic.name })
                  : t('development.database.diag.unknown_column', { table: diagnostic.table, column: diagnostic.column })).join(' · ')}
              </span>
            )}
            <span className="hidden lg:inline">{t('development.database.query.status_hints')}</span>
          </div>
          {placeholders.length > 0 && (
            <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-2 py-1.5">
              <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.query.placeholders')}</span>
              {placeholders.map((name) => (
                <label key={name} className="flex items-center gap-1">
                  <span className="font-mono text-[length:var(--text-11)] text-[var(--accent)]">:{name}</span>
                  <Input
                    value={String(placeholderValues[name] ?? '')}
                    onChange={(event) => setPlaceholderValues((current) => ({ ...current, [name]: event.target.value }))}
                    onKeyDown={(event) => { if (isImeComposing(event) || capabilityLimitReason) return; if (isEnterKey(event)) void execute() }}
                    placeholder={t('development.database.query.placeholder_value')}
                    className="h-7 w-36 text-[length:var(--text-11)]"
                  />
                </label>
              ))}
            </div>
          )}
          {progress && (
            <div className="flex shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-3 py-1">
              <Loader2 size={12} className="animate-spin text-[var(--accent)]" />
              <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                {t('development.database.query.executing', { current: progress.current, total: progress.total })}
              </span>
              <div className="h-1 flex-1 overflow-hidden rounded-full bg-[var(--bg-inset)]">
                <div className="h-full rounded-full bg-[var(--accent)] transition-all" style={{ width: `${(progress.current / progress.total) * 100}%` }} />
              </div>
            </div>
          )}
        </div>

        <div className="flex min-h-0 flex-1 flex-col">
          {error && <div role="alert" className="shrink-0 border-b border-[var(--danger)]/30 bg-[var(--danger-soft)] px-3 py-1.5 text-[length:var(--text-12)] text-[var(--danger)]">{error}</div>}
          {results.length > 0 && (
            <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-2 py-1">
              <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
                {results.map((result, index) => (
                  <Button
                    key={index}
                    variant={index === activeResult ? 'primary' : 'ghost'}
                    size="sm"
                    onClick={() => selectResult(index)}
                    aria-pressed={index === activeResult}
                    title={t('development.database.query.result_meta', {
                      n: index + 1,
                      rows: result.rows.length,
                      ms: result.durationMs,
                    })}
                  >
                    {t('development.database.query.result', { n: index + 1 })}
                    <span className="ml-1 opacity-70">{result.columns.length} {t('development.database.query.cols')}</span>
                    {result.rows.length > 0 && <span className="ml-1 opacity-70">{t('development.database.query.result_rows', { count: result.rows.length })}</span>}
                    <span className="ml-1 tabular-nums opacity-60">{result.durationMs}{t('development.database.query.ms')}</span>
                    {typeof result.rowsAffected === 'number' && result.rowsAffected > 0 && <span className="ml-1 opacity-70">{t('development.database.query.affected', { count: result.rowsAffected })}</span>}
                  </Button>
                ))}
              </div>
              {active && (
                <Button variant="secondary" size="sm" onClick={() => setSqlOpen((value) => !value)} aria-pressed={sqlOpen}>
                  <Code2 size={14} />
                  {t('development.database.grid.show_sql')}
                </Button>
              )}
              {active && <ExportPanel columns={active.columns} rows={filteredRows} pageRows={active.rows} tableName={resultTableName(executedSql) ?? t('development.database.query.result_name', { n: activeResult + 1 })} selectedRows={selectedRows} truncated={Boolean(active.truncated)} maskSensitive={maskSensitive} />}
              {active && <AggregatePanel columns={active.columns} rows={filteredRows} selectedRows={selectedRows} />}
              {active?.truncated && (
                <span className="shrink-0 rounded bg-[var(--warning-soft)] px-1.5 py-0.5 text-[length:var(--text-11)] text-[var(--warning)]">
                  {t('development.database.query.truncated', { rows: capabilities.maxResultRows, size: capabilities.maxResultBytes / (1024 * 1024) })}
                </span>
              )}
              {queryInsights?.slow && (
                <span role="status" className="shrink-0 rounded bg-[var(--warning-soft)] px-1.5 py-0.5 text-[length:var(--text-11)] text-[var(--warning)]">
                  {t('development.database.query.slow')}
                </span>
              )}
              <QueryStatsPanel history={history} />
              {active && (
                <span data-query-metrics className="shrink-0 pl-2 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                  {filteredRows.length.toLocaleString()} {t('development.database.query.rows')} · {active.durationMs}{t('development.database.query.ms')}
                  {rowsRead !== null && <> · {t('development.database.query.rows_read', { count: rowsRead })}</>}
                  {rowsWritten !== null && <> · {t('development.database.query.rows_written', { count: rowsWritten })}</>}
                  {changes !== null && <> · {t('development.database.query.affected', { count: changes })}</>}
                </span>
              )}
            </div>
          )}
          {sqlOpen && executedSql && (
            <div className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-2 py-1.5">
              <pre className="max-h-32 overflow-auto font-mono text-[length:var(--text-11)] leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap break-all">{executedSql}</pre>
            </div>
          )}
          {chartOpen && active && (
            <div className="h-64 shrink-0 overflow-hidden border-b border-[var(--border-subtle)] bg-[var(--bg-base)]">
              <ResultChart columns={active.columns} rows={filteredRows} className="h-full" />
            </div>
          )}
          {active && (
            <div className="flex shrink-0 items-center gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-2 py-1.5">
              <div className="relative min-w-0 flex-1">
                <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-tertiary)]" />
                <Input
                  value={resultSearch}
                  onChange={(event) => {
                    setResultSearch(event.target.value)
                    setSelectedRows(new Set())
                    setDetailRow(null)
                  }}
                  onKeyDown={(event) => { if (isImeComposing(event)) return; if (event.key === 'Escape') setResultSearch('') }}
                  placeholder={t('development.database.query.search_result', { n: activeResult + 1, cols: active.columns.length })}
                  className="h-8 pl-8 pr-8 text-[length:var(--text-11)]"
                />
                {resultSearch && (
                  <button type="button" onClick={() => setResultSearch('')} aria-label={t('development.database.common.clear')} className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-[var(--text-tertiary)]">
                    <X size={12} />
                  </button>
                )}
              </div>
            </div>
          )}
          <div className="relative min-h-0 flex-1">
            <div className="absolute inset-0">
              {active ? (
                isExplainPlanResult(active.columns) ? (
                  <ExplainPlanView rows={toExplainPlanRows(active.rows)} sql={executedSql} className="h-full" />
                ) : (
                  <ResultGrid
                    columns={active.columns}
                    rows={filteredRows}
                    selectedRows={selectedRows}
                    onSelectionChange={setSelectedRows}
                    selectedRow={detailRow}
                    onRowClick={selectDetailRow}
                    layoutKey={`query:${connectionId}`}
                    maskSensitive={maskSensitive}
                  />
                )
              ) : (
                <div className="flex h-full flex-col items-center justify-center gap-1 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">
                  <span>{running ? t('development.database.query.executing_hint') : t('development.database.query.result_placeholder')}</span>
                  {!running && (
                    <span className="text-[length:var(--text-11)] text-[var(--text-quaternary)]">
                      {t('development.database.query.row_cap', { rows: capabilities.maxResultRows, size: capabilities.maxResultBytes / (1024 * 1024) })}
                    </span>
                  )}
                </div>
              )}
            </div>
            <QuerySnippetsDialog
              open={snippetsOpen}
              onClose={() => setSnippetsOpen(false)}
              onPick={(text) => {
                snippetSeq.current += 1
                setInsertRequest({ text, nonce: snippetSeq.current })
                setSnippetsOpen(false)
              }}
            />
            <StructurePeekDialog open={peekOpen} tables={schemaModel.tables} onClose={() => setPeekOpen(false)} onOpenSql={(text) => { if (onOpenSql) onOpenSql(text); else setSql(text) }} />
            {detail !== null && detailRow !== null && (
              <div className="absolute inset-y-0 right-0 z-20 w-[85vw] max-w-sm">
                <RowDetailPanel
                  columns={active?.columns ?? []}
                  row={detail}
                  title={t('development.database.query.row_detail', { n: activeResult + 1, row: detailRow + 1 })}
                  onClose={() => setDetailRow(null)}
                />
              </div>
            )}
          </div>
        </div>
      </div>

      {!isMobile && anyPanelMounted && (
        <aside aria-label={t('development.database.query.ai_panel')} className={cn('relative z-20 w-[360px] shrink-0 flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-base)]', sidePanel ? 'flex' : 'hidden')}>
          {sidePanelControls}
          {sidePanelContent}
        </aside>
      )}

      <Drawer
        open={isMobile && sidePanel !== null}
        onClose={() => setSidePanel(null)}
        title={t('development.database.query.ai_panel')}
        width={360}
        bodyClassName="flex min-h-0 flex-1 flex-col overflow-hidden p-0"
      >
        {sidePanelControls}
        {sidePanelContent}
      </Drawer>

      <QueryHistoryPanel
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        anchor={moreAnchor}
        suspended={settingsOpen}
        historySearch={historySearch}
        setHistorySearch={setHistorySearch}
        history={history}
        filteredHistory={filteredHistory}
        isLocal={isLocal}
        connectionId={connectionId}
        onError={onError}
        setHistory={setHistory}
        setSql={setSql}
        onOpenSettings={() => { setHistoryOpen(false); setSettingsOpen(true) }}
      />

      <QuerySavedQueriesPanel
        open={savedOpen}
        onClose={() => setSavedOpen(false)}
        anchor={moreAnchor}
        suspended={saveOpen || renameNamespace !== null || groupConfirm}
        groups={groups}
        saved={saved}
        libraryInput={libraryInput}
        onRenameGroup={(group) => setRenameNamespace({ old: group, value: group })}
        onDeleteGroup={(group) => void deleteGroup(group)}
        onOpenQuery={openSavedQuery}
        onToggleFavorite={toggleSavedFavorite}
        onEditSaved={openSaveQuery}
        onRemoveSaved={(item) => void removeSaved(item)}
        onExport={exportLibrary}
        onImportFile={(file) => void importLibrary(file)}
      />

      <QueryLibraryDialogs
        saveOpen={saveOpen}
        setSaveOpen={setSaveOpen}
        editingSaved={editingSaved}
        saveName={saveName}
        setSaveName={setSaveName}
        saveNamespace={saveNamespace}
        setSaveNamespace={setSaveNamespace}
        saveParameters={saveParameters}
        setSaveParameters={setSaveParameters}
        placeholders={placeholders}
        sql={sql}
        saveQuery={saveQuery}
        renameNamespace={renameNamespace}
        setRenameNamespace={setRenameNamespace}
        renameGroup={renameGroup}
        settingsOpen={settingsOpen}
        setSettingsOpen={setSettingsOpen}
        historyLimited={historyLimited}
        setHistoryLimited={setHistoryLimited}
        saveHistoryLimit={saveHistoryLimit}
      />

      <TaskTemplatesDialog
        open={templatesOpen}
        onClose={() => setTemplatesOpen(false)}
        sql={sql}
        connectionId={connectionId}
        canSchedule={!isLocal}
        onLoad={setSql}
        onRun={async (nextSql) => { setSql(nextSql); await execute(nextSql) }}
      />

      <DatabaseDumpDialog
        open={restoreOpen}
        mode="restore"
        driver={driver}
        schema={schemaModel}
        connectionName={driver.label}
        ensureWritable={ensureWritable}
        onSchemaChanged={onSchemaChanged}
        onClose={() => setRestoreOpen(false)}
        onError={onError}
      />
    </div>);
}
