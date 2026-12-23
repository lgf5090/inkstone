import { newApiTesterId } from '@shared/development/api-tester/ids'
import { defaultRequest } from '@shared/development/api-tester/state'
import type { AuthConfig, CollectionNode, HttpMethod, KeyValue } from '@shared/development/api-tester/types'
import { HTTP_METHODS } from '@shared/development/api-tester/types'
import { asArray, isRecord, methodOf, pair, pairs, requestNode, text, valueText, withQuery } from './import-readers'

type Warnings = Set<string>

function warn(warnings: Warnings, field: string): void {
  warnings.add(field)
}

type Resolver = (node: unknown) => unknown

/** Resolves local JSON pointers (`#/components/schemas/...`, `#/definitions/...`) with a cycle guard. */
function pointerResolver(root: Record<string, unknown>): Resolver {
  return (node) => {
    let current = node
    let hops = 0
    while (isRecord(current) && typeof current.$ref === 'string' && hops < 20) {
      const ref = current.$ref
      if (!ref.startsWith('#/')) break
      const parts = ref.slice(2).split('/').map((part) => part.replace(/~1/g, '/').replace(/~0/g, '~'))
      let target: unknown = root
      for (const part of parts) target = isRecord(target) ? target[part] : undefined
      if (target === undefined) break
      current = target
      hops += 1
    }
    return current
  }
}

function exampleFromSchema(rawSchema: unknown, resolve: Resolver, depth = 0): unknown {
  if (depth > 6) return undefined
  const schema = resolve(rawSchema)
  if (!isRecord(schema)) return undefined
  if (schema.example !== undefined) return schema.example
  if (schema.default !== undefined) return schema.default
  if (Array.isArray(schema.enum) && schema.enum.length > 0) return schema.enum[0]
  if (Array.isArray(schema.allOf)) {
    const merged: Record<string, unknown> = {}
    let any = false
    for (const part of schema.allOf) {
      const value = exampleFromSchema(part, resolve, depth + 1)
      if (isRecord(value)) {
        Object.assign(merged, value)
        any = true
      }
    }
    if (any) return merged
  }
  for (const key of ['oneOf', 'anyOf']) {
    const alternatives = schema[key]
    if (Array.isArray(alternatives) && alternatives.length > 0) return exampleFromSchema(alternatives[0], resolve, depth + 1)
  }
  if (isRecord(schema.properties)) {
    const result: Record<string, unknown> = {}
    for (const [key, property] of Object.entries(schema.properties)) {
      const value = exampleFromSchema(property, resolve, depth + 1)
      if (value !== undefined) result[key] = value
    }
    return result
  }
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type
  if (type === 'array') {
    const item = exampleFromSchema(schema.items, resolve, depth + 1)
    return item === undefined ? [] : [item]
  }
  if (type === 'boolean') return true
  if (type === 'integer' || type === 'number') return 0
  if (type === 'object') return {}
  if (type === 'string' || type === undefined) {
    const format = text(schema.format)
    if (format === 'date') return '2024-01-01'
    if (format === 'date-time') return '2024-01-01T00:00:00Z'
    return 'string'
  }
  return undefined
}

function mediaExample(media: Record<string, unknown>, resolve: Resolver): unknown {
  if (media.example !== undefined) return media.example
  if (isRecord(media.examples)) {
    const first = resolve(Object.values(media.examples)[0])
    if (isRecord(first)) {
      if (first.value !== undefined) return first.value
      return exampleFromSchema(first, resolve)
    }
  }
  return exampleFromSchema(media.schema, resolve)
}

interface SecurityScheme {
  name: string
  auth: AuthConfig
}

