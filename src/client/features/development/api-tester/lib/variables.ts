import type { ApiTesterState, TagNode } from '@shared/development/api-tester/types'

export interface Variable {
  key: string
  value: string
  /** A stored value used while `value` is empty, so the working copy can differ from what is shared. */
  initialValue?: string
  enabled?: boolean
  /** A value the interface must not print, only mask. */
  secret?: boolean
}

/**
 * What a variable resolves to: its working copy, or the stored value it starts from.
 *
 * An empty working copy is treated as "not overridden yet", so the stored `initialValue` wins.
 * Clearing a variable to an empty string therefore cannot mask a non-empty initial value; the
 * variable row hint explains this to the reader.
 */
function valueOf(variable: Variable): string {
  return variable.value || variable.initialValue || ''
}

function guid(): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (character) => {
    const random = (Math.random() * 16) | 0
    const value = character === 'x' ? random : (random & 0x3) | 0x8
    return value.toString(16)
  })
}

function pick<T>(values: readonly T[]): T {
  return values[Math.floor(Math.random() * values.length)]!
}

function digits(length: number): string {
  let out = ''
  for (let index = 0; index < length; index += 1) out += String(Math.floor(Math.random() * 10))
  return out
}

const FIRST_NAMES = ['Alice', 'Bob', 'Carol', 'David', 'Emma', 'Frank', 'Grace', 'Hannah', 'Ivan', 'Julia', 'Kevin', 'Laura']
const LAST_NAMES = ['Anderson', 'Brown', 'Clark', 'Davis', 'Evans', 'Garcia', 'Harris', 'Johnson', 'Lee', 'Miller', 'Smith', 'Wilson']
const CITIES = ['Beijing', 'Shanghai', 'London', 'Paris', 'Berlin', 'New York', 'Tokyo', 'Singapore', 'Sydney', 'Toronto']
const COUNTRIES = ['China', 'United States', 'United Kingdom', 'France', 'Germany', 'Japan', 'Singapore', 'Australia', 'Canada', 'Brazil']
const WORDS = ['alpha', 'beta', 'gamma', 'delta', 'river', 'cloud', 'stone', 'light', 'signal', 'matrix', 'harbor', 'forest']
const COMPANIES = ['Inkstone Labs', 'Cloud Works', 'Northwind', 'Blue Harbor', 'Summit Systems', 'Bright Path']
const JOBS = ['Engineer', 'Designer', 'Product Manager', 'Analyst', 'Researcher', 'Architect']

const DYNAMIC_FNS: Record<string, () => string> = {
  $guid: guid,
  $randomUUID: guid,
  $timestamp: () => String(Math.floor(Date.now() / 1000)),
  $isoTimestamp: () => new Date().toISOString(),
  $randomInt: () => String(Math.floor(Math.random() * 1000)),
  $randomFloat: () => String(Math.random()),
  $randomBoolean: () => (Math.random() < 0.5 ? 'true' : 'false'),
  $randomFirstName: () => pick(FIRST_NAMES),
  $randomLastName: () => pick(LAST_NAMES),
  $randomFullName: () => `${pick(FIRST_NAMES)} ${pick(LAST_NAMES)}`,
  $randomEmail: () => `${pick(FIRST_NAMES).toLowerCase()}.${pick(LAST_NAMES).toLowerCase()}${digits(2)}@example.com`,
  $randomUserName: () => `${pick(FIRST_NAMES).toLowerCase()}_${digits(3)}`,
  $randomPassword: () => `${pick(WORDS)}-${digits(4)}!`,
  $randomPhoneNumber: () => `1${digits(10)}`,
  $randomCity: () => pick(CITIES),
  $randomCountry: () => pick(COUNTRIES),
  $randomStreetAddress: () => `${1 + Math.floor(Math.random() * 999)} ${pick(WORDS)} Street`,
  $randomZipCode: () => digits(5),
  $randomCompanyName: () => pick(COMPANIES),
  $randomJobTitle: () => pick(JOBS),
  $randomWord: () => pick(WORDS),
  $randomWords: () => `${pick(WORDS)} ${pick(WORDS)} ${pick(WORDS)}`,
  $randomLoremSentence: () => `${pick(WORDS)} ${pick(WORDS)} ${pick(WORDS)} ${pick(WORDS)}.`,
  $randomDateRecent: () => new Date(Date.now() - Math.floor(Math.random() * 30) * 86_400_000).toISOString(),
  $randomIP: () => `10.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}`,
  $randomPort: () => String(1024 + Math.floor(Math.random() * 64_000)),
  $randomHexColor: () => `#${Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, '0')}`,
  $randomPrice: () => (Math.random() * 1000).toFixed(2),
  $randomAlphaNumeric: () => Math.random().toString(36).slice(2, 10),
}

