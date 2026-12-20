/**
 * Scoped, level-filtered logging for Worker code.
 *
 * Every line keeps the `[inkstone]` prefix so existing log filters still match, adds a scope such
 * as `music/stream`, and passes details through `errorLogContext` or the redactor below so signed
 * URLs, SQL and credential-shaped values never reach the log stream. The optional `LOG_LEVEL` env
 * var sets the bar per deployment; unset or unknown values keep warnings and errors.
 */
import { errorLogContext } from './errors'

export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent'

const LEVEL_WEIGHT: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 }
const DEFAULT_LEVEL: LogLevel = 'warn'
const LEGACY_PREFIX = '[inkstone] '
let threshold: LogLevel = DEFAULT_LEVEL

/** Applies the deployment's `LOG_LEVEL`; an unknown or blank value restores the default. */
export function setLogLevel(level: string | undefined): void {
  const normalized = level?.trim().toLowerCase()
  threshold = normalized && Object.prototype.hasOwnProperty.call(LEVEL_WEIGHT, normalized)
    ? normalized as LogLevel
    : DEFAULT_LEVEL
}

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
  if (detail instanceof Error) return JSON.stringify(errorLogContext(detail))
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

function emit(
  level: Exclude<LogLevel, 'silent'>,
  write: (...args: unknown[]) => void,
  scope: string,
  message: string,
  details: unknown[],
): void {
  if (LEVEL_WEIGHT[level] < LEVEL_WEIGHT[threshold]) return
  const text = message.startsWith(LEGACY_PREFIX) ? message.slice(LEGACY_PREFIX.length) : message
  const rendered = details.map(describeDetail).filter((part) => part.length > 0)
  write(`[inkstone] [${scope}] ${redact(text)}${rendered.length ? ` ${rendered.join(' ')}` : ''}`)
}

export const logger = {
  debug: (scope: string, message: string, ...details: unknown[]): void => {
    emit('debug', (...args: unknown[]) => console.debug(...args), scope, message, details)
  },
  info: (scope: string, message: string, ...details: unknown[]): void => {
    emit('info', (...args: unknown[]) => console.info(...args), scope, message, details)
  },
  warn: (scope: string, message: string, ...details: unknown[]): void => {
    emit('warn', (...args: unknown[]) => console.warn(...args), scope, message, details)
  },
  error: (scope: string, message: string, ...details: unknown[]): void => {
    emit('error', (...args: unknown[]) => console.error(...args), scope, message, details)
  },
}