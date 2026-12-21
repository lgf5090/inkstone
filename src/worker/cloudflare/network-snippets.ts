import type { CloudflareAuth } from './cf-api'
import { authHeaders, cfFetch, CF_API_BASE, CloudflareApiError, upstreamApiError } from './cf-api'
import { ApiError } from '../lib/errors'
import { ACCOUNT_ID, SNIPPET_NAME, networkZonePath, asArray, asRecord, requiredText, textOf } from './network-shared'

export interface Snippet {
  id: string
  name: string
  createdOn: string
  modifiedOn: string
}

export interface SnippetRule {
  id: string
  snippetName: string
  phase: string
  expression: string
  description: string
  enabled: boolean
}

export function toSnippet(value: unknown): Snippet | null {
  const row = asRecord(value)
  const name = textOf(row.snippet_name) || textOf(row.name)
  if (!name) return null
  return {
    id: name,
    name,
    createdOn: textOf(row.created_on),
    modifiedOn: textOf(row.modified_on),
  }
}

export function toSnippetRule(value: unknown): SnippetRule | null {
  const row = asRecord(value)
  const id = textOf(row.id)
  if (!id) return null
  return {
    id,
    snippetName: textOf(row.snippet_name),
    phase: textOf(row.phase),
    expression: textOf(row.expression),
    description: textOf(row.description),
    enabled: row.enabled !== false,
  }
}

export interface CreateSnippetInput {
  name: string
  content: string
  expression?: string
  description?: string
}

/** Snippet uploads are multipart, so this one call does not go through `cfFetch`'s JSON body handling. */
export async function createZoneSnippet(
  auth: CloudflareAuth,
  zoneId: string,
  input: CreateSnippetInput,
): Promise<void> {
  const name = requiredText(input.name, 'Snippet name', 32)
  if (!SNIPPET_NAME.test(name)) throw ApiError.badRequest('A snippet name may contain letters, numbers, hyphens and underscores')
  const content = requiredText(input.content, 'Snippet content', 32 * 1024)
  const expression = input.expression?.trim() ?? ''
  if (expression.length > 1024) throw ApiError.badRequest('A snippet expression is too long')

  const form = new FormData()
  form.append('metadata', JSON.stringify({ main_module: 'snippet.js' }))
  form.append('snippet.js', new Blob([content], { type: 'application/javascript' }), 'snippet.js')
  const response = await fetch(`${CF_API_BASE}${networkZonePath(zoneId, `snippets/${encodeURIComponent(name)}`)}`, {
    method: 'PUT',
    headers: authHeaders(auth),
    body: form,
  })
  if (!response.ok) {
    throw upstreamApiError(new CloudflareApiError({ status: response.status, body: await response.text() }))
  }

  if (expression) {
    const rules = await readSnippetRules(auth, zoneId)
    await writeSnippetRules(auth, zoneId, [
      ...rules,
      { expression, snippet_name: name, enabled: true, ...(input.description ? { description: input.description } : {}) },
    ])
  }
}

async function readSnippetRules(auth: CloudflareAuth, zoneId: string): Promise<Record<string, unknown>[]> {
  try {
    const body = await cfFetch<{ result?: unknown[] }>(auth, networkZonePath(zoneId, 'snippets/snippet_rules'))
    return asArray(body.result)
      .map((rule) => asRecord(rule))
      .filter((rule) => Boolean(rule))
  } catch (error) {
    if (error instanceof ApiError) {
      const status = (error.details as { upstream_status?: unknown } | undefined)?.upstream_status
      if (status === 404) return []
    }
    throw error
  }
}

async function writeSnippetRules(
  auth: CloudflareAuth,
  zoneId: string,
  rules: Record<string, unknown>[],
): Promise<void> {
  await cfFetch(auth, networkZonePath(zoneId, 'snippets/snippet_rules'), {
    method: 'PUT',
    body: { rules },
  })
}

export async function deleteZoneSnippet(
  auth: CloudflareAuth,
  zoneId: string,
  name: string,
): Promise<void> {
  if (!SNIPPET_NAME.test(name)) throw ApiError.badRequest('Invalid snippet name')
  const rules = await readSnippetRules(auth, zoneId)
  const remaining = rules.filter((rule) => textOf(rule.snippet_name) !== name)
  if (remaining.length !== rules.length) await writeSnippetRules(auth, zoneId, remaining)
  await cfFetch(auth, networkZonePath(zoneId, `snippets/${encodeURIComponent(name)}`), { method: 'DELETE' })
}

export async function deleteZoneSnippetRule(
  auth: CloudflareAuth,
  zoneId: string,
  ruleId: string,
): Promise<void> {
  if (!ACCOUNT_ID.test(ruleId)) throw ApiError.badRequest('Invalid rule id')
  const rules = await readSnippetRules(auth, zoneId)
  await writeSnippetRules(auth, zoneId, rules.filter((rule) => textOf(rule.id) !== ruleId))
}
