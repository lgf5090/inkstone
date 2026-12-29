/** Dedicated worker running beat/energy analysis off the player's render thread. */
import { analyzeBeatSamples } from './beat-analysis'

type RequestMessage =
  | { id: number; kind: 'analyze'; samples: Float32Array[]; sampleRate: number }
  | { id: number; kind: 'dispose' }

interface WorkerScope {
  onmessage: ((event: MessageEvent<RequestMessage>) => void) | null
  postMessage: (message: unknown) => void
}

const scope = self as unknown as WorkerScope

scope.onmessage = (event: MessageEvent<RequestMessage>) => {
  const request = event.data
  try {
    if (request.kind === 'analyze') {
      const analysis = analyzeBeatSamples(request.samples, request.sampleRate)
      scope.postMessage({ id: request.id, ok: true, result: analysis })
    }
  } catch (error) {
    scope.postMessage({ id: request.id, ok: false, error: error instanceof Error ? error.message : String(error) })
  }
}
