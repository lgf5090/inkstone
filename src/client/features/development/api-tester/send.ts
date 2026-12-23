import { newApiTesterId } from '@shared/development/api-tester/ids'
import type {
  CollectionNode,
  EnvVariable,
  HistoryEntry,
  HttpRequestConfig,
  KeyValue,
  RequestKind,
  ResponseResult,
  ScriptContext,
  ToolsSettings,
} from '@shared/development/api-tester/types'
import { appendHistory, exchangeOAuthToken } from './api'
import { executeRequest, RelayClientError } from './lib/relay-client'
import { paramsFromUrl, urlFromParams } from './lib/url-params'
import { runPreScript, runTests, type TestsResult } from './lib/script-sandbox'
import type { ScriptLog } from './lib/script-vm'
import { variableRecord, type Variable } from './lib/variables'
import { effectiveAuth, effectiveScripts, variablesForNode } from './lib/inheritance'
import { mergeResponseCookies } from './lib/cookies'
import { beginRequest, cancelRequest, discardRequest, endRequest, isCurrentRequest } from './lib/inflight'
import { t, type MessageKey } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import { useApiTesterStore } from './store'

const TRANSPORT_ERROR_KEYS: Record<string, MessageKey> = {
  upstream_unreachable: 'development.apitester.error.upstream_unreachable',
  response_too_large: 'development.apitester.error.response_too_large',
  too_many_redirects: 'development.apitester.error.too_many_redirects',
  invalid_redirect: 'development.apitester.error.invalid_redirect',
  cross_origin_redirect: 'development.apitester.error.cross_origin_redirect',
}

/** Every client-side refusal the relay layer raises, mapped explicitly so none falls back to "cancelled". */
const RELAY_ERROR_KEYS: Record<RelayClientError['code'], MessageKey | null> = {
  url_required: 'development.apitester.url_required',
  url_protocol: 'development.apitester.url_protocol',
  graphql_variables: 'development.apitester.invalid_graphql_variables',
  cancelled: null,
  auth_config: null,
}

function contextFor(
  environment: Record<string, string>,
  request: { method: string; url: string; headers: HttpRequestConfig['headers']; params: HttpRequestConfig['params']; body?: string },
  response?: ScriptContext['response'],
  scope?: {
    variables?: Record<string, string>
    iterationData?: Record<string, string>
    globals?: Record<string, string>
    collectionVariables?: Record<string, string>
    info?: ScriptContext['info']
  },
): ScriptContext {
  const now = Date.now()
  return {
    environment,
    variables: scope?.variables ? { ...scope.variables } : { ...environment },
    ...(scope?.globals ? { globals: { ...scope.globals } } : {}),
    ...(scope?.collectionVariables ? { collectionVariables: { ...scope.collectionVariables } } : {}),
    ...(scope?.iterationData ? { iterationData: { ...scope.iterationData } } : {}),
    ...(scope?.info ? { info: { ...scope.info } } : {}),
    request,
    response,
    dynamic: {
      timestamp: now,
      uuid: crypto.randomUUID(),
      iso: new Date(now).toISOString(),
    },
  }
}

/** Enabled workspace globals in the same lookup shape the sandbox receives. */
function globalRecord(store: typeof useApiTesterStore): Record<string, string> {
  return variableRecord(store.getState().state.globalVariables ?? [])
}

/** Enabled workspace collection variables in the same lookup shape the sandbox receives. */
function collectionRecord(store: typeof useApiTesterStore): Record<string, string> {
  return variableRecord(store.getState().state.collectionVariables ?? [])
}

/**
 * Writes what a script asked for into the active environment, and nothing else.
 *
 * The sandbox hands back a whole environment snapshot, and a snapshot that merely lacks a key says
 * nothing: the snapshot only ever holds the enabled variables, so reading absence as a deletion would
 * drop every disabled variable on the first send that runs a script. Only the keys `pm.environment.set`
 * and `pm.environment.unset` named are treated as intent.
 */
/** Whether a script left the params table exactly as it received it. */
function sameParams(left: readonly KeyValue[], right: readonly KeyValue[]): boolean {
  if (left.length !== right.length) return false
  return left.every((entry, index) => {
    const other = right[index]
    return other !== undefined && entry.key === other.key && entry.value === other.value && entry.enabled === other.enabled
  })
}

