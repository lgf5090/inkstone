import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import { AlertCircle, CheckCircle2, Download, Loader2, Play, Square, Upload, XCircle } from 'lucide-react'
import type { CollectionNode, TestResult } from '@shared/development/api-tester/types'
import { Modal } from '../../../../components/overlay'
import { Button } from '../../../../components/primitives'
import { Checkbox, Input, Textarea } from '../../../../components/form'
import { t } from '../../../../lib/i18n'
import { cn } from '../../../../lib/cn'
import { variableRecord, type Variable } from '../lib/variables'
import { variablesForNode } from '../lib/inheritance'
import { downloadBlob, downloadJson } from '../lib/download'
import { beginRequest, endRequest } from '../lib/inflight'
import { attemptPassed, buildJunitXml, parseDataRows, type RunnerAttempt } from '../lib/runner-data'
import {
  applyCollectionChanges,
  applyEnvironmentChanges,
  applyGlobalChanges,
  emptyScopeWrites,
  recordScopeWrites,
  runNodePipeline,
  scopeWriteChanges,
} from '../send'
import { useApiTesterStore } from '../store'

/** The inflight slot a run registers under, so a workspace switch cancels it like any tab send. */
const RUNNER_INFLIGHT_ID = 'collection-runner'
const MAX_ITERATIONS = 50
const MAX_DELAY_MS = 10_000
const MAX_RETRIES = 5
const RETRY_BASE_DELAY_MS = 250
const MAX_RETRY_BACKOFF_MS = 4_000
const MAX_DATA_FILE_BYTES = 2 * 1024 * 1024

interface Row {
  nodeId: string
  name: string
  method: string
  url: string
  status: number
  durationMs: number
  error?: string
  tests?: { results: TestResult[]; error?: string }
  state: 'pending' | 'running' | 'done' | 'skipped'
  attempts: number
}

type RowOutcome = Pick<Row, 'state' | 'status' | 'durationMs' | 'error' | 'tests'>

function rowPassed(row: Pick<Row, 'error' | 'status' | 'tests'>): boolean {
  return attemptPassed(row)
}

function collectRequests(nodes: CollectionNode[], folderId: string | null): CollectionNode[] {
  const out: CollectionNode[] = []
  const walk = (parentId: string | null) => {
    for (const node of nodes.filter((entry) => entry.parentId === parentId).sort((left, right) => left.order - right.order)) {
      if (node.type === 'request' && node.kind !== 'websocket' && node.request) out.push(node)
      else if (node.type === 'folder') walk(node.id)
    }
  }
  walk(folderId)
  return out
}

function clamped(text: string, fallback: number, min: number, max: number): number {
  const value = Number(text)
  if (!Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.round(value)))
}

/** Resolves on the timer or on abort, so a stop during the delay is immediate. */
function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    const timer = setTimeout(finish, ms)
    signal.addEventListener('abort', finish)
  })
}

function downloadReport(report: unknown): void {
  downloadJson(`api-tester-run-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`, report)
}

function downloadJunit(folderName: string | null, attempts: readonly RunnerAttempt[]): void {
  const name = `api-tester-run-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.xml`
  downloadBlob(name, new Blob([buildJunitXml(folderName, attempts)], { type: 'application/xml' }))
}

/** Exponential backoff before a retry, bounded so a long run cannot stall on one request. */
function retryDelay(attempt: number): number {
  return Math.min(MAX_RETRY_BACKOFF_MS, RETRY_BASE_DELAY_MS * 2 ** attempt)
}

