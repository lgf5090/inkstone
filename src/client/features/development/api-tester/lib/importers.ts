import { parse as parseYaml } from 'yaml'
import { API_TESTER_STATE_VERSION } from '@shared/development/api-tester/limits'
import { defaultRequest, normalizeState } from '@shared/development/api-tester/state'
import type {
  ApiTesterState,
  AuthConfig,
  CollectionNode,
  Environment,
  EnvVariable,
  HttpRequestConfig,
  KeyValue,
} from '@shared/development/api-tester/types'
import {
  fromInsomnia,
  fromPostmanCollection,
  fromPostmanEnvironment,
  isRecord,
} from './import-readers'
import { fromHar, fromOpenApi } from './import-openapi'

/**
 * Readers for the collection formats other clients export.
 *
 * Everything here answers the same two questions — is this file one of the formats we read, and what
 * does it become in this module's own shape — so the dialog can accept a file without asking the
 * reader which client it came from. `normalizeState` still has the last word: whatever a reader
 * produces here is treated as untrusted input on the way in.
 */

export type ImportFormat = 'native' | 'postman-collection' | 'postman-environment' | 'insomnia' | 'openapi' | 'har'

export interface ImportReport {
  state: ApiTesterState
  format: ImportFormat
  /** Source fields the importer could not represent, shown to the reader after the import. */
  warnings: string[]
}