export function applyEnvironmentChanges(
  store: typeof useApiTesterStore,
  changes: { env: Record<string, string>; envSetKeys: string[]; envUnsetKeys: string[] },
): void {
  const state = store.getState()
  const environment = state.state.environments.find((entry) => entry.id === state.state.activeEnvId)
  if (!environment) {
    if (changes.envSetKeys.length > 0 || changes.envUnsetKeys.length > 0) {
      useUi.getState().toast({ title: t('development.apitester.script_env_without_environment'), tone: 'warning' })
    }
    return
  }
  const setKeys = new Set(changes.envSetKeys)
  const unsetKeys = new Set(changes.envUnsetKeys)
  let changed = false
  const variables: EnvVariable[] = []
  const kept = new Set<string>()
  for (const variable of environment.variables) {
    if (unsetKeys.has(variable.key)) {
      changed = true
      continue
    }
    kept.add(variable.key)
    if (!setKeys.has(variable.key)) {
      variables.push(variable)
      continue
    }
    const value = changes.env[variable.key]
    if (value !== undefined && value !== variable.value) {
      changed = true
      variables.push({ ...variable, value })
    } else {
      variables.push(variable)
    }
  }
  for (const key of setKeys) {
    if (kept.has(key)) continue
    const value = changes.env[key]
    if (value === undefined) continue
    changed = true
    variables.push({ id: newApiTesterId(), key, value, enabled: true })
  }
  if (changed) store.getState().updateEnvironment(environment.id, { variables })
}

function nextScopeVariables(
  current: EnvVariable[],
  values: Record<string, string>,
  setKeys: Set<string>,
  unsetKeys: Set<string>,
): EnvVariable[] | null {
  if (setKeys.size === 0 && unsetKeys.size === 0) return null
  const next: EnvVariable[] = []
  const kept = new Set<string>()
  let changed = false
  for (const variable of current) {
    if (unsetKeys.has(variable.key)) {
      changed = true
      continue
    }
    kept.add(variable.key)
    if (!setKeys.has(variable.key)) {
      next.push(variable)
      continue
    }
    const value = values[variable.key]
    if (value !== undefined && value !== variable.value) {
      changed = true
      next.push({ ...variable, value })
    } else {
      next.push(variable)
    }
  }
  for (const key of setKeys) {
    if (kept.has(key)) continue
    const value = values[key]
    if (value === undefined) continue
    changed = true
    next.push({ id: newApiTesterId(), key, value, enabled: true })
  }
  return changed ? next : null
}

/**
 * Writes the workspace globals `pm.globals.set` / `pm.globals.unset` named. The snapshot carries
 * disabled rows too, so only the named keys are treated as intent, mirroring the environment table.
 */
export function applyGlobalChanges(
  store: typeof useApiTesterStore,
  changes: { globals: Record<string, string>; globalSetKeys: string[]; globalUnsetKeys: string[] },
): void {
  const next = nextScopeVariables(
    store.getState().state.globalVariables ?? [],
    changes.globals ?? {},
    new Set(changes.globalSetKeys ?? []),
    new Set(changes.globalUnsetKeys ?? []),
  )
  if (next) store.getState().patchState((current) => ({ ...current, globalVariables: next }))
}

/** Writes the workspace collection variables `pm.collectionVariables.set` / `unset` named. */
export function applyCollectionChanges(
  store: typeof useApiTesterStore,
  changes: { collectionVariables: Record<string, string>; collectionSetKeys: string[]; collectionUnsetKeys: string[] },
): void {
  const next = nextScopeVariables(
    store.getState().state.collectionVariables ?? [],
    changes.collectionVariables ?? {},
    new Set(changes.collectionSetKeys ?? []),
    new Set(changes.collectionUnsetKeys ?? []),
  )
  if (next) store.getState().patchState((current) => ({ ...current, collectionVariables: next }))
}

/** One toast per outage, not one per request: a failing history endpoint would otherwise shout every send. */
let historyFailureNotified = false

