import { evaluateDocument, type TextCalcEvaluation, type TextCalcSettings } from './engine'

const EVALUATION_TIMEOUT_MS = 400
let nextRequestId = 0
let activeWorker: Worker | null = null

interface WorkerResponse {
  id: number
  ok: boolean
  result?: TextCalcEvaluation
  error?: string
}

export interface TextCalcRunOutcome {
  evaluation: TextCalcEvaluation
  timeout: boolean
  failed: boolean
}

function emptyEvaluation(): TextCalcEvaluation {
  return { lines: [], lastValue: null, limit: null, evaluatedCount: 0 }
}

function terminateWorker(): void {
  activeWorker?.terminate()
  activeWorker = null
}

function ensureWorker(): Worker {
  if (!activeWorker) {
    activeWorker = new Worker(new URL('./evaluation-worker.ts', import.meta.url), { type: 'module' })
  }
  return activeWorker
}

export function disposeTextCalcWorker(): void {
  terminateWorker()
}

export function evaluateTextCalc(text: string, settings: TextCalcSettings): Promise<TextCalcRunOutcome> {
  if (typeof Worker === 'undefined') {
    try {
      return Promise.resolve({ evaluation: evaluateDocument(text, settings), timeout: false, failed: false })
    } catch {
      return Promise.resolve({ evaluation: emptyEvaluation(), timeout: false, failed: true })
    }
  }
  let worker: Worker
  try {
    worker = ensureWorker()
  } catch {
    return Promise.resolve({ evaluation: emptyEvaluation(), timeout: false, failed: true })
  }
  const id = ++nextRequestId
  return new Promise((resolve) => {
    let settled = false
    const cleanup = () => {
      worker.removeEventListener('message', onMessage)
      worker.removeEventListener('error', onError)
      window.clearTimeout(timer)
    }
    const finish = (outcome: TextCalcRunOutcome) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(outcome)
    }
    const onMessage = (event: MessageEvent<WorkerResponse>) => {
      if (event.data.id !== id) return
      if (event.data.ok && event.data.result) finish({ evaluation: event.data.result, timeout: false, failed: false })
      else finish({ evaluation: emptyEvaluation(), timeout: false, failed: true })
    }
    const onError = () => {
      if (activeWorker === worker) terminateWorker()
      finish({ evaluation: emptyEvaluation(), timeout: false, failed: true })
    }
    const timer = window.setTimeout(() => {
      if (activeWorker === worker) terminateWorker()
      finish({ evaluation: emptyEvaluation(), timeout: true, failed: false })
    }, EVALUATION_TIMEOUT_MS)
    worker.addEventListener('message', onMessage)
    worker.addEventListener('error', onError)
    worker.postMessage({ id, text, settings })
  })
}