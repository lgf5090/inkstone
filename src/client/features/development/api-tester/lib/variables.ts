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

const DYNAMIC_FNS: Record<string, () => string> = {
  $guid: guid,
  $timestamp: () => String(Math.floor(Date.now() / 1000)),
  $randomInt: () => String(Math.floor(Math.random() * 1000)),
  $randomFloat: () => String(Math.random()),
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
  if (!state.activeEnvId) return globals
  const environment = state.environments.find((entry) => entry.id === state.activeEnvId)
  if (!environment) return globals
  const environmentKeys = new Set(
    environment.variables.filter((variable) => variable.enabled).map((variable) => variable.key.toLowerCase()),
  )
  return [
    ...globals.filter((variable) => !environmentKeys.has(variable.key.toLowerCase())),
    ...environment.variables.filter((variable) => variable.enabled),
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
