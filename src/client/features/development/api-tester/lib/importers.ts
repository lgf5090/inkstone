import { newApiTesterId } from '@shared/development/api-tester/ids'
import { defaultRequest, normalizeState } from '@shared/development/api-tester/state'
import type {
  ApiTesterState,
  CollectionNode,
  Environment,
  EnvVariable,
  HttpMethod,
  HttpRequestConfig,
  KeyValue,
} from '@shared/development/api-tester/types'
import { HTTP_METHODS } from '@shared/development/api-tester/types'

/**
 * Readers for the collection formats other clients export.
 *
 * Everything here answers the same two questions — is this file one of the formats we read, and what
 * does it become in this module's own shape — so the dialog can accept a file without asking the
 * reader which client it came from. `normalizeState` still has the last word: whatever a reader
 * produces here is treated as untrusted input on the way in.
 */

export type ImportFormat = 'native' | 'postman-collection' | 'postman-environment' | 'insomnia' | 'openapi' | 'har'

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function methodOf(value: unknown): HttpMethod {
  const upper = text(value).toUpperCase()
  return HTTP_METHODS.includes(upper as HttpMethod) ? (upper as HttpMethod) : 'GET'
}

/** A header/query entry in either `{ key, value, disabled }` or `{ name, value }` spelling. */
function pair(raw: unknown): KeyValue | null {
  if (!isRecord(raw)) return null
  const key = text(raw.key ?? raw.name)
  const value = text(raw.value)
  if (!key && !value) return null
  const disabled = raw.disabled === true || raw.enabled === false
  return { id: newApiTesterId(), key, value, enabled: !disabled }
}

function pairs(raw: unknown): KeyValue[] {
  return asArray(raw).map(pair).filter((entry): entry is KeyValue => entry !== null)
}

/** The query a URL already carries becomes the URL; the table is derived from it at render time. */
function withQuery(url: string, query: KeyValue[]): string {
  const enabled = query.filter((entry) => entry.enabled && entry.key.trim() !== '')
  if (enabled.length === 0) return url
  const encoded = enabled
    .map((entry) => `${encodeURIComponent(entry.key)}=${encodeURIComponent(entry.value)}`)
    .join('&')
  const hash = url.indexOf('#')
  const base = hash < 0 ? url : url.slice(0, hash)
  const fragment = hash < 0 ? '' : url.slice(hash)
  return `${base}${base.includes('?') ? '&' : '?'}${encoded}${fragment}`
}

function requestNode(name: string, parentId: string | null, order: number, request: HttpRequestConfig): CollectionNode {
  return {
    id: newApiTesterId(),
    type: 'request',
    kind: 'rest',
    name,
    parentId,
    order,
    tags: [],
    updatedAt: Date.now(),
    request,
  }
}

function folderNode(name: string, parentId: string | null, order: number): CollectionNode {
  return {
    id: newApiTesterId(),
    type: 'folder',
    name,
    parentId,
    order,
    tags: [],
    updatedAt: Date.now(),
  }
}

function bodyFrom(raw: unknown, request: HttpRequestConfig): void {
  if (!isRecord(raw)) return
  const mode = text(raw.mode)
  if (mode === 'raw') {
    const language = text((raw.options as Record<string, unknown> | undefined)?.raw
      ? ((raw.options as Record<string, unknown>).raw as Record<string, unknown>).language
      : undefined)
    request.bodyType = language === 'json' ? 'json' : 'raw'
    request.body = text(raw.raw)
    return
  }
  if (mode === 'urlencoded') {
    request.bodyType = 'form-urlencoded'
    request.formFields = pairs(raw.urlencoded)
    return
  }
  if (mode === 'formdata') {
    request.bodyType = 'form-data'
    request.formFields = asArray(raw.formdata).map((entry) => {
      const row = pair(entry)
      if (!row) return null
      const typed = entry as Record<string, unknown>
      return typed.type === 'file' ? { ...row, isFile: true } : row
    }).filter((entry): entry is KeyValue => entry !== null)
    return
  }
  if (mode === 'file') {
    request.bodyType = 'binary'
    return
  }
  if (mode === 'graphql') {
    const graphql = isRecord(raw.graphql) ? raw.graphql : {}
    request.bodyType = 'json'
    request.graphqlQuery = text(graphql.query)
    request.graphqlVariables = text(graphql.variables, '{}')
  }
}

