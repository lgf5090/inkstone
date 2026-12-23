import type { ApiTesterState, AuthConfig, CollectionNode, HttpRequestConfig, KeyValue } from '@shared/development/api-tester/types'

export interface ApiDocOperation {
  id: string
  name: string
  folderPath: string[]
  method: string
  url: string
  description?: string
  params: KeyValue[]
  headers: KeyValue[]
  authType: AuthConfig['type']
  bodyType: HttpRequestConfig['bodyType']
  body: string
  tags: string[]
  lastStatus?: number
}

function sortedChildren(nodes: CollectionNode[], parentId: string | null): CollectionNode[] {
  return nodes.filter((node) => node.parentId === parentId).sort((left, right) => left.order - right.order)
}

function queryParams(request: HttpRequestConfig): KeyValue[] {
  const fromTable = request.params.filter((entry) => entry.enabled && entry.key.trim())
  if (fromTable.length > 0) return fromTable
  try {
    const url = new URL(request.url)
    return [...url.searchParams.entries()].map(([key, value], index) => ({
      id: `url-${index}`,
      key,
      value,
      enabled: true,
    }))
  } catch {
    return []
  }
}

/** Flattens folders and REST/GraphQL requests into the ordered list the docs views render. */
export function collectApiDocOperations(state: ApiTesterState): ApiDocOperation[] {
  const out: ApiDocOperation[] = []
  const walk = (parentId: string | null, folderPath: string[]) => {
    for (const node of sortedChildren(state.nodes, parentId)) {
      if (node.type === 'folder') {
        walk(node.id, [...folderPath, node.name])
        continue
      }
      if (!node.request || node.kind === 'websocket') continue
      const request = node.request
      out.push({
        id: node.id,
        name: node.name,
        folderPath,
        method: node.kind === 'graphql' ? 'POST' : request.method,
        url: request.url,
        description: node.description,
        params: node.kind === 'graphql' ? [] : queryParams(request),
        headers: request.headers.filter((header) => header.enabled && header.key.trim()),
        authType: request.auth.type,
        bodyType: node.kind === 'graphql' ? 'json' : request.bodyType,
        body: node.kind === 'graphql'
          ? JSON.stringify({ query: request.graphqlQuery, variables: request.graphqlVariables }, null, 2)
          : request.body,
        tags: node.tags,
        lastStatus: node.lastStatus,
      })
    }
  }
  walk(null, [])
  return out
}

function escapeMarkdown(value: string): string {
  return value.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|')
}

function operationMarkdown(operation: ApiDocOperation): string {
  const lines: string[] = []
  const path = operation.folderPath.length > 0 ? ` (${operation.folderPath.join(' / ')})` : ''
  lines.push(`### ${operation.method} ${operation.name}${path}`)
  lines.push('')
  if (operation.description?.trim()) {
    lines.push(operation.description.trim(), '')
  }
  lines.push('```http', `${operation.method} ${operation.url}`, '```', '')
  if (operation.authType !== 'none' && operation.authType !== 'inherit') {
    lines.push(`**Auth:** ${operation.authType}`, '')
  }
  if (operation.params.length > 0) {
    lines.push('| Query parameter | Example |', '| --- | --- |')
    for (const param of operation.params) lines.push(`| ${escapeMarkdown(param.key)} | ${escapeMarkdown(param.value)} |`)
    lines.push('')
  }
  if (operation.headers.length > 0) {
    lines.push('| Header | Value |', '| --- | --- |')
    for (const header of operation.headers) lines.push(`| ${escapeMarkdown(header.key)} | ${escapeMarkdown(header.value)} |`)
    lines.push('')
  }
  if (operation.bodyType !== 'none' && operation.body.trim()) {
    lines.push(`**Request body (${operation.bodyType})**`, '', '```', operation.body.trim(), '```', '')
  }
  if (operation.lastStatus) {
    lines.push(`**Last response status:** ${operation.lastStatus}`, '')
  }
  return lines.join('\n')
}