/**
 * Name fragments that mark a header, query parameter or form field as carrying a credential.
 *
 * A fixed list only catches the spellings the author thought of: `X-Token`, `x-access-token`,
 * `x-session-id` or `x-amz-security-token` carry secrets just as much as `Authorization` does. The
 * boundaries keep ordinary names such as `monkey` or `design` out of the match.
 */
const SENSITIVE_NAME_PATTERN = /(^|[-_])(auth|authorization|token|secret|password|passwd|pwd|session|signature|sig|credential|key|apikey|api[-_]key|cookie)([-_]|$)/i

/** What a redacted query value is replaced with; the key stays so a restored request says what to fill in. */
const REDACTED_VALUE = '••••'

/** Names that match the pattern but describe a credential's shape rather than its value. */
const NON_SECRET_NAMES = new Set(['token_type'])

function isSensitiveName(name: string): boolean {
  const normalized = name.trim().toLowerCase()
  return !NON_SECRET_NAMES.has(normalized) && SENSITIVE_NAME_PATTERN.test(normalized)
}

/** Blanks credential-looking values in an `a=1&b=2` list without touching the pairs around them. */
function redactPairs(query: string): { value: string; changed: boolean } {
  let changed = false
  const parts = query.split('&').map((part) => {
    const separator = part.indexOf('=')
    if (separator <= 0) return part
    const rawKey = part.slice(0, separator)
    let key = rawKey
    try {
      key = decodeURIComponent(rawKey.replace(/\+/g, ' '))
    } catch {
      // A key that is not valid percent-encoding is compared as written.
    }
    if (!isSensitiveName(key)) return part
    changed = true
    return `${rawKey}=${REDACTED_VALUE}`
  })
  return { value: parts.join('&'), changed }
}

/**
 * Blanks credential-looking query values in a URL while keeping the rest of it byte for byte.
 *
 * Leaving the query to `URLSearchParams` would re-encode the pairs nobody asked to change, so the
 * pairs are walked in place: `?token=abc&page=2` becomes `?token=••••&page=2`, and a fragment that
 * carries its own `k=v` list (implicit-flow tokens land there) is redacted the same way.
 */
export function redactUrl(raw: string): string {
  if (!raw) return raw
  const hashIndex = raw.indexOf('#')
  const beforeHash = hashIndex >= 0 ? raw.slice(0, hashIndex) : raw
  let hash = hashIndex >= 0 ? raw.slice(hashIndex) : ''
  const queryIndex = beforeHash.indexOf('?')
  let base = beforeHash
  if (queryIndex >= 0) {
    const result = redactPairs(beforeHash.slice(queryIndex + 1))
    if (result.changed) base = `${beforeHash.slice(0, queryIndex)}?${result.value}`
  }
  if (hash.length > 1 && hash.includes('=')) {
    const fragment = hash.slice(1)
    const separator = fragment.indexOf('?')
    const prefix = separator >= 0 ? fragment.slice(0, separator + 1) : ''
    const rest = separator >= 0 ? fragment.slice(separator + 1) : fragment
    const result = redactPairs(rest)
    if (result.changed) hash = `#${prefix}${result.value}`
  }
  return `${base}${hash}`
}

/**
 * Strips every credential out of a request before it becomes a history row.
 *
 * History is kept for a hundred sends and has no expiry, and a row is one click away from being
 * restored into a new request — so a token written there is a token stored twice, in a place nobody
 * thinks of as a secret. The shape stays intact so a restored request is still a request; only the
 * values a reader has to type again are gone, and the restore dialog says so.
 */
function redactRequest(request: HttpRequestConfig): HttpRequestConfig {
  const auth = request.auth
  return {
    ...request,
    url: redactUrl(request.url),
    headers: request.headers.map((header) => (
      isSensitiveName(header.key) ? { ...header, value: '' } : { ...header }
    )),
    params: request.params.map((param) => (
      isSensitiveName(param.key) ? { ...param, value: '' } : { ...param }
    )),
    formFields: request.formFields.map((field) => (
      isSensitiveName(field.key) ? { ...field, value: '' } : { ...field }
    )),
    auth: {
      ...auth,
      token: '',
      password: '',
      keyValue: '',
      oauth2: auth.oauth2
        ? { ...auth.oauth2, clientSecret: '', accessToken: '', refreshToken: undefined }
        : undefined,
    },
  }
}

