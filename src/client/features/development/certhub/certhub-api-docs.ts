import { BASE } from './certhub-app-support'
import { CERTHUB_LIMITS } from '../../../../shared/development/certhub/limits'

export interface CerthubApiEndpointDoc {
  id: string
  method: 'GET' | 'POST'
  path: string
  scopes: string[]
  summaryKey: string
  query?: string
  body?: string
  successStatus: string
}

const CREATE_BODY = JSON.stringify({
  domains: [{ name: 'example.com', wildcard: false, primary: true }],
  ca: 'lets-encrypt',
  keyAlgorithm: 'eccp256',
  autoRenew: true,
  tags: ['production', 'edge'],
  note: 'Renew before the spring launch',
}, null, 2)

export const CERTHUB_API_ENDPOINTS: CerthubApiEndpointDoc[] = [
  {
    id: 'orders_create',
    method: 'POST',
    path: '/v1/orders',
    scopes: ['issue'],
    summaryKey: 'development.certhub.api.endpoint.orders_create',
    query: 'environment=staging',
    body: CREATE_BODY,
    successStatus: '202 Accepted',
  },
  {
    id: 'orders_list',
    method: 'GET',
    path: '/v1/orders',
    scopes: ['read'],
    summaryKey: 'development.certhub.api.endpoint.orders_list',
    query: 'q=&status=&ca=&source=&tag=&expiring=&sort=updated|expires|name&cursor=&limit=30 (1-100)',
    successStatus: '200 OK',
  },
  {
    id: 'orders_get',
    method: 'GET',
    path: '/v1/orders/:id',
    scopes: ['read'],
    summaryKey: 'development.certhub.api.endpoint.orders_get',
    successStatus: '200 OK',
  },
  {
    id: 'orders_download',
    method: 'GET',
    path: '/v1/orders/:id/download',
    scopes: ['read', 'read-key'],
    summaryKey: 'development.certhub.api.endpoint.orders_download',
    query: 'kind=fullchain|cert|chain|csr|key',
    successStatus: '200 OK',
  },
  {
    id: 'orders_export',
    method: 'GET',
    path: '/v1/orders/:id/export',
    scopes: ['read-key'],
    summaryKey: 'development.certhub.api.endpoint.orders_export',
    query: 'kind=zip|pfx',
    successStatus: '200 OK',
  },
  {
    id: 'orders_actions',
    method: 'POST',
    path: '/v1/orders/:id/actions',
    scopes: ['issue', 'revoke'],
    summaryKey: 'development.certhub.api.endpoint.orders_actions',
    body: JSON.stringify({ action: 'regenerate' }, null, 2),
    successStatus: '200 OK',
  },
  {
    id: 'orders_revoke',
    method: 'POST',
    path: '/v1/orders/:id/revoke',
    scopes: ['revoke'],
    summaryKey: 'development.certhub.api.endpoint.orders_revoke',
    body: JSON.stringify({ reason: 1 }, null, 2),
    successStatus: '200 OK',
  },
]

export function apiEndpointUrl(endpoint: CerthubApiEndpointDoc): string {
  return `https://your-host.example.com${BASE}${endpoint.path}`
}

export function curlSnippet(endpoint: CerthubApiEndpointDoc): string {
  const lines = [
    `curl -X ${endpoint.method} "${apiEndpointUrl(endpoint)}"`,
    '  -H "Authorization: Bearer crt_xxx"',
  ]
  if (endpoint.id === 'orders_create') lines.push('  -H "Idempotency-Key: $(uuidgen)"')
  if (endpoint.body) {
    lines.push('  -H "Content-Type: application/json"')
    lines.push(`  -d '${endpoint.body.replace(/\n/g, '')}'`)
  }
  lines.push('  -o response.out')
  return lines.join(' \\\n')
}

