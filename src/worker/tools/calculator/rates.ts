import type { CurrencyRates } from '@shared/tools/calculator/types'

const ECB_URL = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml'
const MAX_RESPONSE_BYTES = 512 * 1024
const MIN_RATE_COUNT = 10

function attributes(tag: string): Record<string, string> {
  const result: Record<string, string> = {}
  for (const match of tag.matchAll(/([A-Za-z][\w-]*)\s*=\s*['"]([^'"]*)['"]/g)) {
    result[match[1]] = match[2]
  }
  return result
}

export function parseEcbRates(xml: string): CurrencyRates {
  const rates: Record<string, number> = { EUR: 1 }
  const cubePattern = /<Cube\b[^>]*>/g
  let date: string | undefined
  for (const match of xml.matchAll(cubePattern)) {
    const attrs = attributes(match[0])
    if (attrs.time && !date) date = attrs.time
    const currency = attrs.currency
    const rateText = attrs.rate
    if (!currency || !rateText) continue
    if (!/^[A-Z]{3}$/.test(currency) || !/^\d+(?:\.\d+)?$/.test(rateText)) continue
    const rate = Number(rateText)
    if (Number.isFinite(rate) && rate > 0) rates[currency] = rate
  }
  const count = Object.keys(rates).length
  if (count < MIN_RATE_COUNT) throw new Error(`ECB returned only ${count} rates`)
  const fetchedAt = date ? Date.parse(`${date}T00:00:00Z`) : Date.now()
  return {
    base: 'EUR',
    rates,
    fetchedAt: Number.isFinite(fetchedAt) ? fetchedAt : Date.now(),
    cachedAt: Date.now(),
    stale: false,
    source: 'ECB',
  }
}

async function readLimitedText(response: Response, limitBytes: number): Promise<string> {
  const declared = Number(response.headers?.get?.('content-length'))
  if (Number.isFinite(declared) && declared > limitBytes) throw new Error('ECB response is too large')
  if (!response.body) {
    const text = await response.text()
    if (new TextEncoder().encode(text).byteLength > limitBytes) throw new Error('ECB response is too large')
    return text
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (!value) continue
    total += value.byteLength
    if (total > limitBytes) {
      await reader.cancel()
      throw new Error('ECB response is too large')
    }
    chunks.push(value)
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(merged)
}

let inflight: Promise<CurrencyRates> | null = null

async function loadEcbRates(): Promise<CurrencyRates> {
  const response = await fetch(ECB_URL, {
    headers: { accept: 'application/xml,text/xml' },
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  })
  if (!response.ok) throw new Error(`ECB responded ${response.status}`)
  const xml = await readLimitedText(response, MAX_RESPONSE_BYTES)
  return parseEcbRates(xml)
}

export function fetchEcbRates(): Promise<CurrencyRates> {
  if (inflight) return inflight
  inflight = loadEcbRates().finally(() => {
    inflight = null
  })
  return inflight
}