function historyEntry(
  node: { name: string; tags: string[] },
  request: HttpRequestConfig,
  kind: HistoryEntry['kind'],
  result: ResponseResult,
): HistoryEntry {
  return {
    id: newApiTesterId(),
    ts: Date.now(),
    kind,
    method: request.method,
    url: redactUrl(request.url),
    name: node.name,
    status: result.status,
    durationMs: result.durationMs,
    sizeBytes: result.sizeBytes,
    request: redactRequest(request),
    tags: [...node.tags],
  }
}

/** Refreshes an expired OAuth2 access token before the request; failure keeps the old token. */
async function refreshExpiredOAuth(
  store: typeof useApiTesterStore,
  nodeId: string,
  request: HttpRequestConfig,
): Promise<HttpRequestConfig> {
  const oauth = request.auth.type === 'oauth2' ? request.auth.oauth2 : undefined
  if (!oauth?.tokenUrl || !oauth.refreshToken || !oauth.expiresAt || Date.now() < oauth.expiresAt) return request
  try {
    const data = await exchangeOAuthToken({
      tokenUrl: oauth.tokenUrl,
      grantType: 'refresh_token',
      refreshToken: oauth.refreshToken,
      clientId: oauth.clientId,
      clientSecret: oauth.clientSecret,
    })
    if (data.error || !data.accessToken) {
      if (data.error) console.warn('[inkstone] API Tester OAuth refresh refused:', data.error)
      return request
    }
    const oauth2 = {
      ...oauth,
      accessToken: data.accessToken,
      refreshToken: data.refreshToken ?? oauth.refreshToken,
      tokenType: data.tokenType || oauth.tokenType || 'Bearer',
      expiresAt: data.expiresIn ? Date.now() + data.expiresIn * 1_000 : oauth.expiresAt,
    }
    const next = { ...request, auth: { ...request.auth, oauth2 } }
    store.getState().updateNode(nodeId, { request: next })
    return next
  } catch (error) {
    console.warn('[inkstone] API Tester OAuth refresh failed', error)
    useUi.getState().toast({ title: t('development.apitester.oauth_refresh_failed'), tone: 'warning' })
    return request
  }
}

export function cancelActiveRequest(tabId: string): void {
  cancelRequest(tabId)
}

/**
 * One node's whole pipeline: pre-request script, OAuth refresh, the relay call, the cookie jar and the
 * test script.
 *
 * Both the single send and the collection runner go through here. A runner that assembled its own
 * pipeline silently skipped the OAuth refresh, the history entry and `lastStatus`, so a run could fail
 * on an expired token and leave no trace of what it did.
 */
/** Keys a script scope touched during one pipeline, folded so a later write wins over an earlier one. */
export interface ScopeWriteSet {
  values: Record<string, string>
  set: Set<string>
  unset: Set<string>
}

export function emptyScopeWrites(): ScopeWriteSet {
  return { values: {}, set: new Set(), unset: new Set() }
}

export function recordScopeWrites(
  target: ScopeWriteSet,
  snapshot: Record<string, string>,
  setKeys: readonly string[],
  unsetKeys: readonly string[],
): void {
  for (const key of unsetKeys) {
    target.unset.add(key)
    target.set.delete(key)
    delete target.values[key]
  }
  for (const key of setKeys) {
    if (snapshot[key] === undefined) continue
    target.values[key] = snapshot[key]!
    target.unset.delete(key)
    target.set.add(key)
  }
}

export function scopeWriteChanges(writes: ScopeWriteSet): { values: Record<string, string>; setKeys: string[]; unsetKeys: string[] } {
  return { values: { ...writes.values }, setKeys: [...writes.set], unsetKeys: [...writes.unset] }
}