export function fetchSnippet(endpoint: CerthubApiEndpointDoc): string {
  const init: string[] = [`method: '${endpoint.method}'`]
  const headers = ["Authorization: 'Bearer crt_xxx'"]
  if (endpoint.id === 'orders_create') headers.push("'Idempotency-Key': crypto.randomUUID()")
  if (endpoint.body) headers.push("'Content-Type': 'application/json'")
  init.push(`headers: { ${headers.join(', ')} }`)
  if (endpoint.body) init.push(`body: JSON.stringify(${endpoint.body})`)
  return `const response = await fetch('${apiEndpointUrl(endpoint)}', {\n  ${init.join(',\n  ')}\n})\nconsole.log(response.status, await response.text())`
}

export function buildCerthubOpenApi(): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {}
  for (const endpoint of CERTHUB_API_ENDPOINTS) {
    const openApiPath = endpoint.path.replace(/:id/g, '{id}')
    const operation: Record<string, unknown> = {
      operationId: endpoint.id,
      summary: endpoint.summaryKey,
      'x-certhub-scopes': endpoint.scopes,
      security: [{ bearerAuth: [] }, { tokenHeader: [] }],
      parameters: [
        ...(openApiPath.includes('{id}') ? [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }] : []),
        ...(endpoint.query ? [{ name: 'query', in: 'query', schema: { type: 'string' }, description: endpoint.query }] : []),
      ],
      responses: {
        '200': { description: endpoint.successStatus, content: { 'application/json': { schema: { type: 'object' } } } },
        default: { description: 'Error', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
      },
    }
    if (endpoint.body) {
      operation.requestBody = {
        required: true,
        content: { 'application/json': { schema: { type: 'object', example: JSON.parse(endpoint.body) as unknown } } },
      }
    }
    paths[openApiPath] = { ...(paths[openApiPath] ?? {}), [endpoint.method.toLowerCase()]: operation }
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'CertHub API',
      version: '1.0.0',
      description: 'Certificate issuance and lifecycle API under /api/development/certhub.',
    },
    servers: [{ url: `/api/development/certhub` }],
    components: {
      securitySchemes: {
        bearerAuth: { type: 'http', scheme: 'bearer' },
        tokenHeader: { type: 'apiKey', in: 'header', name: 'X-Certhub-Token' },
      },
      schemas: {
        Error: {
          type: 'object',
          required: ['ok', 'error'],
          properties: {
            ok: { const: false },
            error: {
              type: 'object',
              required: ['code', 'message'],
              properties: { code: { type: 'string' }, message: { type: 'string' } },
            },
          },
        },
      },
    },
    security: [{ bearerAuth: [] }, { tokenHeader: [] }],
    paths,
  }
}

export const CERTHUB_API_ERROR_CODES = [
  'bad_request',
  'unauthenticated',
  'forbidden',
  'not_found',
  'order_state_conflict',
  'conflict',
  'too_many_attempts',
  'quota_exceeded',
  'ca_rate_limited',
  'ca_unavailable',
  'acme_error',
  'dns_error',
  'vault_unavailable',
] as const

export const CERTHUB_API_RATE_LIMITS = [
  { key: 'development.certhub.api.limit.requests', value: `${CERTHUB_LIMITS.apiRequestsPerMinute} / min · ${CERTHUB_LIMITS.apiRequestsPerDay} / day` },
  { key: 'development.certhub.api.limit.create', value: `${CERTHUB_LIMITS.createOrderPerMinute} / min · ${CERTHUB_LIMITS.apiIssuesPerMinute} / min · ${CERTHUB_LIMITS.apiIssuesPerDay} / day` },
  { key: 'development.certhub.api.limit.action', value: `${CERTHUB_LIMITS.actionPerMinute} / min` },
  { key: 'development.certhub.api.limit.download', value: `${CERTHUB_LIMITS.downloadPerMinute} / min` },
  { key: 'development.certhub.api.limit.key', value: `${CERTHUB_LIMITS.keyDownloadPerMinute} / min` },
] as const