/**
 * Scoped console logging for the music client.
 *
 * Lines keep the `[inkstone]` prefix so existing console filters match, add the calling module's
 * scope, and redact signed URLs and credential-shaped values before they reach devtools or any
 * error reporter hooked to the console.
 */
const LEGACY_PREFIX = '[inkstone] '
const URL_PATTERN = /https?:\/\/[^\s"'<>]+/gi
const CREDENTIAL_PATTERN = /("?(?:api[-_]?key|token|secret|password|authorization|cookie|sendkey)"?\s*[=:]\s*"?)[^\s,;&"'<>]+/gi
const BEARER_PATTERN = /(Bearer\s+)[\w.-]+/gi

function redact(text: string): string {
  return text
    .replace(URL_PATTERN, '[url]')
    .replace(CREDENTIAL_PATTERN, '$1[redacted]')
    .replace(BEARER_PATTERN, '$1[redacted]')
    .slice(0, 500)
}

function describeDetail(detail: unknown): string {
  if (detail === undefined) return ''
  if (detail instanceof Error) return redact(`${detail.name}: ${detail.message}`)
  if (typeof detail === 'string') return redact(detail)
  if (typeof detail === 'number' || typeof detail === 'boolean') return String(detail)
  try {
    const json = JSON.stringify(detail, (_key, value: unknown) => (
      value instanceof Error ? `${value.name}: ${value.message}` : value
    ))
    return redact(json ?? String(detail))
  } catch {
    return redact(String(detail))
  }
}

function emit(write: (...args: unknown[]) => void, scope: string, message: string, details: unknown[]): void {
  const text = message.startsWith(LEGACY_PREFIX) ? message.slice(LEGACY_PREFIX.length) : message
  const rendered = details.map(describeDetail).filter((part) => part.length > 0)
  write(`[inkstone] [${scope}] ${redact(text)}${rendered.length ? ` ${rendered.join(' ')}` : ''}`)
}

export const logger = {
  debug: (scope: string, message: string, ...details: unknown[]): void => {
    emit((...args: unknown[]) => console.debug(...args), scope, message, details)
  },
  info: (scope: string, message: string, ...details: unknown[]): void => {
    emit((...args: unknown[]) => console.info(...args), scope, message, details)
  },
  warn: (scope: string, message: string, ...details: unknown[]): void => {
    emit((...args: unknown[]) => console.warn(...args), scope, message, details)
  },
  error: (scope: string, message: string, ...details: unknown[]): void => {
    emit((...args: unknown[]) => console.error(...args), scope, message, details)
  },
}