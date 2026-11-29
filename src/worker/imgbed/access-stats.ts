import type { ImgbedFile } from '@shared/imgbed/model'

/** One in ten successful GETs is written and weighted by ten, bounding D1 writes on image-heavy pages. */
export const IMGBED_ACCESS_SAMPLE_DENOMINATOR = 10

function hashString(value: string): number {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index++) {
    hash = Math.imul(hash ^ value.charCodeAt(index), 0x01000193) >>> 0
  }
  return hash
}

export function shouldSampleAccess(requestKey: string, denominator = IMGBED_ACCESS_SAMPLE_DENOMINATOR): boolean {
  return denominator > 0 && hashString(requestKey) % denominator === 0
}

export function servedBytes(response: Response, file: ImgbedFile): number {
  const lengthHeader = response.headers.get('content-length')
  const declared = lengthHeader === null ? Number.NaN : Number(lengthHeader)
  if (Number.isSafeInteger(declared) && declared >= 0) return declared
  const contentRange = response.headers.get('content-range') ?? ''
  const range = /^bytes (\d+)-(\d+)\/\d+$/.exec(contentRange)
  if (range) return Number(range[2]) - Number(range[1]) + 1
  if (response.status === 206) return 0
  return file.isChunked
    ? (file.parts ?? []).reduce((sum, part) => sum + Number(part.size ?? 0), 0)
    : file.sizeBytes
}
