import type { CloudflareAuth } from './cf-api'
import { cfFetch } from './cf-api'
import { ApiError } from '../lib/errors'
import { ACCOUNT_ID, networkAccountPath, asArray, asRecord, requiredText, textOf } from './network-shared'

export interface BulkRedirectList {
  id: string
  name: string
  kind: string
  itemCount: number
  description: string
}

export interface BulkRedirectItem {
  id: string
  sourceUrl: string
  targetUrl: string
  statusCode: number | null
  preserveQueryString: boolean
  includeSubdomains: boolean
  enabled: boolean
}

export function toBulkRedirectList(value: unknown): BulkRedirectList | null {
  const row = asRecord(value)
  const id = textOf(row.id)
  if (!id) return null
  return {
    id,
    name: textOf(row.name),
    kind: textOf(row.kind),
    itemCount: typeof row.num_items === 'number' ? row.num_items : asArray(row.items).length,
    description: textOf(row.description),
  }
}

export function toBulkRedirectItem(value: unknown): BulkRedirectItem | null {
  const row = asRecord(value)
  const id = textOf(row.id)
  if (!id) return null
  const redirect = asRecord(row.redirect)
  return {
    id,
    sourceUrl: textOf(redirect.source_url),
    targetUrl: textOf(redirect.target_url),
    statusCode: typeof redirect.status_code === 'number' ? redirect.status_code : null,
    preserveQueryString: redirect.preserve_query_string === true,
    includeSubdomains: redirect.include_subdomains === true,
    enabled: redirect.enabled !== false,
  }
}

export async function createBulkRedirectList(
  auth: CloudflareAuth,
  cfAccountId: string,
  name: string,
): Promise<BulkRedirectList> {
  const listName = requiredText(name, 'List name', 50)
  if (!/^[A-Za-z0-9_ ]+$/.test(listName)) {
    throw ApiError.badRequest('A list name may contain letters, numbers, underscores and spaces')
  }
  const body = await cfFetch<{ result?: unknown }>(auth, networkAccountPath(cfAccountId, 'rules/lists'), {
    method: 'POST',
    body: { name: listName, kind: 'redirect' },
  })
  const list = toBulkRedirectList(body.result)
  if (!list) throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare created a list without answering with it')
  return list
}

export async function deleteBulkRedirectList(
  auth: CloudflareAuth,
  cfAccountId: string,
  listId: string,
): Promise<void> {
  if (!ACCOUNT_ID.test(listId)) throw ApiError.badRequest('Invalid list id')
  await cfFetch(auth, networkAccountPath(cfAccountId, `rules/lists/${encodeURIComponent(listId)}`), {
    method: 'DELETE',
  })
}

export interface CreateRedirectItemInput {
  sourceUrl: string
  targetUrl: string
  statusCode: number
  preserveQueryString: boolean
  includeSubdomains: boolean
}

function redirectItemBody(input: CreateRedirectItemInput): Record<string, unknown> {
  const sourceUrl = requiredText(input.sourceUrl, 'Source URL', 1024)
  const targetUrl = requiredText(input.targetUrl, 'Target URL', 1024)
  if (!/^https?:\/\//i.test(sourceUrl) || !/^https?:\/\//i.test(targetUrl)) {
    throw ApiError.badRequest('Both URLs must start with http:// or https://')
  }
  if (![301, 302, 307, 308].includes(input.statusCode)) {
    throw ApiError.badRequest('A redirect status code must be 301, 302, 307 or 308')
  }
  return {
    redirect: {
      source_url: sourceUrl,
      target_url: targetUrl,
      status_code: input.statusCode,
      preserve_query_string: input.preserveQueryString,
      include_subdomains: input.includeSubdomains,
      subpath_matching: false,
    },
  }
}

export async function createBulkRedirectItem(
  auth: CloudflareAuth,
  cfAccountId: string,
  listId: string,
  input: CreateRedirectItemInput,
): Promise<void> {
  if (!ACCOUNT_ID.test(listId)) throw ApiError.badRequest('Invalid list id')
  await cfFetch(auth, networkAccountPath(cfAccountId, `rules/lists/${encodeURIComponent(listId)}/items`), {
    method: 'POST',
    body: [redirectItemBody(input)],
  })
}

export async function deleteBulkRedirectItem(
  auth: CloudflareAuth,
  cfAccountId: string,
  listId: string,
  itemId: string,
): Promise<void> {
  if (!ACCOUNT_ID.test(listId)) throw ApiError.badRequest('Invalid list id')
  if (!ACCOUNT_ID.test(itemId)) throw ApiError.badRequest('Invalid item id')
  await cfFetch(auth, networkAccountPath(cfAccountId, `rules/lists/${encodeURIComponent(listId)}/items`), {
    method: 'DELETE',
    body: { items: [{ id: itemId }] },
  })
}

function redirectItemsOf(value: unknown): Record<string, unknown>[] {
  return asArray(value)
    .map((item) => asRecord(item))
    .filter((item) => Boolean(textOf(item.id)))
}

/** Reads every page of a redirect list so a replacement does not silently drop later pages. */
async function readAllRedirectItems(
  auth: CloudflareAuth,
  cfAccountId: string,
  listId: string,
): Promise<Record<string, unknown>[]> {
  const items: Record<string, unknown>[] = []
  let cursor = ''
  for (let page = 0; page < 20; page += 1) {
    const query = new URLSearchParams({ per_page: '100' })
    if (cursor) query.set('cursor', cursor)
    const body = await cfFetch<{ result?: unknown[]; result_info?: { cursor?: string | null } }>(
      auth,
      `${networkAccountPath(cfAccountId, `rules/lists/${encodeURIComponent(listId)}/items`)}?${query.toString()}`,
    )
    items.push(...redirectItemsOf(body.result))
    const next = body.result_info?.cursor ?? ''
    if (!next || items.length === 0) return items
    cursor = next
  }
  throw new ApiError(502, 'cloudflare_upstream', 'The redirect list is too large to read in one operation')
}

/**
 * Replaces one item by rewriting the list. Cloudflare has no single-item update, and the PUT endpoint
 * replaces every item, so the full list is read first and each other item is preserved verbatim.
 */
export async function updateBulkRedirectItem(
  auth: CloudflareAuth,
  cfAccountId: string,
  listId: string,
  itemId: string,
  input: CreateRedirectItemInput,
): Promise<void> {
  if (!ACCOUNT_ID.test(listId)) throw ApiError.badRequest('Invalid list id')
  if (!ACCOUNT_ID.test(itemId)) throw ApiError.badRequest('Invalid item id')
  const replacement = redirectItemBody(input)
  const items = await readAllRedirectItems(auth, cfAccountId, listId)
  if (!items.some((item) => item.id === itemId)) throw new ApiError(404, 'not_found', 'That redirect item does not exist')
  const next = items.map((item) => {
    if (item.id !== itemId) {
      return {
        redirect: asRecord(item.redirect),
        ...(textOf(item.comment) ? { comment: textOf(item.comment) } : {}),
      }
    }
    return {
      ...replacement,
      ...(textOf(item.comment) ? { comment: textOf(item.comment) } : {}),
    }
  })
  await cfFetch(auth, networkAccountPath(cfAccountId, `rules/lists/${encodeURIComponent(listId)}/items`), {
    method: 'PUT',
    body: next,
  })
}