function authFromScheme(name: string, rawScheme: unknown, resolve: Resolver, warnings: Warnings): SecurityScheme | null {
  const scheme = resolve(rawScheme)
  if (!isRecord(scheme)) return null
  const type = text(scheme.type).toLowerCase()
  const base: AuthConfig = defaultRequest().auth
  if (type === 'apikey') {
    const inQuery = text(scheme.in) === 'query'
    if (!inQuery && text(scheme.in) !== 'header') {
      warn(warnings, `securityScheme:${name}`)
      return null
    }
    return {
      name,
      auth: { ...base, type: inQuery ? 'apikey-query' : 'apikey-header', keyName: text(scheme.name), keyValue: '' },
    }
  }
  if (type === 'http') {
    const httpScheme = text(scheme.scheme).toLowerCase()
    if (httpScheme === 'bearer') return { name, auth: { ...base, type: 'bearer', token: '' } }
    if (httpScheme === 'basic') return { name, auth: { ...base, type: 'basic', username: '', password: '' } }
    warn(warnings, `securityScheme:${name}`)
    return null
  }
  if (type === 'basic') return { name, auth: { ...base, type: 'basic', username: '', password: '' } }
  if (type === 'oauth2') {
    const flows = isRecord(scheme.flows) ? scheme.flows : { [text(scheme.flow)]: scheme }
    const flow = isRecord(flows.authorizationCode)
      ? flows.authorizationCode
      : isRecord(flows.clientCredentials)
        ? flows.clientCredentials
        : isRecord(flows.implicit)
          ? flows.implicit
          : isRecord(flows.password)
            ? flows.password
            : isRecord(flows.accessCode)
              ? flows.accessCode
              : isRecord(flows.application)
                ? flows.application
                : null
    const scopes = flow && isRecord(flow.scopes) ? Object.keys(flow.scopes).join(' ') : ''
    return {
      name,
      auth: {
        ...base,
        type: 'oauth2',
        oauth2: {
          authUrl: flow ? text(flow.authorizationUrl ?? flow.authUrl) : text(scheme.authorizationUrl),
          tokenUrl: flow ? text(flow.tokenUrl) : text(scheme.tokenUrl),
          clientId: '',
          clientSecret: '',
          scope: scopes,
          accessToken: '',
        },
      },
    }
  }
  warn(warnings, `securityScheme:${name}`)
  return null
}

function operationAuth(
  security: unknown,
  schemes: Map<string, SecurityScheme>,
  warnings: Warnings,
): AuthConfig | undefined {
  if (!Array.isArray(security)) return undefined
  for (const requirement of security) {
    if (!isRecord(requirement)) continue
    const name = Object.keys(requirement)[0]
    if (!name) continue
    const scheme = schemes.get(name)
    if (scheme) return { ...scheme.auth }
    warn(warnings, `security:${name}`)
  }
  return undefined
}

function paramValue(rawParam: unknown, resolve: Resolver): string {
  const param = resolve(rawParam)
  if (!isRecord(param)) return ''
  const schema = resolve(param.schema)
  const firstExample = isRecord(param.examples) ? resolve(Object.values(param.examples)[0]) : undefined
  const candidates = [
    param.example,
    isRecord(firstExample) ? firstExample.value : undefined,
    isRecord(schema) ? schema.example : undefined,
    param.default,
    isRecord(schema) ? schema.default : undefined,
  ]
  for (const candidate of candidates) {
    if (candidate !== undefined && candidate !== null) return valueText(candidate)
  }
  return ''
}

function formFieldsFromExample(example: unknown, resolve: Resolver, schema: unknown): KeyValue[] {
  if (isRecord(example)) {
    return Object.entries(example).map(([key, value]) => ({
      id: newApiTesterId(),
      key,
      value: valueText(value),
      enabled: true,
    }))
  }
  const resolved = resolve(schema)
  if (isRecord(resolved) && isRecord(resolved.properties)) {
    return Object.entries(resolved.properties).map(([key, property]) => {
      const prop = resolve(property)
      const format = isRecord(prop) ? text(prop.format) : ''
      const isFile = format === 'binary'
      return {
        id: newApiTesterId(),
        key,
        value: isFile ? '' : valueText(exampleFromSchema(prop, resolve) ?? ''),
        enabled: true,
        ...(isFile ? { isFile: true, fileName: key } : {}),
      }
    })
  }
  return []
}