export type NodePipelineOutcome =
  | { kind: 'preScriptError'; error: string; logs: ScriptLog[]; logsTruncated: boolean }
  | {
      kind: 'done'
      request: HttpRequestConfig
      result: ResponseResult
      tests: TestsResult | null
      environment: Record<string, string>
      variables: Variable[]
      /** Environment writes the pipeline made or deferred, depending on `persist`. */
      envWrites: ScopeWriteSet
      globals: Record<string, string>
      /** Global writes the pipeline made or deferred, depending on `persist`. */
      globalWrites: ScopeWriteSet
      collectionVariables: Record<string, string>
      /** Collection-variable writes the pipeline made or deferred, depending on `persist`. */
      collectionWrites: ScopeWriteSet
      /** Local (`pm.variables`) writes, which never persist beyond the request/run. */
      variableWrites: ScopeWriteSet
      logs: ScriptLog[]
      logsTruncated: boolean
    }

export async function runNodePipeline(
  store: typeof useApiTesterStore,
  node: CollectionNode,
  input: {
    environment: Record<string, string>
    variables: Variable[]
    /** In-memory workspace globals for batched collection runs; defaults to the store snapshot. */
    globals?: Record<string, string>
    /** In-memory collection variables for batched collection runs; defaults to the store snapshot. */
    collectionVariables?: Record<string, string>
    /** The current data-file row in a collection run, exposed as `pm.iterationData`. */
    iterationData?: Record<string, string>
    /** Zero-based run iteration exposed as `pm.info.iteration`. */
    iteration?: number
    /** Total run iterations exposed as `pm.info.iterationCount`. */
    iterationCount?: number
    /**
     * When false, script writes to environments and globals are reported on the outcome instead of
     * being stored per request; the collection runner batches them once at the end of a run.
     */
    persist?: boolean
    signal: AbortSignal
    settings: ToolsSettings
    /** Receives partial results while an event-stream response is arriving. */
    onStream?: (result: ResponseResult) => void
  },
): Promise<NodePipelineOutcome> {
  const persist = input.persist !== false
  let environment = input.environment
  let variables = input.variables
  let globals = input.globals ?? globalRecord(store)
  let collectionVariables = input.collectionVariables ?? collectionRecord(store)
  const envWrites = emptyScopeWrites()
  const globalWrites = emptyScopeWrites()
  const collectionWrites = emptyScopeWrites()
  const variableWrites = emptyScopeWrites()
  const nodes = store.getState().state.nodes
  const scripts = effectiveScripts(nodes, node)
  let request = { ...node.request!, auth: effectiveAuth(nodes, node) }
  let logs: ScriptLog[] = []
  let logsTruncated = false

  if (scripts.preScript.trim()) {
    // The params table is only a view of the URL's query, so the script starts from what the URL
    // actually carries. A script that edits the table rewrites the query; one that leaves it alone
    // must not normalise a URL it never touched.
    const initialParams = paramsFromUrl(request.url, request.params)
    const pre = await runPreScript(scripts.preScript, contextFor(environment, {
      method: request.method,
      url: request.url,
      headers: request.headers,
      params: initialParams,
      body: request.body,
    }, undefined, {
      variables: variableRecord(variables),
      iterationData: input.iterationData,
      globals,
      collectionVariables,
      info: { eventName: 'prerequest', iteration: input.iteration ?? 0, iterationCount: input.iterationCount ?? 1, requestName: node.name, requestId: node.id },
    }))
    if (pre.error) return { kind: 'preScriptError', error: pre.error, logs: pre.logs, logsTruncated: pre.logsTruncated }
    logs = pre.logs
    logsTruncated = pre.logsTruncated
    const paramsEdited = pre.params !== undefined && !sameParams(initialParams, pre.params)
    request = {
      ...request,
      headers: pre.headers ?? request.headers,
      ...(paramsEdited ? { params: pre.params!, url: urlFromParams(request.url, pre.params!) } : {}),
      ...(pre.body !== undefined && pre.body !== (request.body ?? '') ? { body: pre.body } : {}),
    }
    if (persist) {
      applyEnvironmentChanges(store, pre)
      applyGlobalChanges(store, pre)
      applyCollectionChanges(store, pre)
    }
    recordScopeWrites(envWrites, pre.env, pre.envSetKeys, pre.envUnsetKeys)
    recordScopeWrites(globalWrites, pre.globals ?? {}, pre.globalSetKeys, pre.globalUnsetKeys)
    recordScopeWrites(collectionWrites, pre.collectionVariables ?? {}, pre.collectionSetKeys, pre.collectionUnsetKeys)
    recordScopeWrites(variableWrites, pre.variables, pre.variableSetKeys, pre.variableUnsetKeys)
    globals = pre.globals ?? globals
    collectionVariables = pre.collectionVariables ?? collectionVariables
    variables = [
      ...variables.filter((variable) => !(variable.key in pre.variables) && !(variable.key in pre.env) && !(variable.key in (pre.collectionVariables ?? {})) && !(variable.key in (pre.globals ?? {}))),
      ...Object.entries(pre.variables).map(([key, value]) => ({ key, value, enabled: true })),
      ...Object.entries(pre.env).map(([key, value]) => ({ key, value, enabled: true })),
      ...Object.entries(pre.collectionVariables ?? {}).map(([key, value]) => ({ key, value, enabled: true })),
      ...Object.entries(pre.globals ?? {}).map(([key, value]) => ({ key, value, enabled: true })),
    ]
    environment = pre.env
  }

  request = await refreshExpiredOAuth(store, node.id, request)

  // A per-request timeout overrides the workspace setting; the message below names whichever applied.
  const timeoutMs = request.timeoutMs ?? input.settings.timeoutMs
  let result = await executeRequest(request, {
    variables,
    followRedirects: input.settings.followRedirects,
    timeoutMs,
    kind: (node.kind ?? 'rest') as RequestKind,
    cookies: store.getState().state.cookies ?? [],
    signal: input.signal,
    onStream: input.onStream,
  })
  if (result.error === 'request_timeout') result = { ...result, error: t('development.apitester.request_timeout', { ms: timeoutMs }) }
  else if (result.error) {
    const key = TRANSPORT_ERROR_KEYS[result.error]
    if (key) result = { ...result, error: t(key) }
  }
  if (result.cookies && result.cookies.length > 0) {
    store.getState().patchState((state) => ({
      ...state,
      cookies: mergeResponseCookies(state.cookies ?? [], result),
    }))
  }

  let tests: TestsResult | null = null
  if (scripts.tests.trim()) {
    const headers: Record<string, string> = {}
    for (const header of result.headers) headers[header.key] = header.value
    tests = await runTests(
      scripts.tests,
      contextFor(
        environment,
        { method: request.method, url: request.url, headers: request.headers, params: paramsFromUrl(request.url, request.params), body: request.body },
        {
          status: result.status,
          statusText: result.statusText,
          headers,
          body: result.body,
          durationMs: result.durationMs,
          sizeBytes: result.sizeBytes,
        },
        { variables: variableRecord(variables), iterationData: input.iterationData, globals, collectionVariables, info: { eventName: 'test', iteration: input.iteration ?? 0, iterationCount: input.iterationCount ?? 1, requestName: node.name, requestId: node.id } },
      ),
    )
    if (persist) {
      applyEnvironmentChanges(store, tests)
      applyGlobalChanges(store, tests)
      applyCollectionChanges(store, tests)
    }
    recordScopeWrites(envWrites, tests.env, tests.envSetKeys, tests.envUnsetKeys)
    recordScopeWrites(globalWrites, tests.globals ?? globals, tests.globalSetKeys, tests.globalUnsetKeys)
    recordScopeWrites(collectionWrites, tests.collectionVariables ?? collectionVariables, tests.collectionSetKeys, tests.collectionUnsetKeys)
    recordScopeWrites(variableWrites, tests.variables ?? variables, tests.variableSetKeys, tests.variableUnsetKeys)
    globals = tests.globals ?? globals
    collectionVariables = tests.collectionVariables ?? collectionVariables
    environment = tests.env
  }

  return {
    kind: 'done',
    request,
    result,
    tests,
    environment,
    variables,
    envWrites,
    globals,
    globalWrites,
    collectionVariables,
    collectionWrites,
    variableWrites,
    logs,
    logsTruncated,
  }
}