const MAX_VARIABLE_DEPTH = 8
const VARIABLE_PATTERN = /\{\{\s*([^}]+?)\s*\}\}/g

function expandVariable(
  raw: string,
  variables: readonly Variable[],
  depth: number,
  stack: ReadonlySet<string>,
): string {
  if (depth >= MAX_VARIABLE_DEPTH) return raw
  return raw.replace(VARIABLE_PATTERN, (match, name: string) => {
    const key = name.trim()
    const dynamic = DYNAMIC_FNS[key]
    if (dynamic) return dynamic()
    const normalized = key.toLowerCase()
    if (stack.has(normalized)) return match
    const found = variables.find((variable) => variable.enabled !== false && variable.key.toLowerCase() === normalized)
    if (!found) return match
    const nextStack = new Set(stack)
    nextStack.add(normalized)
    return expandVariable(valueOf(found), variables, depth + 1, nextStack)
  })
}

export function resolveVariable(raw: string, variables: readonly Variable[]): string {
  if (!raw) return raw
  return expandVariable(raw, variables, 0, new Set())
}

export function collectVarNames(raw: string): string[] {
  if (!raw) return []
  const found = new Map<string, string>()
  const pattern = /\{\{\s*([^}]+?)\s*\}\}/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(raw))) {
    const name = match[1]!.trim()
    const normalized = name.toLowerCase()
    if (!DYNAMIC_FNS[name] && !found.has(normalized)) found.set(normalized, name)
  }
  return [...found.values()]
}

export function activeVariables(state: ApiTesterState): Variable[] {
  const globals = (state.globalVariables ?? []).filter((variable) => variable.enabled)
  const collection = (state.collectionVariables ?? []).filter((variable) => variable.enabled)
  const environment = state.activeEnvId
    ? state.environments.find((entry) => entry.id === state.activeEnvId)
    : undefined
  const envVariables = environment?.variables.filter((variable) => variable.enabled) ?? []
  const envKeys = new Set(envVariables.map((variable) => variable.key.toLowerCase()))
  const keptCollection = collection.filter((variable) => !envKeys.has(variable.key.toLowerCase()))
  const collectionKeys = new Set(keptCollection.map((variable) => variable.key.toLowerCase()))
  return [
    ...envVariables,
    ...keptCollection,
    ...globals.filter((variable) => {
      const key = variable.key.toLowerCase()
      return !envKeys.has(key) && !collectionKeys.has(key)
    }),
  ]
}

/**
 * One lookup table for script APIs.
 *
 * Resolution takes the first match, so this does too: a later variable with the same key must not
 * silently shadow the earlier one, or `{{var}}` and `pm.variables.get('var')` would disagree about
 * which of two same-named variables won.
 */
export function variableRecord(variables: readonly Variable[]): Record<string, string> {
  const record: Record<string, string> = {}
  const seen = new Set<string>()
  for (const variable of variables) {
    if (!variable.key) continue
    const normalized = variable.key.toLowerCase()
    if (variable.enabled !== false && !seen.has(normalized)) {
      seen.add(normalized)
      record[variable.key] = valueOf(variable)
    }
  }
  return record
}

export function tagPath(tags: readonly TagNode[], tagId: string): string {
  const byId = new Map(tags.map((tag) => [tag.id, tag]))
  const parts: string[] = []
  let current = byId.get(tagId)
  const seen = new Set<string>()
  while (current && !seen.has(current.id)) {
    seen.add(current.id)
    parts.unshift(current.name)
    current = current.parentId ? byId.get(current.parentId) : undefined
  }
  return parts.join(' / ')
}
