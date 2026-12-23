export interface RedactedError {
  name: string
  code: string
  status: number
  message: string
}

const SECRET_PAIR = /\b(authorization|cookie|password|secret|token)\s*[:=]\s*[^\s,;]+/gi
const EMAIL = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g
const TOKEN = /\b(crt_|cth_)[A-Za-z0-9._~+/-]+/gi
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/-]+/gi
const URL_IN_TEXT = /https?:\/\/[^\s"'<>]+/gi

function redactUrl(raw: string): string {
  try {
    const url = new URL(raw)
    return `${url.protocol}//${url.host}${url.pathname}`
  } catch {
    return '[url]'
  }
}

export function redactText(raw: string, maxLength = 160): string {
  const cleaned = raw
    .replace(URL_IN_TEXT, (match) => redactUrl(match))
    .replace(EMAIL, '[email]')
    .replace(TOKEN, '[token]')
    .replace(BEARER, 'Bearer [token]')
    .replace(SECRET_PAIR, (_match, key: string) => `${key}=[redacted]`)
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned.slice(0, maxLength)
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

export function redactError(error: unknown, maxLength = 160): RedactedError {
  if (error instanceof Error) {
    const record = asRecord(error)
    const response = asRecord(record?.response)
    return {
      name: error.name || 'Error',
      code: typeof record?.code === 'string' ? record.code.slice(0, 64) : '',
      status: typeof record?.status === 'number'
        ? record.status
        : typeof response?.status === 'number' ? response.status : 0,
      message: redactText(error.message || error.name || 'error', maxLength),
    }
  }
  const record = asRecord(error)
  if (!record) {
    return { name: 'Error', code: '', status: 0, message: redactText(typeof error === 'string' ? error : 'unknown error', maxLength) }
  }
  return {
    name: 'Error',
    code: typeof record.code === 'string' ? record.code.slice(0, 64) : '',
    status: typeof record.status === 'number' ? record.status : 0,
    message: redactText(typeof record.message === 'string' ? record.message : 'unknown error', maxLength),
  }
}