/** Markdown documentation generated from the collection tree. */
export function generateApiMarkdown(state: ApiTesterState, title = 'API Documentation'): string {
  const operations = collectApiDocOperations(state)
  const lines = [`# ${title}`, '', `Generated at ${new Date().toISOString()} · ${operations.length} operations`, '']
  for (const operation of operations) lines.push(operationMarkdown(operation))
  if (operations.length === 0) lines.push('_No documented requests._', '')
  return `${lines.join('\n').trim()}\n`
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** Standalone HTML documentation that can be shared without the app. */
export function generateApiHtml(state: ApiTesterState, title = 'API Documentation'): string {
  const operations = collectApiDocOperations(state)
  const sections = operations.map((operation) => {
    const params = operation.params.length > 0
      ? `<h4>Query parameters</h4><table><tr><th>Key</th><th>Example</th></tr>${operation.params.map((param) => `<tr><td>${escapeHtml(param.key)}</td><td>${escapeHtml(param.value)}</td></tr>`).join('')}</table>`
      : ''
    const headers = operation.headers.length > 0
      ? `<h4>Headers</h4><table><tr><th>Key</th><th>Value</th></tr>${operation.headers.map((header) => `<tr><td>${escapeHtml(header.key)}</td><td>${escapeHtml(header.value)}</td></tr>`).join('')}</table>`
      : ''
    const body = operation.bodyType !== 'none' && operation.body.trim()
      ? `<h4>Request body</h4><pre>${escapeHtml(operation.body.trim())}</pre>`
      : ''
    return `<section><h2><span class="method">${escapeHtml(operation.method)}</span> ${escapeHtml(operation.name)}</h2>`
      + (operation.folderPath.length > 0 ? `<p class="path">${escapeHtml(operation.folderPath.join(' / '))}</p>` : '')
      + (operation.description?.trim() ? `<p>${escapeHtml(operation.description.trim())}</p>` : '')
      + `<pre>${escapeHtml(`${operation.method} ${operation.url}`)}</pre>`
      + (operation.authType !== 'none' && operation.authType !== 'inherit' ? `<p><strong>Auth:</strong> ${escapeHtml(operation.authType)}</p>` : '')
      + params + headers + body + '</section>'
  }).join('\n')
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
body{font-family:ui-sans-serif,system-ui,sans-serif;max-width:960px;margin:32px auto;padding:0 20px;color:#1f2937;line-height:1.5}
h1{font-size:28px}h2{font-size:19px;margin-top:28px;border-bottom:1px solid #e5e7eb;padding-bottom:6px}
.method{font-family:ui-monospace,monospace;font-size:13px;background:#eef2ff;color:#3730a3;padding:2px 6px;border-radius:4px}
.path{color:#6b7280;font-size:13px}pre{background:#f3f4f6;padding:12px;border-radius:6px;overflow:auto;font-size:12px}
table{border-collapse:collapse;width:100%;font-size:13px}th,td{border:1px solid #e5e7eb;padding:6px 8px;text-align:left}th{background:#f9fafb}
</style>
</head>
<body>
<h1>${escapeHtml(title)}</h1>
<p>${operations.length} operations · generated ${escapeHtml(new Date().toISOString())}</p>
${sections || '<p>No documented requests.</p>'}
</body>
</html>
`
}

function openApiPath(url: string): string {
  try {
    const parsed = new URL(url)
    return parsed.pathname || '/'
  } catch {
    const path = url.split('?')[0] ?? ''
    return path.startsWith('/') ? path : `/${path}`
  }
}

function openApiAuth(auth: AuthConfig, securitySchemes: Record<string, unknown>): Array<Record<string, string[]>> | undefined {
  if (auth.type === 'bearer' || auth.type === 'oauth2' || auth.type === 'jwt') {
    securitySchemes.bearerAuth = { type: 'http', scheme: 'bearer' }
    return [{ bearerAuth: [] }]
  }
  if (auth.type === 'basic') {
    securitySchemes.basicAuth = { type: 'http', scheme: 'basic' }
    return [{ basicAuth: [] }]
  }
  if (auth.type === 'digest') {
    securitySchemes.digestAuth = { type: 'http', scheme: 'digest' }
    return [{ digestAuth: [] }]
  }
  if (auth.type === 'aws-sigv4') {
    securitySchemes.awsSigV4 = { type: 'apiKey', in: 'header', name: 'Authorization' }
    return [{ awsSigV4: [] }]
  }
  if ((auth.type === 'apikey-header' || auth.type === 'apikey-query') && auth.keyName) {
    const name = auth.type === 'apikey-header' ? 'apiKeyHeader' : 'apiKeyQuery'
    securitySchemes[name] = { type: 'apiKey', in: auth.type === 'apikey-header' ? 'header' : 'query', name: auth.keyName }
    return [{ [name]: [] }]
  }
  return undefined
}

/** OpenAPI 3.0 document generated from the collection tree. */
export function generateOpenApi(state: ApiTesterState, title = 'Inkstone API'): Record<string, unknown> {
  const operations = collectApiDocOperations(state)
  const paths: Record<string, Record<string, unknown>> = {}
  const securitySchemes: Record<string, unknown> = {}
  for (const operation of operations) {
    const path = openApiPath(operation.url)
    const method = operation.method.toLowerCase()
    const parameters = [
      ...operation.params.map((param) => ({
        name: param.key,
        in: 'query',
        required: false,
        schema: { type: 'string', example: param.value },
      })),
      ...operation.headers.map((header) => ({
        name: header.key,
        in: 'header',
        required: false,
        schema: { type: 'string', example: header.value },
      })),
    ]
    const content: Record<string, unknown> = {}
    if (operation.bodyType === 'json' && operation.body.trim()) {
      let example: unknown = operation.body
      try {
        example = JSON.parse(operation.body)
      } catch {
        // Keep the raw text as the example when it is not valid JSON yet.
      }
      content['application/json'] = { example }
    } else if (operation.bodyType === 'form-urlencoded' || operation.bodyType === 'raw') {
      content['text/plain'] = { example: operation.body }
    }
    const security = openApiAuth(
      { type: operation.authType, token: '', username: '', password: '', keyName: '', keyValue: '' },
      securitySchemes,
    )
    const statusKey = String(operation.lastStatus && operation.lastStatus >= 100 ? operation.lastStatus : 200)
    paths[path] = {
      ...(paths[path] ?? {}),
      [method]: {
        summary: operation.name,
        ...(operation.description ? { description: operation.description } : {}),
        ...(operation.folderPath.length > 0 ? { tags: [operation.folderPath.join(' / ')] } : {}),
        ...(operation.tags.length > 0 ? { 'x-inkstone-tags': operation.tags } : {}),
        ...(parameters.length > 0 ? { parameters } : {}),
        ...(Object.keys(content).length > 0 ? { requestBody: { content } } : {}),
        ...(security ? { security } : {}),
        responses: {
          [statusKey]: {
            description: operation.lastStatus ? `Last observed status ${operation.lastStatus}` : 'Successful response',
            content: { 'application/json': { example: {} } },
          },
        },
      },
    }
  }
  return {
    openapi: '3.0.3',
    info: { title, version: '1.0.0', description: `Generated from Inkstone API Tester · ${operations.length} operations` },
    ...(Object.keys(securitySchemes).length > 0 ? { components: { securitySchemes } } : {}),
    paths,
  }
}