export function fromOpenApi(value: Record<string, unknown>, warnings: Warnings): { nodes: CollectionNode[] } {
  const nodes: CollectionNode[] = []
  const resolve = pointerResolver(value)
  const swagger2 = typeof value.swagger === 'string'
  let base = ''
  if (swagger2) {
    const host = text(value.host)
    const scheme = asArray(value.schemes).map((entry) => text(entry)).find(Boolean) ?? 'https'
    const basePath = text(value.basePath)
    if (host) base = `${scheme}://${host}${basePath}`.replace(/\/$/, '')
    else base = basePath.replace(/\/$/, '')
  } else {
    const server = asArray(value.servers).map((entry) => resolve(entry)).find(isRecord)
    if (server) {
      const variables = isRecord(server.variables) ? server.variables : {}
      base = text(server.url)
        .replace(/\{([^}]+)\}/g, (_, name: string) => {
          const variable = isRecord(variables[name]) ? variables[name] : {}
          const fallback = asArray(variable.enum).map((entry) => text(entry)).find(Boolean)
          return text(variable.default) || fallback || ''
        })
        .replace(/\/$/, '')
    }
  }

  const schemes = new Map<string, SecurityScheme>()
  if (swagger2 && isRecord(value.securityDefinitions)) {
    for (const [name, scheme] of Object.entries(value.securityDefinitions)) {
      const parsed = authFromScheme(name, scheme, resolve, warnings)
      if (parsed) schemes.set(name, parsed)
    }
  }
  const components = isRecord(value.components) ? value.components : null
  if (components && isRecord(components.securitySchemes)) {
    for (const [name, scheme] of Object.entries(components.securitySchemes)) {
      const parsed = authFromScheme(name, scheme, resolve, warnings)
      if (parsed) schemes.set(name, parsed)
    }
  }

  const paths = isRecord(value.paths) ? value.paths : {}
  let order = 0
  for (const [path, rawPathItem] of Object.entries(paths)) {
    const pathItem = resolve(rawPathItem)
    if (!isRecord(pathItem)) continue
    const pathParams = asArray(pathItem.parameters)
    for (const [verb, rawOperation] of Object.entries(pathItem)) {
      if (!HTTP_METHODS.includes(verb.toUpperCase() as HttpMethod)) continue
      const operation = resolve(rawOperation)
      if (!isRecord(operation)) continue
      order += 1
      const request = defaultRequest()
      request.method = methodOf(verb)
      // Operation parameters override path-level parameters with the same name and location.
      const merged = new Map<string, unknown>()
      for (const entry of [...pathParams, ...asArray(operation.parameters)]) {
        const param = resolve(entry)
        if (!isRecord(param)) continue
        const location = text(param.in)
        if (!location) continue
        merged.set(`${location}:${text(param.name)}`, param)
      }
      const parameters = [...merged.values()].filter(isRecord)
      const query: KeyValue[] = []
      const headerRows: KeyValue[] = []
      const cookieRows: string[] = []
      let resolvedPath = path
      for (const param of parameters) {
        const location = text(param.in)
        const name = text(param.name)
        if (location === 'path') {
          const example = paramValue(param, resolve)
          if (example) resolvedPath = resolvedPath.replace(`{${name}}`, encodeURIComponent(example))
        } else if (location === 'query') {
          query.push({ id: newApiTesterId(), key: name, value: paramValue(param, resolve), enabled: true })
        } else if (location === 'header') {
          headerRows.push({ id: newApiTesterId(), key: name, value: paramValue(param, resolve), enabled: true })
        } else if (location === 'cookie') {
          cookieRows.push(`${name}=${paramValue(param, resolve)}`)
        }
      }
      request.params = []
      request.url = withQuery(`${base}${resolvedPath}`, query)
      request.headers = headerRows
      if (cookieRows.length > 0) {
        request.headers.push({ id: newApiTesterId(), key: 'Cookie', value: cookieRows.join('; '), enabled: true })
      }

      if (swagger2) {
        const bodyParam = parameters.find((param) => text(param.in) === 'body')
        const formParams = parameters.filter((param) => text(param.in) === 'formData')
        if (bodyParam) {
          const schema = resolve(bodyParam.schema)
          request.bodyType = 'json'
          const example = exampleFromSchema(schema, resolve) ?? (isRecord(schema) ? schema.example : undefined)
          request.body = example === undefined ? '' : JSON.stringify(example, null, 2)
        } else if (formParams.length > 0) {
          request.bodyType = formParams.some((param) => text((resolve(param) as Record<string, unknown> | null)?.type) === 'file') ? 'form-data' : 'form-urlencoded'
          request.formFields = formParams.map((param) => {
            const type = text(param.type)
            return {
              id: newApiTesterId(),
              key: text(param.name),
              value: paramValue(param, resolve),
              enabled: true,
              ...(type === 'file' ? { isFile: true, fileName: text(param.name) } : {}),
            }
          })
        }
      } else {
        const rawBody = resolve(operation.requestBody)
        const content = isRecord(rawBody) && isRecord(rawBody.content) ? rawBody.content : null
        if (content) {
          const mediaTypes = Object.keys(content)
          const mediaType = mediaTypes.find((type) => type.includes('json'))
            ?? mediaTypes.find((type) => type.includes('multipart/form-data'))
            ?? mediaTypes.find((type) => type.includes('x-www-form-urlencoded'))
            ?? mediaTypes[0]
          if (mediaType) {
            const media = isRecord(content[mediaType]) ? content[mediaType] as Record<string, unknown> : {}
            const example = mediaExample(media, resolve)
            if (mediaType.includes('json')) {
              request.bodyType = 'json'
              request.body = example === undefined ? '' : typeof example === 'string' ? example : JSON.stringify(example, null, 2)
            } else if (mediaType.includes('multipart/form-data')) {
              request.bodyType = 'form-data'
              request.formFields = formFieldsFromExample(example, resolve, media.schema)
            } else if (mediaType.includes('x-www-form-urlencoded')) {
              request.bodyType = 'form-urlencoded'
              request.formFields = formFieldsFromExample(example, resolve, media.schema)
            } else {
              request.bodyType = 'raw'
              request.body = example === undefined ? '' : typeof example === 'string' ? example : JSON.stringify(example, null, 2)
            }
          }
        }
      }

      const auth = operationAuth(operation.security ?? value.security, schemes, warnings)
      if (auth) request.auth = auth
      const summary = text(operation.summary) || text(operation.operationId) || `${verb.toUpperCase()} ${path}`
      const node = requestNode(summary, null, order, request, { description: text(operation.description) || undefined })
      nodes.push(node)
    }
  }
  return { nodes }
}