/** Appends the history entry the send produced, locally first and then on the server. */
export function recordHistory(node: CollectionNode, request: HttpRequestConfig, result: ResponseResult): void {
  const store = useApiTesterStore
  const entry = historyEntry(node, request, (node.kind ?? 'rest') as HistoryEntry['kind'], result)
  store.getState().appendHistoryLocal(entry)
  void appendHistory(store.getState().activeWorkspaceId, entry)
    .then(() => {
      historyFailureNotified = false
    })
    .catch((error) => {
      console.warn('[inkstone] API Tester history could not be saved', error)
      if (historyFailureNotified) return
      historyFailureNotified = true
      useUi.getState().toast({ title: t('development.apitester.history_save_failed'), tone: 'danger' })
    })
}

export async function sendActiveRequest(): Promise<void> {
  const store = useApiTesterStore
  const snapshot = store.getState()
  const node = snapshot.state.nodes.find((entry) => entry.id === snapshot.activeId)
  if (!node || !node.request || node.kind === 'websocket') return
  const tabId = node.id
  const baseVariables = variablesForNode(snapshot.state, node)

  // A send replaces whatever that tab was doing, including a request still in its pre-script phase.
  discardRequest(tabId)
  const controller = beginRequest(tabId)
  store.getState().setTabLoading(tabId, true)
  store.getState().setResult(tabId, null)
  store.getState().setTestResults(tabId, null)

  try {
    const outcome = await runNodePipeline(store, node, {
      environment: variableRecord(baseVariables),
      variables: baseVariables,
      signal: controller.signal,
      settings: snapshot.state.settings,
      onStream: (partial) => {
        if (!isCurrentRequest(tabId, controller) || controller.signal.aborted) return
        store.getState().setResult(tabId, partial)
      },
    })
    if (!isCurrentRequest(tabId, controller)) return
    if (controller.signal.aborted) return

    if (outcome.kind === 'preScriptError') {
      store.getState().setResult(tabId, {
        status: 0,
        statusText: 'Pre-script Error',
        headers: [],
        contentType: '',
        sizeBytes: 0,
        durationMs: 0,
        body: '',
        redirected: false,
        url: node.request.url,
        error: t('development.apitester.pre_script_error', { msg: outcome.error }),
      })
      // The pre-script never reached the request, but whatever it logged is still the only clue about
      // why, so it belongs in the response panel rather than being dropped with the early return.
      store.getState().setTestResults(tabId, {
        results: [],
        error: outcome.error,
        logs: outcome.logs,
        logsTruncated: outcome.logsTruncated,
      })
      return
    }

    store.getState().setResult(tabId, outcome.result)
    store.getState().updateNode(tabId, { lastStatus: outcome.result.status })
    if (outcome.tests) {
      store.getState().setTestResults(tabId, {
        results: outcome.tests.results,
        error: outcome.tests.error,
        logs: [...outcome.logs, ...outcome.tests.logs],
        logsTruncated: outcome.logsTruncated || outcome.tests.logsTruncated,
      })
    } else if (outcome.logs.length > 0) {
      store.getState().setTestResults(tabId, { results: [], logs: outcome.logs, logsTruncated: outcome.logsTruncated })
    }
    recordHistory(node, outcome.request, outcome.result)
  } catch (error) {
    if (!isCurrentRequest(tabId, controller)) return
    // A cancel is the reader's own decision, not a failure: the tab already cleared its result when
    // the send began, so leaving it empty is the honest outcome instead of painting a red error.
    if (controller.signal.aborted || (error instanceof RelayClientError && error.code === 'cancelled')) {
      store.getState().setResult(tabId, null)
      return
    }
    const message = error instanceof RelayClientError
      ? (() => {
          const key = RELAY_ERROR_KEYS[error.code]
          return key ? t(key) : error.message
        })()
      : error instanceof Error ? error.message : String(error)
    store.getState().setResult(tabId, {
      status: 0,
      statusText: 'Error',
      headers: [],
      contentType: '',
      sizeBytes: 0,
      durationMs: 0,
      body: '',
      redirected: false,
      url: node.request.url,
      error: message,
    })
  } finally {
    if (endRequest(tabId, controller)) store.getState().setTabLoading(tabId, false)
  }
}