/** Parses JSON first, then YAML (OpenAPI specifications are commonly YAML). */
export function parseImportText(text: string): unknown {
  const trimmed = text.trim()
  if (!trimmed) throw new Error('unsupported_format')
  try {
    return JSON.parse(trimmed) as unknown
  } catch {
    try {
      return parseYaml(trimmed) as unknown
    } catch {
      throw new Error('unsupported_format')
    }
  }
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
    version: API_TESTER_STATE_VERSION,
    nodes: [] as CollectionNode[],
    environments: [] as Environment[],
    globalVariables: [] as EnvVariable[],
    collectionVariables: [] as EnvVariable[],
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

/** Imports any supported format and reports the source fields that had no equivalent here. */
export function importStateWithReport(value: unknown, workspaceId: string): ImportReport {
  const format = detectImportFormat(value)
  if (!format) throw new Error('unsupported_format')
  const warnings = new Set<string>()
  const base = emptyState()
  const report = (state: ApiTesterState): ImportReport => ({
    state,
    format,
    warnings: [...warnings],
  })
  if (format === 'native') return report(normalizeState(value, workspaceId))
  if (format === 'postman-environment') {
    return report(normalizeState({ ...base, environments: [fromPostmanEnvironment(value as Record<string, unknown>)] }, workspaceId))
  }
  if (format === 'postman-collection') {
    const { nodes, collectionVariables } = fromPostmanCollection(value as Record<string, unknown>, warnings)
    return report(normalizeState({ ...base, nodes, collectionVariables }, workspaceId))
  }
  if (format === 'insomnia') {
    const { nodes, environments, globals } = fromInsomnia(value as Record<string, unknown>, warnings)
    return report(normalizeState({ ...base, nodes, environments, globalVariables: globals }, workspaceId))
  }
  if (format === 'openapi') {
    return report(normalizeState({ ...base, ...fromOpenApi(value as Record<string, unknown>, warnings) }, workspaceId))
  }
  return report(normalizeState({ ...base, ...fromHar(value as Record<string, unknown>, warnings) }, workspaceId))
}

/** The module's own state for a parsed file of any supported format. */
export function importState(value: unknown, workspaceId: string): ApiTesterState {
  return importStateWithReport(value, workspaceId).state
}

function exportHeaders(rows: KeyValue[]): Array<{ key: string; value: string; disabled: boolean }> {
  return rows.map((header) => ({ key: header.key, value: header.value, disabled: !header.enabled }))
}

function exportAuth(auth: AuthConfig | undefined): unknown {
  if (!auth || auth.type === 'inherit') return undefined
  if (auth.type === 'none') return { type: 'noauth' }
  const entry = (key: string, value: string) => ({ key, value, type: 'string' })
  if (auth.type === 'bearer') return { type: 'bearer', bearer: [entry('token', auth.token)] }
  if (auth.type === 'basic') {
    return { type: 'basic', basic: [entry('username', auth.username), entry('password', auth.password)] }
  }
  if (auth.type === 'apikey-header' || auth.type === 'apikey-query') {
    return {
      type: 'apikey',
      apikey: [
        entry('key', auth.keyName),
        entry('value', auth.keyValue),
        entry('in', auth.type === 'apikey-query' ? 'query' : 'header'),
      ],
    }
  }
  if (auth.type === 'oauth2') {
    const oauth = auth.oauth2
    return {
      type: 'oauth2',
      oauth2: [
        entry('authUrl', oauth?.authUrl ?? ''),
        entry('accessTokenUrl', oauth?.tokenUrl ?? ''),
        entry('clientId', oauth?.clientId ?? ''),
        entry('clientSecret', oauth?.clientSecret ?? ''),
        entry('scope', oauth?.scope ?? ''),
        entry('accessToken', oauth?.accessToken ?? ''),
      ],
    }
  }
  if (auth.type === 'digest') {
    return {
      type: 'digest',
      digest: [
        entry('username', auth.digest?.username ?? auth.username),
        entry('password', auth.digest?.password ?? auth.password),
        entry('algorithm', auth.digest?.algorithm ?? 'MD5'),
      ],
    }
  }
  if (auth.type === 'aws-sigv4') {
    const aws = auth.awsSigV4
    return {
      type: 'awsv4',
      awsv4: [
        entry('accessKey', aws?.accessKeyId ?? ''),
        entry('secretKey', aws?.secretAccessKey ?? ''),
        entry('region', aws?.region ?? ''),
        entry('service', aws?.service ?? ''),
        entry('sessionToken', aws?.sessionToken ?? ''),
      ],
    }
  }
  return undefined
}

function exportEvents(node: CollectionNode): unknown {
  const events: Array<{ listen: string; script: { type: string; exec: string[] } }> = []
  if (node.preScript?.trim()) {
    events.push({ listen: 'prerequest', script: { type: 'text/javascript', exec: node.preScript.split('\n') } })
  }
  if (node.tests?.trim()) {
    events.push({ listen: 'test', script: { type: 'text/javascript', exec: node.tests.split('\n') } })
  }
  return events.length > 0 ? events : undefined
}

function exportBody(request: HttpRequestConfig, kind: string | undefined): unknown {
  if (kind === 'graphql') {
    return { mode: 'graphql', graphql: { query: request.graphqlQuery, variables: request.graphqlVariables || '{}' } }
  }
  if (request.bodyType === 'none') return undefined
  if (request.bodyType === 'json' || request.bodyType === 'raw') {
    return {
      mode: 'raw',
      raw: request.body,
      options: request.bodyType === 'json' ? { raw: { language: 'json' } } : undefined,
    }
  }
  if (request.bodyType === 'form-urlencoded') {
    return {
      mode: 'urlencoded',
      urlencoded: request.formFields.map((field) => ({ key: field.key, value: field.value, disabled: !field.enabled })),
    }
  }
  if (request.bodyType === 'form-data') {
    return {
      mode: 'formdata',
      formdata: request.formFields.map((field) => ({
        key: field.key,
        value: field.isFile ? '' : field.value,
        disabled: !field.enabled,
        type: field.isFile ? 'file' : 'text',
        ...(field.isFile ? { src: field.fileName ?? '' } : {}),
      })),
    }
  }
  return { mode: 'file', file: { src: request.bodyFileName ?? '' } }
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
      return {
        name: node.name,
        ...(node.description ? { description: node.description } : {}),
        ...(exportAuth(node.auth) ? { auth: exportAuth(node.auth) } : {}),
        ...(exportEvents(node) ? { event: exportEvents(node) } : {}),
        item: (byParent.get(node.id) ?? []).map(toItem),
      }
    }
    if (node.kind === 'websocket') {
      const ws = node.ws ?? { url: '', headers: [] }
      const headers = exportHeaders(ws.headers)
      return {
        name: node.name,
        ...(node.description ? { description: node.description } : {}),
        request: { method: 'GET', header: headers, url: { raw: ws.url } },
        'x-inkstone-kind': 'websocket',
        'x-inkstone-ws': {
          url: ws.url,
          headers,
          ...(ws.autoReconnect ? { autoReconnect: true } : {}),
        },
      }
    }
    const request = node.request ?? defaultRequest()
    const auth = exportAuth(request.auth)
    const body = exportBody(request, node.kind)
    return {
      name: node.name,
      ...(node.description ? { description: node.description } : {}),
      ...(exportEvents(node) ? { event: exportEvents(node) } : {}),
      request: {
        method: request.method,
        header: exportHeaders(request.headers),
        url: { raw: request.url },
        ...(body ? { body } : {}),
        ...(auth ? { auth } : {}),
        ...(node.description ? { description: node.description } : {}),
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
    variable: state.collectionVariables.map((variable) => ({ key: variable.key, value: variable.value, disabled: !variable.enabled })),
  }
}