export function CollectionRunner({ open, onClose, folder }: { open: boolean; onClose: () => void; folder: CollectionNode | null }) {
  const nodes = useApiTesterStore((s) => s.state.nodes)
  const requests = useMemo(() => (folder ? collectRequests(nodes, folder.id) : []), [folder, nodes])
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [rows, setRows] = useState<Row[]>([])
  const [attempts, setAttempts] = useState<RunnerAttempt[]>([])
  const [iterations, setIterations] = useState('1')
  const [delay, setDelay] = useState('0')
  const [retriesText, setRetriesText] = useState('0')
  const [stopOnError, setStopOnError] = useState(false)
  const [persistEnvironment, setPersistEnvironment] = useState(true)
  const [dataText, setDataText] = useState('')
  const [dataFileError, setDataFileError] = useState<'size' | null>(null)
  const [running, setRunning] = useState(false)
  const [currentIndex, setCurrentIndex] = useState(-1)
  const [progress, setProgress] = useState({ current: 0, total: 0 })
  const abortRef = useRef<AbortController | null>(null)
  const wasOpen = useRef(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const data = useMemo(() => parseDataRows(dataText), [dataText])

  useEffect(() => {
    // Reset on the open transition only. `requests` is derived from the node list, and a run updates
    // that list as it goes (`lastStatus`), so keying the reset on it wiped the live run table.
    const opening = open && !wasOpen.current
    wasOpen.current = open
    if (!opening) return
    setSelected(new Set(requests.map((request) => request.id)))
    setRows([])
    setAttempts([])
    setRunning(false)
    setCurrentIndex(-1)
    setProgress({ current: 0, total: 0 })
    setDataFileError(null)
  }, [open, requests])

  const toggle = (id: string) => {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const stop = () => {
    abortRef.current?.abort()
    setRunning(false)
    setCurrentIndex(-1)
    setRows((current) => current.map((row) => (row.state === 'pending' || row.state === 'running' ? { ...row, state: 'skipped' } : row)))
  }

  const run = async () => {
    const targets = requests.filter((request) => selected.has(request.id))
    if (targets.length === 0) return
    // A data file decides how many rounds there are; the iteration field can ask for more, and the
    // rows cycle when it does.
    const rounds = Math.min(MAX_ITERATIONS, Math.max(clamped(iterations, 1, 1, MAX_ITERATIONS), data.rows.length))
    const gap = clamped(delay, 0, 0, MAX_DELAY_MS)
    const retries = clamped(retriesText, 0, 0, MAX_RETRIES)
    const saveEnvironment = persistEnvironment
    const total = targets.length * rounds
    setRunning(true)
    setAttempts([])
    setProgress({ current: 0, total })
    setRows(requests.map((request) => ({
      nodeId: request.id,
      name: request.name,
      method: request.request?.method ?? 'GET',
      url: request.request?.url ?? '',
      status: 0,
      durationMs: 0,
      state: selected.has(request.id) ? 'pending' : 'skipped',
      attempts: 0,
    })))
    const controller = beginRequest(RUNNER_INFLIGHT_ID)
    abortRef.current = controller
    const patch = (id: string, patchRow: (row: Row) => Row) =>
      setRows((current) => current.map((row) => (row.nodeId === id ? patchRow(row) : row)))
    // A run keeps script writes in memory and flushes them once at the end, so a 50-iteration run
    // does not persist the workspace state, its history and the environment table on every request.
    const envWrites = emptyScopeWrites()
    const globalWrites = emptyScopeWrites()
    const collectionWrites = emptyScopeWrites()
    const localWrites = emptyScopeWrites()
    const initialState = useApiTesterStore.getState().state
    let globals = variableRecord(initialState.globalVariables ?? [])
    let collectionVariables = variableRecord(initialState.collectionVariables ?? [])
    const lastStatuses = new Map<string, number>()
    let completed = 0
    let stopRun = false
    try {
      for (let round = 0; round < rounds && !controller.signal.aborted && !stopRun; round += 1) {
        // A data row becomes the variables of this iteration; an empty file means the environment alone.
        const row = data.rows.length > 0 ? data.rows[round % data.rows.length]! : null
        const dataVariables: Variable[] = row
          ? Object.entries(row).map(([key, value]) => ({ key, value, enabled: true }))
          : []
        for (const node of targets) {
          if (controller.signal.aborted || stopRun) break
          const method = node.request?.method ?? 'GET'
          setCurrentIndex(requests.findIndex((request) => request.id === node.id))
          let settled: RowOutcome | null = null
          let failedNode = false

          for (let attempt = 0; attempt <= retries && !controller.signal.aborted; attempt += 1) {
            patch(node.id, (current) => ({ ...current, state: 'running', attempts: current.attempts + 1 }))
            try {
              // The run reads the store on every step rather than the render-time snapshot: a workspace
              // switch cancels the run through inflight, and settings changed mid-run have to be honoured.
              const snapshot = useApiTesterStore.getState()
              const baseVariables = variablesForNode(snapshot.state, node)
              const touchedKeys = new Set([...envWrites.set, ...envWrites.unset])
              const overlayEntries = Object.entries(envWrites.values).map(([key, value]) => ({ key, value, enabled: true }))
              const localEntries = Object.entries(localWrites.values).map(([key, value]) => ({ key, value, enabled: true }))
              const variables = [
                ...localEntries,
                ...dataVariables,
                ...baseVariables.filter((variable) => !touchedKeys.has(variable.key)),
                ...overlayEntries,
              ]
              const environment = variableRecord(baseVariables)
              for (const key of envWrites.unset) delete environment[key]
              Object.assign(environment, envWrites.values)
              const outcome = await runNodePipeline(useApiTesterStore, node, {
                // Each lookup table keeps the same order: data row first, then folder/env/global. The
                // environment record never holds data columns, so `pm.environment.get` and
                // `pm.iterationData.get` answer from their own scope while `{{var}}` and
                // `pm.variables.get` see the row win.
                environment,
                variables,
                globals,
                collectionVariables,
                iterationData: row ?? undefined,
                iteration: round,
                iterationCount: rounds,
                persist: false,
                signal: controller.signal,
                settings: snapshot.state.settings,
              })
              if (controller.signal.aborted) break
              if (outcome.kind === 'preScriptError') {
                settled = { state: 'done', status: 0, durationMs: 0, error: t('development.apitester.pre_script_error_short', { msg: outcome.error }) }
                failedNode = true
                setAttempts((current) => [...current, {
                  nodeId: node.id,
                  name: node.name,
                  method,
                  iteration: round + 1,
                  attempt: attempt + 1,
                  status: 0,
                  durationMs: 0,
                  error: outcome.error,
                }])
                break
              }
              lastStatuses.set(node.id, outcome.result.status)
              recordScopeWrites(envWrites, outcome.environment, [...outcome.envWrites.set], [...outcome.envWrites.unset])
              recordScopeWrites(globalWrites, outcome.globals, [...outcome.globalWrites.set], [...outcome.globalWrites.unset])
              recordScopeWrites(collectionWrites, outcome.collectionVariables, [...outcome.collectionWrites.set], [...outcome.collectionWrites.unset])
              recordScopeWrites(localWrites, outcome.variableWrites.values, [...outcome.variableWrites.set], [...outcome.variableWrites.unset])
              globals = outcome.globals
              collectionVariables = outcome.collectionVariables
              const tests = outcome.tests ?? undefined
              const requestFailed = !attemptPassed({ status: outcome.result.status, error: outcome.result.error, tests })
              settled = {
                state: 'done',
                status: outcome.result.status,
                durationMs: outcome.result.durationMs,
                error: outcome.result.error,
                tests,
              }
              failedNode = requestFailed
              setAttempts((current) => [...current, {
                nodeId: node.id,
                name: node.name,
                method,
                iteration: round + 1,
                attempt: attempt + 1,
                status: outcome.result.status,
                durationMs: outcome.result.durationMs,
                error: outcome.result.error,
                tests,
              }])
              if (!requestFailed || attempt >= retries) break
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error)
              settled = { state: 'done', status: 0, durationMs: 0, error: message }
              failedNode = true
              setAttempts((current) => [...current, {
                nodeId: node.id,
                name: node.name,
                method,
                iteration: round + 1,
                attempt: attempt + 1,
                status: 0,
                durationMs: 0,
                error: message,
              }])
              if (attempt >= retries) break
            }
            if (!controller.signal.aborted) await wait(retryDelay(attempt), controller.signal)
          }

          if (controller.signal.aborted) break
          if (settled) patch(node.id, (current) => ({ ...current, ...settled }))
          completed += 1
          setProgress({ current: completed, total })
          if (failedNode && stopOnError) {
            stopRun = true
            break
          }
          if (gap > 0 && completed < total && !controller.signal.aborted) await wait(gap, controller.signal)
        }
      }
    } finally {
      const store = useApiTesterStore
      if (saveEnvironment && (envWrites.set.size > 0 || envWrites.unset.size > 0)) {
        const changes = scopeWriteChanges(envWrites)
        applyEnvironmentChanges(store, { env: changes.values, envSetKeys: changes.setKeys, envUnsetKeys: changes.unsetKeys })
      }
      if (saveEnvironment && (globalWrites.set.size > 0 || globalWrites.unset.size > 0)) {
        const changes = scopeWriteChanges(globalWrites)
        applyGlobalChanges(store, { globals: changes.values, globalSetKeys: changes.setKeys, globalUnsetKeys: changes.unsetKeys })
      }
      if (saveEnvironment && (collectionWrites.set.size > 0 || collectionWrites.unset.size > 0)) {
        const changes = scopeWriteChanges(collectionWrites)
        applyCollectionChanges(store, {
          collectionVariables: changes.values,
          collectionSetKeys: changes.setKeys,
          collectionUnsetKeys: changes.unsetKeys,
        })
      }
      if (lastStatuses.size > 0) {
        const now = Date.now()
        store.getState().patchState((state) => ({
          ...state,
          nodes: state.nodes.map((entry) => (lastStatuses.has(entry.id) ? { ...entry, lastStatus: lastStatuses.get(entry.id), updatedAt: now } : entry)),
        }))
      }
      endRequest(RUNNER_INFLIGHT_ID, controller)
      setRunning(false)
      setCurrentIndex(-1)
    }
  }

  const done = rows.filter((row) => row.state === 'done')
  const passed = done.filter((row) => rowPassed(row)).length
  const failed = done.filter((row) => !rowPassed(row)).length
  const totalMs = attempts.reduce((sum, attempt) => sum + attempt.durationMs, 0)
  const byId = new Map(rows.map((row) => [row.nodeId, row]))

  const exportReport = () => {
    downloadReport({
      folder: folder?.name ?? null,
      exportedAt: new Date().toISOString(),
      iterations: clamped(iterations, 1, 1, MAX_ITERATIONS),
      delayMs: clamped(delay, 0, 0, MAX_DELAY_MS),
      retries: clamped(retriesText, 0, 0, MAX_RETRIES),
      stopOnError,
      dataRows: data.rows.length,
      attempts,
      summary: { requests: done.length, passed, failed, attempts: attempts.length, totalMs },
    })
  }

  const exportJunit = () => {
    downloadJunit(folder?.name ?? null, attempts)
  }

  const onDataFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    if (file.size > MAX_DATA_FILE_BYTES) {
      setDataFileError('size')
      return
    }
    setDataFileError(null)
    setDataText(await file.text())
  }

  return (
    <Modal
      open={open}
      onClose={() => { if (running) stop(); onClose() }}
      dismissible={!running}
      title={`${t('development.apitester.runner_title')}${folder ? ` — ${folder.name}` : ''}`}
      description={t('development.apitester.runner_desc')}
      width={760}
    >
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] pb-2">
          <Checkbox
            checked={selected.size === requests.length && requests.length > 0}
            onChange={(next) => setSelected(next ? new Set(requests.map((request) => request.id)) : new Set())}
            disabled={running}
            ariaLabel={t('development.apitester.selected_count', { count: selected.size, total: requests.length })}
          />
          <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.apitester.selected_count', { count: selected.size, total: requests.length })}</span>
          <label className="flex items-center gap-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            {t('development.apitester.runner_iterations')}
            <Input
              value={iterations}
              onChange={(event) => setIterations(event.target.value)}
              aria-label={t('development.apitester.runner_iterations')}
              inputMode="numeric"
              density="sm"
              disabled={running}
              className="w-16 text-center font-mono text-[length:var(--text-11)]"
            />
          </label>
          <label className="flex items-center gap-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            {t('development.apitester.runner_delay')}
            <Input
              value={delay}
              onChange={(event) => setDelay(event.target.value)}
              aria-label={t('development.apitester.runner_delay')}
              inputMode="numeric"
              density="sm"
              disabled={running}
              className="w-20 text-center font-mono text-[length:var(--text-11)]"
            />
          </label>
          <label className="flex items-center gap-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            {t('development.apitester.runner_retries')}
            <Input
              value={retriesText}
              onChange={(event) => setRetriesText(event.target.value)}
              aria-label={t('development.apitester.runner_retries')}
              inputMode="numeric"
              density="sm"
              disabled={running}
              className="w-14 text-center font-mono text-[length:var(--text-11)]"
            />
          </label>
          <Checkbox
            checked={stopOnError}
            onChange={setStopOnError}
            label={t('development.apitester.runner_stop_on_error')}
            disabled={running}
            ariaLabel={t('development.apitester.runner_stop_on_error')}
          />
          <Checkbox
            checked={persistEnvironment}
            onChange={setPersistEnvironment}
            label={t('development.apitester.runner_persist_env')}
            disabled={running}
            ariaLabel={t('development.apitester.runner_persist_env')}
          />
          <div className="flex-1" />
          {running ? (
            <Button size="sm" variant="danger" className="gap-1" onClick={stop}><Square size={12} /> {t('development.apitester.stop')}</Button>
          ) : (
            <Button size="sm" className="gap-1" disabled={selected.size === 0} onClick={() => void run()}><Play size={12} /> {t('development.apitester.run_selected', { count: selected.size })}</Button>
          )}
        </div>

        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="secondary"
            className="gap-1"
            disabled={running}
            onClick={() => fileInputRef.current?.click()}
            aria-label={t('development.apitester.runner_load_file')}
          >
            <Upload size={12} /> {t('development.apitester.runner_load_file')}
          </Button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,.json,text/csv,application/json"
            className="sr-only"
            aria-label={t('development.apitester.runner_load_file')}
            tabIndex={-1}
            onChange={(event) => void onDataFile(event)}
          />
          <span className="text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{t('development.apitester.runner_data')}</span>
        </div>
        <Textarea
          value={dataText}
          onChange={(event) => setDataText(event.target.value)}
          aria-label={t('development.apitester.runner_data')}
          aria-invalid={data.error !== null || dataFileError !== null}
          placeholder={t('development.apitester.runner_data_placeholder')}
          disabled={running}
          spellCheck={false}
          className="min-h-[72px] resize-y font-mono text-[length:var(--text-11)]"
        />
        {dataFileError && (
          <p role="alert" className="text-[length:var(--text-10-5)] text-[var(--danger)]">
            {t('development.apitester.runner_file_too_large')}
          </p>
        )}
        {data.error && (
          <p role="alert" className="text-[length:var(--text-10-5)] text-[var(--danger)]">
            {t(data.error === 'csv' ? 'development.apitester.runner_data_invalid_csv' : 'development.apitester.runner_data_invalid_json')}
          </p>
        )}

        <div role="status" aria-live="polite" className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
          {progress.total > 0 && t('development.apitester.runner_progress', { current: progress.current, total: progress.total })}
        </div>

        <div className="max-h-[45vh] min-h-[180px] overflow-y-auto overscroll-contain">
          {requests.length === 0 ? (
            <p className="py-12 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('development.apitester.no_executable')}</p>
          ) : (
            requests.map((node, index) => {
              const row = byId.get(node.id)
              return (
                <div key={node.id} className={cn('flex items-center gap-2 border-b border-[var(--border-subtle)] px-1 py-1.5 text-[length:var(--text-11-5)]', running && currentIndex === index && 'bg-[var(--accent-softer)]')}>
                  <Checkbox checked={selected.has(node.id)} disabled={running} onChange={() => toggle(node.id)} ariaLabel={node.name} />
                  <span className="flex w-4 shrink-0 justify-center">
                    {running && currentIndex === index ? <Loader2 size={13} className="animate-spin text-[var(--accent)]" /> : row?.state === 'done' ? (
                      rowPassed(row) ? <CheckCircle2 size={13} className="text-[var(--success)]" /> : <XCircle size={13} className="text-[var(--danger)]" />
                    ) : row?.state === 'skipped' ? <span className="text-[var(--text-quaternary)]">—</span> : null}
                  </span>
                  <span className="w-12 shrink-0 font-mono font-semibold text-[var(--text-secondary)]">{node.request?.method ?? 'GET'}</span>
                  <span className="min-w-0 flex-1 truncate">{node.name}</span>
                  {row && row.attempts > 1 && <span className="shrink-0 font-mono text-[length:var(--text-10)] text-[var(--text-quaternary)]">×{row.attempts}</span>}
                  {row?.tests && row.tests.results.length > 0 && <span className="shrink-0 text-[length:var(--text-10)] text-[var(--text-tertiary)]">{t('development.apitester.tests_passed_count', { passed: row.tests.results.filter((test) => test.passed).length, total: row.tests.results.length })}</span>}
                  {row?.state === 'done' && <span className="w-16 shrink-0 text-right font-mono text-[length:var(--text-10)] text-[var(--text-tertiary)]">{row.durationMs} {t('development.apitester.ms')}</span>}
                  {row?.error && <AlertCircle size={12} className="shrink-0 text-[var(--danger)]" />}
                </div>
              )
            })
          )}
        </div>
        {done.length > 0 && (
          <div className="flex flex-wrap items-center gap-3 border-t border-[var(--border-subtle)] pt-2 text-[length:var(--text-11)]">
            <span className="text-[var(--text-tertiary)]">{t('development.apitester.executed_count', { count: done.length })}</span>
            <span className="text-[var(--text-tertiary)]">{t('development.apitester.runner_attempts', { count: attempts.length })}</span>
            <span className="text-[var(--success)]">{t('development.apitester.passed_count', { count: passed })}</span>
            <span className="text-[var(--danger)]">{t('development.apitester.failed_count', { count: failed })}</span>
            <span className="text-[var(--text-tertiary)]">{t('development.apitester.total_duration', { ms: totalMs })}</span>
            <div className="flex-1" />
            <Button size="sm" variant="secondary" className="gap-1" onClick={exportJunit}>
              <Download size={12} /> {t('development.apitester.runner_report_junit')}
            </Button>
            <Button size="sm" variant="secondary" className="gap-1" onClick={exportReport}>
              <Download size={12} /> {t('development.apitester.runner_export')}
            </Button>
          </div>
        )}
      </div>
    </Modal>
  )
}
