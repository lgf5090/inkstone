import { newApiTesterId } from '@shared/development/api-tester/ids'
import { MAX_KV_KEY_CHARS, MAX_KV_VALUE_CHARS, MAX_NAME_CHARS, MAX_VARIABLES_PER_ENV } from '@shared/development/api-tester/limits'
import type { EnvVariable, Environment } from '@shared/development/api-tester/types'

/** A single environment file that round-trips through this app without losing secret flags or defaults. */
export interface EnvironmentExport {
  type: 'inkstone-environment'
  version: 1
  name: string
  variables: EnvVariable[]
}

export function environmentToExport(environment: Environment): EnvironmentExport {
  return {
    type: 'inkstone-environment',
    version: 1,
    name: environment.name,
    variables: environment.variables.map((variable) => ({
      id: newApiTesterId(),
      key: variable.key,
      value: variable.value,
      initialValue: variable.initialValue,
      enabled: variable.enabled,
      secret: variable.secret,
    })),
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function readVariable(raw: unknown): EnvVariable | null {
  const entry = asRecord(raw)
  if (!entry) return null
  const key = typeof entry.key === 'string' ? entry.key.slice(0, MAX_KV_KEY_CHARS) : ''
  const value = typeof entry.value === 'string' ? entry.value.slice(0, MAX_KV_VALUE_CHARS) : ''
  if (!key.trim() && !value) return null
  const initialValue = typeof entry.initialValue === 'string'
    ? entry.initialValue.slice(0, MAX_KV_VALUE_CHARS)
    : undefined
  return {
    id: newApiTesterId(),
    key,
    value,
    initialValue,
    enabled: entry.enabled !== false,
    secret: entry.secret === true || entry.type === 'secret' ? true : undefined,
  }
}

/**
 * Reads our own single-environment file and Postman's environment export shape (`values[]`).
 * Returns `null` when the document is neither shape, so callers can tell a wrong file from an empty one.
 */
export function parseEnvironmentImport(text: string): { name: string; variables: EnvVariable[] } | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    console.warn('[inkstone] API Tester environment import was not valid JSON', error)
    return null
  }
  const document = asRecord(parsed)
  if (!document) return null
  const native = document.type === 'inkstone-environment' && Array.isArray(document.variables)
  const postman = Array.isArray(document.values)
  if (!native && !postman) return null
  const rawVariables = native ? (document.variables as unknown[]) : (document.values as unknown[])
  const variables = rawVariables
    .map(readVariable)
    .filter((variable): variable is EnvVariable => variable !== null)
    .slice(0, MAX_VARIABLES_PER_ENV)
  const rawName = typeof document.name === 'string' ? document.name.trim() : ''
  return { name: (rawName || 'Imported').slice(0, MAX_NAME_CHARS), variables }
}