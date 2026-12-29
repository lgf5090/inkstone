/** Dedicated worker offloading metadata parsing, cover normalization and file hashing. */
import { parseUploadMetadataLocal } from './upload-metadata-local'
import { prepareUploadCoverCore } from './upload-cover-core'
import { sha256HexOfBlob } from './upload-hash'

type RequestMessage =
  | { id: number; kind: 'metadata'; file: File }
  | { id: number; kind: 'cover'; blob: Blob }
  | { id: number; kind: 'hash'; file: Blob }

interface WorkerScope {
  onmessage: ((event: MessageEvent<RequestMessage>) => void) | null
  postMessage: (message: unknown) => void
}

const scope = self as unknown as WorkerScope

scope.onmessage = (event: MessageEvent<RequestMessage>) => {
  const request = event.data
  void (async () => {
    try {
      let result: unknown
      if (request.kind === 'metadata') result = await parseUploadMetadataLocal(request.file)
      else if (request.kind === 'cover') result = await prepareUploadCoverCore(request.blob)
      else result = await sha256HexOfBlob(request.file)
      scope.postMessage({ id: request.id, ok: true, result })
    } catch (error) {
      scope.postMessage({ id: request.id, ok: false, error: error instanceof Error ? error.message : String(error) })
    }
  })()
}
