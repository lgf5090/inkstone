import { executeScript, type ScriptLog, type ScriptVmResult } from './script-vm'
import type { ScriptContext, TestResult } from '@shared/development/api-tester/types'

interface WorkerRequest {
  id: number
  mode: 'pre' | 'tests'
  script: string
  context: ScriptContext
}

interface WorkerReply {
  id: number
  result?: ScriptVmResult
  error?: string
}

let worker: Worker | null = null
let sequence = 0
const pending = new Map<number, { resolve: (value: ScriptVmResult) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>()

/** Drops the worker and everything still waiting on it, so the next run starts from a healthy one. */
function discardWorker(reason: string): void {
  for (const [id, entry] of pending) {
    clearTimeout(entry.timer)
    entry.reject(new Error(reason))
    pending.delete(id)
  }
  worker?.terminate()
  worker = null
}

function ensureWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null
  if (worker) return worker
  worker = new Worker(new URL('./script.worker.ts', import.meta.url), { type: 'module' })
  worker.onmessage = (event: MessageEvent<WorkerReply>) => {
    const entry = pending.get(event.data.id)
    if (!entry) return
    pending.delete(event.data.id)
    clearTimeout(entry.timer)
    if (event.data.error) entry.reject(new Error(event.data.error))
    else if (event.data.result) entry.resolve(event.data.result)
    else entry.reject(new Error('The script sandbox returned no result'))
  }
  // A worker that errored is a dead one: keeping the reference would make every later run post into
  // the void and time out three seconds later instead of getting a fresh sandbox.
  worker.onerror = (event) => {
    discardWorker(event.message || 'The script sandbox failed')
  }
  return worker
}

/** Frees the QuickJS worker. The module calls this on unmount so the WASM heap does not outlive it. */
export function disposeScriptSandbox(): void {
  discardWorker('The script sandbox was disposed')
}

async function run(mode: 'pre' | 'tests', script: string, context: ScriptContext): Promise<ScriptVmResult> {
  const target = ensureWorker()
  if (!target) return executeScript({ script, mode, context })
  const id = ++sequence
  return new Promise<ScriptVmResult>((resolve, reject) => {
    const timer = setTimeout(() => {
      // The sandbox is still busy with this script, so nothing that follows can be trusted from it.
      discardWorker('The script timed out')
    }, 3_000)
    pending.set(id, { resolve, reject, timer })
    target.postMessage({ id, mode, script, context } satisfies WorkerRequest)
  })
}

/**
 * Runs a script and answers with a result either way. A sandbox that could not run the script at all
 * — a timeout, a dead worker, a missing reply — is the script failing, not the send failing, so the
 * caller gets the same `error` shape it already handles instead of an unhandled rejection that would
 * leave the tab spinning.
 */
async function runForCaller(mode: 'pre' | 'tests', script: string, context: ScriptContext): Promise<ScriptVmResult> {
  try {
    return await run(mode, script, context)
  } catch (error) {
    return {
      variables: context.variables,
      env: context.environment,
      globals: context.globals ?? {},
      collectionVariables: context.collectionVariables ?? {},
      tests: [],
      logs: [],
      logsTruncated: false,
      envSetKeys: [],
      envUnsetKeys: [],
      globalSetKeys: [],
      globalUnsetKeys: [],
      collectionSetKeys: [],
      collectionUnsetKeys: [],
      variableSetKeys: [],
      variableUnsetKeys: [],
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

export interface PreScriptResult {
  headers?: ScriptContext['request']['headers']
  params?: ScriptContext['request']['params']
  body?: string
  variables: Record<string, string>
  env: Record<string, string>
  globals: Record<string, string>
  collectionVariables: Record<string, string>
  logs: ScriptLog[]
  logsTruncated: boolean
  envSetKeys: string[]
  envUnsetKeys: string[]
  globalSetKeys: string[]
  globalUnsetKeys: string[]
  collectionSetKeys: string[]
  collectionUnsetKeys: string[]
  variableSetKeys: string[]
  variableUnsetKeys: string[]
  error?: string
}

export interface TestsResult {
  results: TestResult[]
  variables: Record<string, string>
  env: Record<string, string>
  globals: Record<string, string>
  collectionVariables: Record<string, string>
  logs: ScriptLog[]
  logsTruncated: boolean
  envSetKeys: string[]
  envUnsetKeys: string[]
  globalSetKeys: string[]
  globalUnsetKeys: string[]
  collectionSetKeys: string[]
  collectionUnsetKeys: string[]
  variableSetKeys: string[]
  variableUnsetKeys: string[]
  error?: string
}

export async function runPreScript(script: string, context: ScriptContext): Promise<PreScriptResult> {
  if (!script.trim()) {
    return {
      variables: context.variables,
      env: context.environment,
      globals: context.globals ?? {},
      collectionVariables: context.collectionVariables ?? {},
      logs: [],
      logsTruncated: false,
      envSetKeys: [],
      envUnsetKeys: [],
      globalSetKeys: [],
      globalUnsetKeys: [],
      collectionSetKeys: [],
      collectionUnsetKeys: [],
      variableSetKeys: [],
      variableUnsetKeys: [],
    }
  }
  const result = await runForCaller('pre', script, context)
  return {
    headers: result.headers,
    params: result.params,
    body: result.body,
    variables: result.variables,
    env: result.env,
    globals: result.globals,
    collectionVariables: result.collectionVariables,
    logs: result.logs,
    logsTruncated: result.logsTruncated,
    envSetKeys: result.envSetKeys,
    envUnsetKeys: result.envUnsetKeys,
    globalSetKeys: result.globalSetKeys,
    globalUnsetKeys: result.globalUnsetKeys,
    collectionSetKeys: result.collectionSetKeys,
    collectionUnsetKeys: result.collectionUnsetKeys,
    variableSetKeys: result.variableSetKeys,
    variableUnsetKeys: result.variableUnsetKeys,
    error: result.error,
  }
}

export async function runTests(script: string, context: ScriptContext): Promise<TestsResult> {
  if (!script.trim()) {
    return {
      results: [],
      variables: context.variables,
      env: context.environment,
      globals: context.globals ?? {},
      collectionVariables: context.collectionVariables ?? {},
      logs: [],
      logsTruncated: false,
      envSetKeys: [],
      envUnsetKeys: [],
      globalSetKeys: [],
      globalUnsetKeys: [],
      collectionSetKeys: [],
      collectionUnsetKeys: [],
      variableSetKeys: [],
      variableUnsetKeys: [],
    }
  }
  const result = await runForCaller('tests', script, context)
  return {
    results: result.tests,
    variables: result.variables,
    env: result.env,
    globals: result.globals,
    collectionVariables: result.collectionVariables,
    logs: result.logs,
    logsTruncated: result.logsTruncated,
    envSetKeys: result.envSetKeys,
    envUnsetKeys: result.envUnsetKeys,
    globalSetKeys: result.globalSetKeys,
    globalUnsetKeys: result.globalUnsetKeys,
    collectionSetKeys: result.collectionSetKeys,
    collectionUnsetKeys: result.collectionUnsetKeys,
    variableSetKeys: result.variableSetKeys,
    variableUnsetKeys: result.variableUnsetKeys,
    error: result.error,
  }
}