export function fromHar(value: Record<string, unknown>, warnings: Warnings): { nodes: CollectionNode[] } {
  const log = isRecord(value.log) ? value.log : {}
  const nodes: CollectionNode[] = []
  let order = 0
  for (const entry of asArray(log.entries)) {
    if (!isRecord(entry) || !isRecord(entry.request)) continue
    order += 1
    const raw = entry.request
    const request = defaultRequest()
    request.method = methodOf(raw.method)
    request.params = []
    const queryString = asArray(raw.queryString).map(pair).filter((row): row is KeyValue => row !== null)
    request.url = withQuery(text(raw.url), queryString)
    request.headers = asArray(raw.headers).map((header) => pair(header)).filter((row): row is KeyValue => row !== null)
    const cookies = asArray(raw.cookies)
      .filter(isRecord)
      .map((cookie) => `${text(cookie.name)}=${text(cookie.value)}`)
      .filter((entry) => entry !== '=')
    if (cookies.length > 0) {
      const existing = request.headers.find((header) => header.enabled && header.key.toLowerCase() === 'cookie')
      if (existing) existing.value = existing.value ? `${existing.value}; ${cookies.join('; ')}` : cookies.join('; ')
      else request.headers.push({ id: newApiTesterId(), key: 'Cookie', value: cookies.join('; '), enabled: true })
    }
    if (raw.httpVersion) warn(warnings, 'httpVersion')
    const postData = isRecord(raw.postData) ? raw.postData : null
    if (postData) {
      const mime = text(postData.mimeType)
      if (mime.includes('multipart/form-data')) {
        request.bodyType = 'form-data'
        request.formFields = asArray(postData.params).map((param) => {
          if (!isRecord(param)) return null
          const fileName = text(param.fileName)
          return {
            id: newApiTesterId(),
            key: text(param.name),
            value: text(param.value),
            enabled: true,
            ...(fileName ? { isFile: true, fileName } : {}),
          }
        }).filter((row): row is KeyValue => row !== null)
      } else {
        request.bodyType = mime.includes('json') ? 'json' : mime.includes('x-www-form-urlencoded') ? 'form-urlencoded' : 'raw'
        request.body = text(postData.text)
        if (request.bodyType === 'form-urlencoded') {
          request.formFields = pairs(postData.params)
          request.body = ''
        }
      }
    }
    const label = text(entry.comment) || `${request.method} ${request.url}`
    nodes.push(requestNode(label, null, order, request))
  }
  return { nodes }
}
