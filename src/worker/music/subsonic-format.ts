/** OpenSubsonic JSON/XML envelope rendering with strict XML escaping. */
export const SUBSONIC_VERSION = '1.16.1'
export const SUBSONIC_SERVER_VERSION = '0.8.0'
export const SUBSONIC_SERVER_TYPE = 'inkstone'

export interface SubsonicEnvelopeMeta {
  version?: string
  type?: string
  serverVersion?: string
  openSubsonic?: boolean
}

export function escapeXmlText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function isXmlPrimitive(value: unknown): value is string | number | boolean {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
}

function xmlElement(name: string, value: unknown): string {
  if (value === null || value === undefined) return ''
  if (Array.isArray(value)) {
    return value.map((item) => xmlElement(name, item)).join('')
  }
  if (!isXmlPrimitive(value)) {
    if (typeof value !== 'object') return ''
    const attrs: string[] = []
    const children: string[] = []
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (entry === null || entry === undefined) continue
      if (isXmlPrimitive(entry)) {
        attrs.push(` ${key}="${escapeXmlText(String(entry))}"`)
      } else if (Array.isArray(entry)) {
        for (const item of entry) children.push(xmlElement(key, item))
      } else if (typeof entry === 'object') {
        children.push(xmlElement(key, entry))
      }
    }
    return children.length > 0
      ? `<${name}${attrs.join('')}>${children.join('')}</${name}>`
      : `<${name}${attrs.join('')}/>`
  }
  return `<${name}>${escapeXmlText(String(value))}</${name}>`
}

export function subsonicResponse(
  payload: Record<string, unknown>,
  format: string | undefined,
  status: 'ok' | 'failed' = 'ok',
  error?: { code: number; message: string },
): Response {
  const body: Record<string, unknown> = {
    status,
    version: SUBSONIC_VERSION,
    type: SUBSONIC_SERVER_TYPE,
    serverVersion: SUBSONIC_SERVER_VERSION,
    openSubsonic: true,
    ...(error ? { error } : {}),
    ...payload,
  }
  if ((format ?? '').toLowerCase() === 'json') {
    return new Response(JSON.stringify({ 'subsonic-response': body }), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    })
  }
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n${xmlElement('subsonic-response', body)}`
  return new Response(xml, {
    status: 200,
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  })
}

export function subsonicError(
  format: string | undefined,
  code: number,
  message: string,
): Response {
  return subsonicResponse({}, format, 'failed', { code, message })
}