function authFrom(raw: unknown, request: HttpRequestConfig): void {
  if (!isRecord(raw)) return
  const type = text(raw.type)
  const entries = asArray(raw[type]).map((entry) => (isRecord(entry) ? entry : {}))
  const read = (key: string) => text(entries.find((entry) => text(entry.key) === key)?.value)
  if (type === 'bearer') {
    request.auth = { ...request.auth, type: 'bearer', token: read('token') }
    return
  }
  if (type === 'basic') {
    request.auth = { ...request.auth, type: 'basic', username: read('username'), password: read('password') }
    return
  }
  if (type === 'apikey') {
    const inQuery = read('in') === 'query'
    request.auth = { ...request.auth, type: inQuery ? 'apikey-query' : 'apikey-header', keyName: read('key'), keyValue: read('value') }
    return
  }
  if (type === 'oauth2') {
    request.auth = {
      ...request.auth,
      type: 'oauth2',
      oauth2: {
        authUrl: read('authUrl'),
        tokenUrl: read('accessTokenUrl'),
        clientId: read('clientId'),
        clientSecret: read('clientSecret'),
        scope: read('scope'),
        accessToken: read('accessToken'),
      },
    }
  }
}

function postmanUrl(raw: unknown): { url: string; query: KeyValue[] } {
  if (typeof raw === 'string') return { url: raw, query: [] }
  if (!isRecord(raw)) return { url: '', query: [] }
  const rawText = text(raw.raw)
  // The raw string already spells the query, so appending the structured list too would send every
  // parameter twice.
  if (rawText) return { url: rawText, query: [] }
  const query = pairs(raw.query)
  const protocol = text(raw.protocol)
  const host = asArray(raw.host).map((part) => text(part)).join('.')
  const path = asArray(raw.path).map((part) => text(part)).join('/')
  const base = host ? `${protocol ? `${protocol}://` : ''}${host}${path ? `/${path}` : ''}` : path
  return { url: base, query }
}

function fromPostmanCollection(value: Record<string, unknown>): { nodes: CollectionNode[]; globals: EnvVariable[] } {
  const nodes: CollectionNode[] = []
  const globals: EnvVariable[] = []
  let order = 0

  const walk = (items: unknown[], parentId: string | null) => {
    for (const raw of items) {
      if (!isRecord(raw)) continue
      order += 1
      const name = text(raw.name, 'Untitled')
      if (Array.isArray(raw.item)) {
        const folder = folderNode(name, parentId, order)
        nodes.push(folder)
        walk(raw.item, folder.id)
        continue
      }
      if (!isRecord(raw.request)) continue
      const request = defaultRequest()
      request.method = methodOf(raw.request.method)
      const { url, query } = postmanUrl(raw.request.url)
      request.url = withQuery(url, query)
      request.params = []
      request.headers = pairs(raw.request.header)
      bodyFrom(raw.request.body, request)
      authFrom(raw.request.auth, request)
      if (typeof raw.request.body === 'string') {
        request.bodyType = 'raw'
        request.body = raw.request.body
      }
      nodes.push(requestNode(name, parentId, order, request))
    }
  }

  walk(asArray(value.item), null)
  for (const raw of asArray(value.variable)) {
    const row = pair(raw)
    if (row) globals.push({ id: newApiTesterId(), key: row.key, value: row.value, enabled: row.enabled })
  }
  return { nodes, globals }
}

function fromPostmanEnvironment(value: Record<string, unknown>): Environment {
  return {
    id: newApiTesterId(),
    name: text(value.name, 'Imported environment'),
    variables: asArray(value.values).map((raw) => {
      const row = pair(raw)
      const secret = isRecord(raw) && raw.type === 'secret'
      return row
        ? { id: newApiTesterId(), key: row.key, value: row.value, enabled: row.enabled, ...(secret ? { secret: true } : {}) }
        : null
    }).filter((entry): entry is EnvVariable => entry !== null),
  }
}

