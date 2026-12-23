import { newApiTesterId } from '@shared/development/api-tester/ids'
import { defaultRequest } from '@shared/development/api-tester/state'
import type {
  AuthConfig,
  CollectionNode,
  Environment,
  EnvVariable,
  HttpMethod,
  HttpRequestConfig,
  KeyValue,
  RequestKind,
} from '@shared/development/api-tester/types'
import { HTTP_METHODS } from '@shared/development/api-tester/types'

/**
 * Format-specific readers. Each one turns a client export into this module's nodes/environments and
 * records any source fields it could not represent in `warnings`; `normalizeState` remains the final
 * trust boundary for the produced values.
 */

type Warnings = Set<string>

function warn(warnings: Warnings, field: string): void {
  warnings.add(field)
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

export function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

/** Environment values may be numbers, booleans or nested objects in imported files. */
export function valueText(value: unknown): string {
  if (typeof value === 'string') return value
  if (value === null || value === undefined) return ''
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value)
    } catch {
      return ''
    }
  }
  return String(value)
}

export function methodOf(value: unknown): HttpMethod {
  const upper = text(value).toUpperCase()
  return HTTP_METHODS.includes(upper as HttpMethod) ? (upper as HttpMethod) : 'GET'
}

/** A header/query entry in either `{ key, value, disabled }` or `{ name, value }` spelling. */
export function pair(raw: unknown): KeyValue | null {
  if (!isRecord(raw)) return null
  const key = text(raw.key ?? raw.name)
  const value = text(raw.value)
  if (!key && !value) return null
  const disabled = raw.disabled === true || raw.enabled === false
  return { id: newApiTesterId(), key, value, enabled: !disabled }
}

export function pairs(raw: unknown): KeyValue[] {
  return asArray(raw).map(pair).filter((entry): entry is KeyValue => entry !== null)
}

/** The query a URL already carries becomes the URL; the table is derived from it at render time. */
export function withQuery(url: string, query: KeyValue[]): string {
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

export function requestNode(
  name: string,
  parentId: string | null,
  order: number,
  request: HttpRequestConfig,
  options: { kind?: RequestKind; preScript?: string; tests?: string; description?: string } = {},
): CollectionNode {
  return {
    id: newApiTesterId(),
    type: 'request',
    kind: options.kind ?? 'rest',
    name,
    parentId,
    order,
    tags: [],
    updatedAt: Date.now(),
    request,
    ...(options.preScript ? { preScript: options.preScript } : {}),
    ...(options.tests ? { tests: options.tests } : {}),
    ...(options.description ? { description: options.description } : {}),
  }
}

function folderNode(
  name: string,
  parentId: string | null,
  order: number,
  options: { auth?: AuthConfig; preScript?: string; tests?: string; description?: string } = {},
): CollectionNode {
  return {
    id: newApiTesterId(),
    type: 'folder',
    name,
    parentId,
    order,
    tags: [],
    updatedAt: Date.now(),
    ...(options.auth ? { auth: options.auth } : {}),
    ...(options.preScript ? { preScript: options.preScript } : {}),
    ...(options.tests ? { tests: options.tests } : {}),
    ...(options.description ? { description: options.description } : {}),
  }
}

/** Reads Postman `event` entries (`{ listen, script: { exec } }`) into node scripts. */
function applyEvents(events: unknown, target: { preScript?: string; tests?: string }): void {
  for (const event of asArray(events)) {
    if (!isRecord(event)) continue
    const listen = text(event.listen)
    const script = isRecord(event.script) ? event.script : null
    if (!script) continue
    const exec = script.exec
    const source = Array.isArray(exec) ? exec.map((line) => valueText(line)).join('\n') : text(exec)
    if (!source.trim()) continue
    if (listen === 'prerequest') target.preScript = source
    else if (listen === 'test') target.tests = source
  }
}

function bodyFrom(raw: unknown, request: HttpRequestConfig): void {
  if (!isRecord(raw)) return
  const mode = text(raw.mode)
  if (mode === 'raw') {
    const rawOptions = isRecord(raw.options) && isRecord(raw.options.raw) ? raw.options.raw : null
    request.bodyType = text(rawOptions?.language) === 'json' ? 'json' : 'raw'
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
      if (typed.type !== 'file') return row
      const src = Array.isArray(typed.src) ? text(typed.src[0]) : text(typed.src)
      const fileName = src.split(/[\\/]/).pop() ?? ''
      return { ...row, isFile: true, ...(fileName ? { fileName } : {}) }
    }).filter((entry): entry is KeyValue => entry !== null)
    return
  }
  if (mode === 'file') {
    request.bodyType = 'binary'
    const file = isRecord(raw.file) ? raw.file : null
    const src = file ? text(file.src) : ''
    if (src) request.bodyFileName = src.split(/[\\/]/).pop() ?? src
    return
  }
  if (mode === 'graphql') {
    const graphql = isRecord(raw.graphql) ? raw.graphql : {}
    request.bodyType = 'json'
    request.graphqlQuery = text(graphql.query)
    request.graphqlVariables = typeof graphql.variables === 'string'
      ? graphql.variables
      : isRecord(graphql.variables)
        ? JSON.stringify(graphql.variables)
        : '{}'
  }
}

