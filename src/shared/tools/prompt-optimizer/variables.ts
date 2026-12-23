/**
 * Variable syntax shared by the editor, the request builders and the server.
 *
 * A variable is `{{name}}`; the same spelling inside a template is a Mustache tag, so recognizing one
 * here and substituting one there cannot drift apart.
 */

import { PREDEFINED_VARIABLES } from './types'

export const VARIABLE_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/

/**
 * Names that exist on `Object.prototype`. They match the variable syntax, so without this guard a
 * placeholder such as `{{toString}}` would resolve to a function through the prototype chain and a
 * variable named `__proto__` could mutate an ordinary object map.
 */
export const RESERVED_VARIABLE_NAMES: ReadonlySet<string> = new Set([
  '__proto__',
  'prototype',
  'constructor',
  'toString',
  'valueOf',
  'hasOwnProperty',
  'isPrototypeOf',
  'propertyIsEnumerable',
  'toLocaleString',
])

const VARIABLE_TOKEN = /\{\{\{?\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}\}?/g

export function variableNames(text: string): string[] {
  const names = new Set<string>()
  for (const match of text.matchAll(VARIABLE_TOKEN)) {
    if (match[1]) names.add(match[1])
  }
  return [...names]
}

export function isPredefinedVariable(name: string): boolean {
  return (PREDEFINED_VARIABLES as readonly string[]).includes(name)
}

export function isReservedVariableName(name: string): boolean {
  return RESERVED_VARIABLE_NAMES.has(name)
}

export function missingVariables(text: string, available: Record<string, string>): string[] {
  return variableNames(text).filter((name) => {
    if (isPredefinedVariable(name) || isReservedVariableName(name)) return false
    return !Object.hasOwn(available, name)
  })
}

export function applyVariables(text: string, values: Record<string, string>): string {
  return text.replace(VARIABLE_TOKEN, (match, name: string) => {
    if (isReservedVariableName(name) || !Object.hasOwn(values, name)) return match
    const value = values[name]
    return value === undefined ? match : value
  })
}

export function validateVariableName(name: string): string | null {
  if (!VARIABLE_NAME_PATTERN.test(name)) return 'Use letters, digits and underscores, starting with a letter'
  if (isReservedVariableName(name)) return 'This name is reserved by the runtime'
  if (isPredefinedVariable(name)) return 'This name is reserved by the template engine'
  return null
}

export function predefinedVariableValues(input: {
  originalPrompt: string
  lastOptimizedPrompt?: string
  iterateInput?: string
  currentPrompt?: string
  userQuestion?: string
  conversationContext?: string
  toolsContext?: string
}): Record<string, string> {
  const values = Object.create(null) as Record<string, string>
  for (const name of PREDEFINED_VARIABLES) {
    if (!Object.hasOwn(input, name)) continue
    const value = input[name]
    if (value !== undefined) values[name] = value
  }
  return values
}