function fromInsomnia(value: Record<string, unknown>): { nodes: CollectionNode[]; environments: Environment[]; globals: EnvVariable[] } {
  const resources = asArray(value.resources)
  const nodes: CollectionNode[] = []
  const environments: Environment[] = []
  const globals: EnvVariable[] = []
  const idMap = new Map<string, string>()
  let order = 0

  for (const raw of resources) {
    if (!isRecord(raw)) continue
    const type = text(raw._type)
    if (type === 'request_group') {
      order += 1
      const folder = folderNode(text(raw.name, 'Untitled'), null, order)
      idMap.set(text(raw._id), folder.id)
      nodes.push(folder)
    }
  }
  for (const raw of resources) {
    if (!isRecord(raw)) continue
    if (text(raw._type) !== 'request') continue
    order += 1
    const request = defaultRequest()
    request.method = methodOf(raw.method)
    request.url = text(raw.url)
    request.params = []
    request.headers = asArray(raw.headers).map((entry) => {
      if (!isRecord(entry)) return null
      return { id: newApiTesterId(), key: text(entry.name), value: text(entry.value), enabled: entry.disabled !== true }
    }).filter((entry): entry is KeyValue => entry !== null)
    const body = isRecord(raw.body) ? raw.body : null
    if (body) {
      const mime = text(body.mimeType)
      request.bodyType = mime.includes('json') ? 'json' : mime.includes('x-www-form-urlencoded') ? 'form-urlencoded' : mime ? 'raw' : 'none'
      request.body = text(body.text)
      if (request.bodyType === 'form-urlencoded') {
        request.formFields = pairs(body.params)
        request.body = ''
      }
    }
    const parent = idMap.get(text(raw.parentId))
    nodes.push(requestNode(text(raw.name, 'Untitled'), parent ?? null, order, request))
  }
  for (const raw of resources) {
    if (!isRecord(raw) || text(raw._type) !== 'environment') continue
    const data = isRecord(raw.data) ? raw.data : {}
    const variables = Object.entries(data).map(([key, entry]) => ({
      id: newApiTesterId(),
      key,
      value: text(entry),
      enabled: true,
    }))
    if (text(raw.name) === 'Base Environment') globals.push(...variables)
    else environments.push({ id: newApiTesterId(), name: text(raw.name, 'Imported environment'), variables })
  }
  return { nodes, environments, globals }
}

function fromOpenApi(value: Record<string, unknown>): { nodes: CollectionNode[] } {
  const nodes: CollectionNode[] = []
  const servers = asArray(value.servers)
  const base = isRecord(servers[0]) ? text(servers[0].url).replace(/\/$/, '') : ''
  const paths = isRecord(value.paths) ? value.paths : {}
  let order = 0
  for (const [path, operations] of Object.entries(paths)) {
    if (!isRecord(operations)) continue
    for (const [verb, operation] of Object.entries(operations)) {
      if (!HTTP_METHODS.includes(verb.toUpperCase() as HttpMethod)) continue
      if (!isRecord(operation)) continue
      order += 1
      const request = defaultRequest()
      request.method = methodOf(verb)
      const query = asArray(operation.parameters)
        .filter((entry) => isRecord(entry) && text(entry.in) === 'query')
        .map((entry) => pair({ key: text((entry as Record<string, unknown>).name), value: '' }))
        .filter((entry): entry is KeyValue => entry !== null)
      request.url = withQuery(`${base}${path}`, query)
      request.params = []
      request.headers = asArray(operation.parameters)
        .filter((entry) => isRecord(entry) && text(entry.in) === 'header')
        .map((entry) => pair({ key: text((entry as Record<string, unknown>).name), value: '' }))
        .filter((entry): entry is KeyValue => entry !== null)
      const requestBody = isRecord(operation.requestBody) ? operation.requestBody : null
      const content = requestBody && isRecord(requestBody.content) ? requestBody.content : null
      const firstMedia = content ? Object.keys(content)[0] : undefined
      if (firstMedia) {
        request.bodyType = firstMedia.includes('json') ? 'json' : 'raw'
        const media = isRecord(content?.[firstMedia]) ? (content?.[firstMedia] as Record<string, unknown>) : {}
        const example = isRecord(media.example) ? media.example : undefined
        request.body = example ? JSON.stringify(example, null, 2) : ''
      }
      nodes.push(requestNode(text(operation.summary ?? operation.operationId, `${verb.toUpperCase()} ${path}`), null, order, request))
    }
  }
  return { nodes }
}

function fromHar(value: Record<string, unknown>): { nodes: CollectionNode[] } {
  const log = isRecord(value.log) ? value.log : {}
  const nodes: CollectionNode[] = []
  let order = 0
  for (const entry of asArray(log.entries)) {
    if (!isRecord(entry) || !isRecord(entry.request)) continue
    order += 1
    const raw = entry.request
    const request = defaultRequest()
    request.method = methodOf(raw.method)
    request.url = text(raw.url)
    request.params = []
    request.headers = asArray(raw.headers).map((header) => pair(header)).filter((row): row is KeyValue => row !== null)
    const postData = isRecord(raw.postData) ? raw.postData : null
    if (postData) {
      const mime = text(postData.mimeType)
      request.bodyType = mime.includes('json') ? 'json' : mime.includes('x-www-form-urlencoded') ? 'form-urlencoded' : 'raw'
      request.body = text(postData.text)
      if (request.bodyType === 'form-urlencoded') {
        request.formFields = pairs(postData.params)
        request.body = ''
      }
    }
    nodes.push(requestNode(`${request.method} ${request.url}`, null, order, request))
  }
  return { nodes }
}