function authFrom(raw: unknown, request: HttpRequestConfig): boolean {
  if (!isRecord(raw)) return false
  const type = text(raw.type)
  // `inherit` is Postman's spelling for "take the folder auth"; a request left at the module's
  // default `inherit` follows the same rule. `noauth` is an explicit override to send no auth.
  if (!type || type === 'inherit') return false
  if (type === 'noauth') {
    request.auth = { ...request.auth, type: 'none' }
    return true
  }
  const entries = asArray(raw[type]).map((entry) => (isRecord(entry) ? entry : {}))
  const read = (key: string) => text(entries.find((entry) => text(entry.key) === key)?.value)
  if (type === 'bearer') {
    request.auth = { ...request.auth, type: 'bearer', token: read('token') }
    return true
  }
  if (type === 'basic') {
    request.auth = { ...request.auth, type: 'basic', username: read('username'), password: read('password') }
    return true
  }
  if (type === 'apikey') {
    const inQuery = read('in') === 'query'
    request.auth = { ...request.auth, type: inQuery ? 'apikey-query' : 'apikey-header', keyName: read('key'), keyValue: read('value') }
    return true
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
    return true
  }
  if (type === 'digest') {
    request.auth = {
      ...request.auth,
      type: 'digest',
      digest: {
        username: read('username'),
        password: read('password') || read('passwd'),
        algorithm: read('algorithm').toUpperCase().includes('SHA-256') ? 'SHA-256' : 'MD5',
      },
    }
    return true
  }
  if (type === 'awsv4') {
    request.auth = {
      ...request.auth,
      type: 'aws-sigv4',
      awsSigV4: {
        accessKeyId: read('accessKey') || read('accessKeyId'),
        secretAccessKey: read('secretKey') || read('secretAccessKey'),
        region: read('region'),
        service: read('service'),
        sessionToken: read('sessionToken'),
      },
    }
    return true
  }
  return false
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

export function fromPostmanCollection(
  value: Record<string, unknown>,
  warnings: Warnings,
): { nodes: CollectionNode[]; collectionVariables: EnvVariable[] } {
  const nodes: CollectionNode[] = []
  const collectionVariables: EnvVariable[] = []
  let order = 0

  const walk = (items: unknown[], parentId: string | null) => {
    for (const raw of items) {
      if (!isRecord(raw)) continue
      order += 1
      const name = text(raw.name, 'Untitled')
      const description = text(raw.description) || undefined
      if (raw.protocolProfileBehavior) warn(warnings, 'protocolProfileBehavior')
      if (Array.isArray(raw.item)) {
        const probe = defaultRequest()
        const folderAuth = authFrom(raw.auth, probe) ? probe.auth : undefined
        const folder = folderNode(name, parentId, order, { auth: folderAuth, description })
        applyEvents(raw.event, folder)
        nodes.push(folder)
        walk(raw.item, folder.id)
        continue
      }
      if (!isRecord(raw.request)) continue
      const request = defaultRequest()
      if (raw['x-inkstone-kind'] === 'websocket') {
        const extension = isRecord(raw['x-inkstone-ws']) ? raw['x-inkstone-ws'] : {}
        const url = text(extension.url) || postmanUrl(raw.request.url).url
        nodes.push({
          id: newApiTesterId(),
          type: 'request',
          kind: 'websocket',
          name,
          parentId,
          order,
          tags: [],
          updatedAt: Date.now(),
          ws: {
            url,
            headers: pairs(extension.headers ?? raw.request.header),
            ...(extension.autoReconnect === true ? { autoReconnect: true } : {}),
          },
          ...(description ? { description } : {}),
        })
        applyEvents(raw.event, nodes[nodes.length - 1]!)
        continue
      }
      request.method = methodOf(raw.request.method)
      const { url, query } = postmanUrl(raw.request.url)
      request.url = withQuery(url, query)
      request.params = []
      request.headers = pairs(raw.request.header)
      const body = isRecord(raw.request.body) ? raw.request.body : null
      bodyFrom(raw.request.body, request)
      if (typeof raw.request.body === 'string') {
        request.bodyType = 'raw'
        request.body = raw.request.body
      }
      const isGraphql = body !== null && text(body.mode) === 'graphql'
      authFrom(raw.request.auth, request)
      const node = requestNode(name, parentId, order, request, {
        kind: isGraphql ? 'graphql' : 'rest',
        description: text(raw.request.description) || description,
      })
      applyEvents(raw.event, node)
      nodes.push(node)
    }
  }

  walk(asArray(value.item), null)
  if (value.protocolProfileBehavior) warn(warnings, 'protocolProfileBehavior')
  const collectionScripts: { preScript?: string; tests?: string } = {}
  applyEvents(value.event, collectionScripts)
  if (collectionScripts.preScript || collectionScripts.tests) {
    // Collection-level scripts have no single request to attach to; keep them on a dedicated folder.
    const collectionName = isRecord(value.info) ? text(value.info.name, 'Collection scripts') : 'Collection scripts'
    nodes.unshift(folderNode(collectionName, null, 0, collectionScripts))
  }
  for (const raw of asArray(value.variable)) {
    const row = pair(raw)
    if (row) collectionVariables.push({ id: newApiTesterId(), key: row.key, value: row.value, enabled: row.enabled })
  }
  return { nodes, collectionVariables }
}

export function fromPostmanEnvironment(value: Record<string, unknown>): Environment {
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

export function fromInsomnia(
  value: Record<string, unknown>,
  warnings: Warnings,
): { nodes: CollectionNode[]; environments: Environment[]; globals: EnvVariable[] } {
  const resources = asArray(value.resources)
  const nodes: CollectionNode[] = []
  const environments: Environment[] = []
  const globals: EnvVariable[] = []
  const folders = new Map<string, CollectionNode>()
  let order = 0

  for (const raw of resources) {
    if (!isRecord(raw)) continue
    const type = text(raw._type)
    if (type === 'grpc_request') warn(warnings, 'grpc_request')
    if (type === 'api_spec') warn(warnings, 'api_spec')
    if (type === 'request_group') {
      order += 1
      const folder = folderNode(text(raw.name, 'Untitled'), null, order, {
        preScript: text(raw.preRequestScript) || undefined,
        tests: text(raw.afterResponseScript) || undefined,
        description: text(raw.description) || undefined,
      })
      folders.set(text(raw._id), folder)
      nodes.push(folder)
    }
  }
  // Folders are linked in a second pass because a nested group can precede its parent.
  for (const raw of resources) {
    if (!isRecord(raw) || text(raw._type) !== 'request_group') continue
    const folder = folders.get(text(raw._id))
    if (!folder) continue
    const parent = folders.get(text(raw.parentId))
    if (parent && parent.id !== folder.id) folder.parentId = parent.id
  }
  for (const raw of resources) {
    if (!isRecord(raw)) continue
    const type = text(raw._type)
    if (type !== 'request' && type !== 'websocket') continue
    order += 1
    const parent = folders.get(text(raw.parentId))?.id ?? null
    const name = text(raw.name, 'Untitled')
    const description = text(raw.description) || undefined
    const headers = asArray(raw.headers).map((entry) => {
      if (!isRecord(entry)) return null
      return { id: newApiTesterId(), key: text(entry.name), value: text(entry.value), enabled: entry.disabled !== true }
    }).filter((entry): entry is KeyValue => entry !== null)
    if (type === 'websocket') {
      nodes.push({
        id: newApiTesterId(),
        type: 'request',
        kind: 'websocket',
        name,
        parentId: parent,
        order,
        tags: [],
        updatedAt: Date.now(),
        ws: { url: text(raw.url), headers },
        ...(description ? { description } : {}),
      })
      continue
    }
    const request = defaultRequest()
    request.method = methodOf(raw.method)
    request.url = text(raw.url)
    request.params = []
    request.headers = headers
    const body = isRecord(raw.body) ? raw.body : null
    let kind: RequestKind = 'rest'
    if (body) {
      const mime = text(body.mimeType)
      const rawBody = text(body.text)
      if (mime.includes('graphql')) {
        kind = 'graphql'
        request.bodyType = 'json'
        request.graphqlQuery = rawBody
        request.graphqlVariables = '{}'
        if (rawBody.trim().startsWith('{')) {
          try {
            const parsed = JSON.parse(rawBody) as unknown
            if (isRecord(parsed) && typeof parsed.query === 'string') {
              request.graphqlQuery = parsed.query
              request.graphqlVariables = typeof parsed.variables === 'string'
                ? parsed.variables
                : JSON.stringify(parsed.variables ?? {})
            }
          } catch {
            // Plain GraphQL documents are not JSON; keep them verbatim.
          }
        }
      } else {
        request.bodyType = mime.includes('json') ? 'json' : mime.includes('x-www-form-urlencoded') ? 'form-urlencoded' : mime ? 'raw' : 'none'
        request.body = rawBody
        if (mime.includes('multipart/form-data')) {
          request.bodyType = 'form-data'
          request.formFields = asArray(body.params).map((entry) => {
            if (!isRecord(entry)) return null
            const isFile = entry.type === 'file'
            return {
              id: newApiTesterId(),
              key: text(entry.name),
              value: valueText(entry.value),
              enabled: entry.disabled !== true,
              ...(isFile ? { isFile: true, fileName: text(entry.fileName, 'file') } : {}),
            }
          }).filter((entry): entry is KeyValue => entry !== null)
          request.body = ''
        } else if (request.bodyType === 'form-urlencoded') {
          request.formFields = pairs(body.params)
          request.body = ''
        }
      }
    }
    if (raw.authentication) warn(warnings, 'authentication')
    const node = requestNode(name, parent, order, request, { kind, description })
    applyEvents(
      [
        raw.preRequestScript ? { listen: 'prerequest', script: { exec: raw.preRequestScript } } : null,
        raw.afterResponseScript ? { listen: 'test', script: { exec: raw.afterResponseScript } } : null,
      ].filter(Boolean),
      node,
    )
    nodes.push(node)
  }
  for (const raw of resources) {
    if (!isRecord(raw) || text(raw._type) !== 'environment') continue
    const data = isRecord(raw.data) ? raw.data : {}
    const variables = Object.entries(data).map(([key, entry]) => ({
      id: newApiTesterId(),
      key,
      value: valueText(entry),
      enabled: true,
    }))
    if (text(raw.name) === 'Base Environment') globals.push(...variables)
    else environments.push({ id: newApiTesterId(), name: text(raw.name, 'Imported environment'), variables })
  }
  return { nodes, environments, globals }
}


