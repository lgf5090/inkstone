import { ApiError } from '../../../lib/errors'

const DOH_ENDPOINTS = [
  'https://dns.google/resolve',
  'https://cloudflare-dns.com/dns-query',
] as const

const DOH_TIMEOUT_MS = 10_000
const DOH_MAX_BYTES = 32 * 1024
const NXDOMAIN = 3

export interface DohAnswer {
  name: string
  type: number
  data: string
}

function parseAnswers(text: string, type: 'TXT' | 'CNAME'): string[] | null {
  const payload = JSON.parse(text) as { Answer?: unknown; Status?: unknown }
  if (Array.isArray(payload.Answer)) {
    return (payload.Answer as DohAnswer[])
      .filter((answer) => answer && answer.type === (type === 'TXT' ? 16 : 5) && typeof answer.data === 'string')
      .map((answer) => answer.data.replace(/^"|"$/g, '').replace(/"\s*"$/g, ''))
  }
  if (payload.Status === 0 || payload.Status === NXDOMAIN) return []
  throw new Error(`DoH status ${typeof payload.Status === 'number' ? payload.Status : 'unknown'}`)
}

async function queryEndpoint(endpoint: string, name: string, type: 'TXT' | 'CNAME'): Promise<string[]> {
  const url = new URL(endpoint)
  url.searchParams.set('name', name)
  url.searchParams.set('type', type)
  const response = await fetch(url, {
    headers: { Accept: 'application/dns-json' },
    redirect: 'manual',
    signal: AbortSignal.timeout(DOH_TIMEOUT_MS),
  })
  if (!response.ok) throw new Error(`DoH HTTP ${response.status}`)
  const text = await response.text()
  if (text.length > DOH_MAX_BYTES) throw new Error('DoH response too large')
  return parseAnswers(text, type) ?? []
}

export async function queryDns(name: string, type: 'TXT' | 'CNAME', override?: string): Promise<string[]> {
  const endpoints = override ? [override] : DOH_ENDPOINTS
  const attempts = endpoints.map(async (endpoint) => {
    try {
      return await queryEndpoint(endpoint, name, type)
    } catch (error) {
      let host = 'override'
      try {
        host = new URL(endpoint).host
      } catch {
        host = 'invalid'
      }
      console.warn('[certhub] DNS over HTTPS query failed:', host, error instanceof Error ? error.name : 'unknown')
      throw error
    }
  })
  try {
    return await Promise.any(attempts)
  } catch (error) {
    const failures = error instanceof AggregateError ? error.errors.length : 1
    throw new ApiError(502, 'dns_network', `DNS over HTTPS lookup failed after ${failures} attempt(s)`)
  }
}

export function assertDnsName(value: string): string {
  if (!/^[a-z0-9._-]{1,253}$/i.test(value)) throw ApiError.badRequest('The DNS name is not valid')
  return value
}