/** Which format a parsed file is, or `null` when it is none of the ones this module reads. */
export function detectImportFormat(value: unknown): ImportFormat | null {
  if (!isRecord(value)) return null
  const info = isRecord(value.info) ? value.info : null
  if (info && typeof info.schema === 'string' && info.schema.includes('getpostman.com')) return 'postman-collection'
  if (Array.isArray(value.values) && typeof value.name === 'string' && !Array.isArray(value.item)) return 'postman-environment'
  if (Array.isArray(value.nodes)) return 'native'
  if (Array.isArray(value.resources) && String(value.__export_format) === '4') return 'insomnia'
  if (typeof value.openapi === 'string' || typeof value.swagger === 'string') return 'openapi'
  if (isRecord(value.log) && Array.isArray(value.log.entries)) return 'har'
  return null
}

function emptyState() {
  return {
    version: 1,
    nodes: [] as CollectionNode[],
    environments: [] as Environment[],
    globalVariables: [] as EnvVariable[],
    tags: [],
    cookies: [],
    settings: {
      followRedirects: true,
      autoPrettify: true,
      timeoutMs: 30_000,
      splitDirection: 'vertical' as const,
      sidebarCollapsed: false,
    },
    activeEnvId: null,
  }
}

/** The module's own state for a parsed file of any supported format. */
export function importState(value: unknown, workspaceId: string): ApiTesterState {
  const format = detectImportFormat(value)
  if (!format) throw new Error('unsupported_format')
  const base = emptyState()
  if (format === 'native') return normalizeState(value, workspaceId)
  if (format === 'postman-environment') {
    return normalizeState({ ...base, environments: [fromPostmanEnvironment(value as Record<string, unknown>)] }, workspaceId)
  }
  if (format === 'postman-collection') {
    const { nodes, globals } = fromPostmanCollection(value as Record<string, unknown>)
    return normalizeState({ ...base, nodes, globalVariables: globals }, workspaceId)
  }
  if (format === 'insomnia') {
    const { nodes, environments, globals } = fromInsomnia(value as Record<string, unknown>)
    return normalizeState({ ...base, nodes, environments, globalVariables: globals }, workspaceId)
  }
  if (format === 'openapi') return normalizeState({ ...base, ...fromOpenApi(value as Record<string, unknown>) }, workspaceId)
  return normalizeState({ ...base, ...fromHar(value as Record<string, unknown>) }, workspaceId)
}

/** A Postman v2.1 collection for the current state, so an export can be opened elsewhere. */
export function toPostmanCollection(state: ApiTesterState): unknown {
  const byParent = new Map<string | null, CollectionNode[]>()
  for (const node of state.nodes) {
    const list = byParent.get(node.parentId) ?? []
    list.push(node)
    byParent.set(node.parentId, list)
  }
  const toItem = (node: CollectionNode): unknown => {
    if (node.type === 'folder') {
      return { name: node.name, item: (byParent.get(node.id) ?? []).map(toItem) }
    }
    const request = node.request ?? defaultRequest()
    return {
      name: node.name,
      request: {
        method: request.method,
        header: request.headers.map((header) => ({ key: header.key, value: header.value, disabled: !header.enabled })),
        url: { raw: request.url },
        body: request.bodyType === 'none' ? undefined : {
          mode: request.bodyType === 'form-urlencoded' ? 'urlencoded' : request.bodyType === 'form-data' ? 'formdata' : 'raw',
          raw: request.bodyType === 'json' || request.bodyType === 'raw' ? request.body : undefined,
          urlencoded: request.bodyType === 'form-urlencoded' ? request.formFields.map((field) => ({ key: field.key, value: field.value, disabled: !field.enabled })) : undefined,
          formdata: request.bodyType === 'form-data' ? request.formFields.map((field) => ({ key: field.key, value: field.value, disabled: !field.enabled, type: field.isFile ? 'file' : 'text' })) : undefined,
          options: request.bodyType === 'json' ? { raw: { language: 'json' } } : undefined,
        },
      },
    }
  }
  return {
    info: {
      _postman_id: state.workspaceId,
      name: 'Inkstone API Tester',
      schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
    },
    item: (byParent.get(null) ?? []).map(toItem),
    variable: state.globalVariables.map((variable) => ({ key: variable.key, value: variable.value, disabled: !variable.enabled })),
  }
}

