import { evaluateDocument, type TextCalcEvaluation, type TextCalcSettings } from './engine'

interface EvaluationRequest {
  id: number
  text: string
  settings: TextCalcSettings
}

interface EvaluationResponse {
  id: number
  ok: boolean
  result?: TextCalcEvaluation
  error?: string
}

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<EvaluationRequest>) => void) | null
  postMessage: (message: EvaluationResponse) => void
}

scope.onmessage = (event: MessageEvent<EvaluationRequest>) => {
  const { id, text, settings } = event.data
  try {
    scope.postMessage({ id, ok: true, result: evaluateDocument(text, settings) })
  } catch (error) {
    scope.postMessage({ id, ok: false, error: error instanceof Error ? error.message : 'textcalc-failed' })
  }
}