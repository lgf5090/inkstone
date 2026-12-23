import type { MockMethod } from './types'

function splitPath(path: string): string[] {
  const trimmed = path.split('?')[0] ?? ''
  const clean = trimmed.replace(/^\/+|\/+$/g, '')
  return clean ? clean.split('/') : []
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/**
 * Matches a request path against a mock pattern. `:name` captures one decoded segment, and a
 * trailing `*` captures the rest. Returns the captured parameters or null when nothing matches.
 */
export function matchMockPath(pattern: string, actual: string): Record<string, string> | null {
  const patternParts = splitPath(pattern)
  const actualParts = splitPath(actual)
  const params: Record<string, string> = {}
  let index = 0
  for (; index < patternParts.length; index += 1) {
    const part = patternParts[index]!
    if (part === '*') {
      params['*'] = actualParts.slice(index).map(safeDecode).join('/')
      return params
    }
    const value = actualParts[index]
    if (value === undefined) return null
    if (part.startsWith(':')) {
      if (!value) return null
      params[part.slice(1)] = safeDecode(value)
    } else if (safeDecode(part) !== safeDecode(value)) {
      return null
    }
  }
  if (actualParts.length !== patternParts.length) return null
  return params
}

export function mockMethodMatches(routeMethod: MockMethod, requestMethod: string): boolean {
  return routeMethod === 'ANY' || routeMethod === requestMethod.toUpperCase()
}

export interface MockTemplateContext {
  params: Record<string, string>
  request: { method: string; path: string; query: Record<string, string> }
  now?: number
  random?: () => number
}

const FIRST_NAMES = ['Alex', 'Taylor', 'Jordan', 'Morgan', 'Casey', 'Riley', 'Avery', 'Quinn'] as const
const WORDS = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel'] as const

function pick<T>(list: readonly T[], random: () => number): T {
  return list[Math.floor(random() * list.length) % list.length]!
}

function mockValue(kind: string, context: MockTemplateContext): string | null {
  const random = context.random ?? Math.random
  const now = context.now ?? Date.now()
  switch (kind) {
    case 'uuid':
      if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
      return '00000000-0000-4000-8000-000000000000'
    case 'timestamp':
      return String(Math.floor(now / 1000))
    case 'iso':
    case 'now':
      return new Date(now).toISOString()
    case 'int':
    case 'integer':
      return String(Math.floor(random() * 10_000))
    case 'float':
      return (random() * 100).toFixed(2)
    case 'boolean':
      return random() >= 0.5 ? 'true' : 'false'
    case 'name':
      return pick(FIRST_NAMES, random)
    case 'word':
      return pick(WORDS, random)
    case 'email':
      return `${pick(WORDS, random)}@example.com`
    case 'string':
    case 'text':
      return `${pick(WORDS, random)} ${pick(WORDS, random)}`
    case 'method':
      return context.request.method
    case 'path':
      return context.request.path
    default:
      return null
  }
}

/**
 * Replaces `{{mock:*}}` generators and `{{param}}` / `{{params.name}}` path placeholders in a mock
 * response. Unknown expressions are left verbatim so a typo is visible instead of silently blank.
 */
export function renderMockTemplate(template: string, context: MockTemplateContext): string {
  return template.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (match, rawExpression: string) => {
    const expression = rawExpression.trim()
    if (expression.startsWith('mock:')) {
      return mockValue(expression.slice(5).trim().toLowerCase(), context) ?? match
    }
    if (expression.startsWith('params.')) {
      return context.params[expression.slice(7)] ?? match
    }
    if (expression.startsWith('param:')) {
      return context.params[expression.slice(6).trim()] ?? match
    }
    if (expression.startsWith('query.')) {
      return context.request.query[expression.slice(6)] ?? match
    }
    if (expression in context.params) return context.params[expression]!
    return match
  })
}