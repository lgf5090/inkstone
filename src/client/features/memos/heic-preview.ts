const MAX_CONCURRENT_CONVERSIONS = 2
const MAX_CACHED_PREVIEWS = 8

const previews = new Map<string, Promise<Blob>>()
const waiting: Array<() => void> = []
let active = 0
let decoderRequest: Promise<typeof import('heic-to/csp')> | null = null

export function convertHeicPreview(url: string): Promise<Blob> {
  const cached = previews.get(url)
  if (cached) {
    previews.delete(url)
    previews.set(url, cached)
    return cached
  }
  const promise = runConversion(url)
  previews.set(url, promise)
  void promise.catch(() => {
    if (previews.get(url) === promise) previews.delete(url)
  })
  while (previews.size > MAX_CACHED_PREVIEWS) {
    const oldest = previews.keys().next().value
    if (!oldest) break
    previews.delete(oldest)
  }
  return promise
}

async function runConversion(url: string): Promise<Blob> {
  const release = await acquireSlot()
  try {
    const response = await fetch(url)
    if (!response.ok) throw new Error(`HEIC download failed with HTTP ${response.status}`)
    const blob = await response.blob()
    const { heicTo } = await loadDecoder()
    return await heicTo({ blob, type: 'image/jpeg', quality: 0.82 })
  } finally {
    release()
  }
}

function loadDecoder(): Promise<typeof import('heic-to/csp')> {
  if (!decoderRequest) {
    decoderRequest = import('heic-to/csp').catch((error: unknown) => {
      decoderRequest = null
      throw error
    })
  }
  return decoderRequest
}

function acquireSlot(): Promise<() => void> {
  return new Promise((resolve) => {
    const grant = (): void => {
      active += 1
      resolve(() => {
        active -= 1
        const next = waiting.shift()
        next?.()
      })
    }
    if (active < MAX_CONCURRENT_CONVERSIONS) grant()
    else waiting.push(grant)
  })
}
