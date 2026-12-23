import type { FileKind } from './limits'

export type { FileKind } from './limits'

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH' | 'HEAD' | 'OPTIONS'

export const HTTP_METHODS: readonly HttpMethod[] = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS']

export type BodyType = 'none' | 'json' | 'form-urlencoded' | 'form-data' | 'raw' | 'binary'

/** `inherit` follows the parent folder; `none` is an explicit "send no auth" override. */
export type AuthType = 'inherit' | 'none' | 'bearer' | 'basic' | 'apikey-header' | 'apikey-query' | 'oauth2' | 'jwt' | 'aws-sigv4' | 'digest'

export type JwtAlgorithm = 'HS256' | 'HS384' | 'HS512'

export interface JwtConfig {
  algorithm: JwtAlgorithm
  secret: string
  issuer: string
  audience: string
  subject: string
  /** Lifetime in seconds; `0` omits the `exp` claim. */
  expiresInSec: number
}

export interface AwsSigV4Config {
  accessKeyId: string
  secretAccessKey: string
  region: string
  service: string
  /** Optional STS session token, sent as `x-amz-security-token`. */
  sessionToken: string
}

export interface DigestAuthConfig {
  username: string
  password: string
  /** Challenge algorithm family; the server's `WWW-Authenticate` wins when it names one. */
  algorithm: 'MD5' | 'SHA-256'
}

export type RequestKind = 'rest' | 'graphql' | 'websocket'

export interface KeyValue {
  id: string
  key: string
  value: string
  enabled: boolean
  isFile?: boolean
  fileId?: string
  fileName?: string
  fileSize?: number
  fileType?: string
}

/** One multipart/form-data field after variable resolution. File fields carry an owned file id. */
export interface MultipartField {
  key: string
  value: string
  isFile?: boolean
  fileId?: string
  fileName?: string
  contentType?: string
}

export interface OAuth2Config {
  authUrl: string
  tokenUrl: string
  clientId: string
  clientSecret: string
  scope: string
  accessToken: string
  refreshToken?: string
  tokenType?: string
  expiresAt?: number
}

export interface AuthConfig {
  type: AuthType
  token: string
  username: string
  password: string
  keyName: string
  keyValue: string
  oauth2?: OAuth2Config
  jwt?: JwtConfig
  awsSigV4?: AwsSigV4Config
  digest?: DigestAuthConfig
}

export interface HttpRequestConfig {
  method: HttpMethod
  url: string
  params: KeyValue[]
  headers: KeyValue[]
  bodyType: BodyType
  body: string
  bodyFileId?: string
  bodyFileName?: string
  bodyFileSize?: number
  formFields: KeyValue[]
  auth: AuthConfig
  graphqlQuery: string
  graphqlVariables: string
  /** Which operation to run when the document holds more than one. */
  graphqlOperationName?: string
  /** A per-request timeout; absent means the workspace-wide setting applies. */
  timeoutMs?: number
  /** Use the streaming relay and auto-add Accept: text/event-stream when no SSE Accept is set. */
  stream?: boolean
}

export interface WebSocketConfig {
  url: string
  headers: KeyValue[]
  /** Comma-separated WebSocket subprotocols offered during the handshake. */
  protocols?: string
  /** Re-open an unexpected close, with backoff, instead of leaving the reader to press Connect. */
  autoReconnect?: boolean
}

export interface CollectionNode {
  id: string
  type: 'folder' | 'request'
  name: string
  parentId: string | null
  order: number
  collapsed?: boolean
  /** Pinned by the reader; the sidebar can filter down to these. */
  favorite?: boolean
  kind?: RequestKind
  request?: HttpRequestConfig
  ws?: WebSocketConfig
  tags: string[]
  description?: string
  preScript?: string
  tests?: string
  /** Folder-level settings: a request inside inherits these unless it sets its own. */
  auth?: AuthConfig
  variables?: KeyValue[]
  lastStatus?: number
  updatedAt: number
}

export interface TestResult {
  name: string
  passed: boolean
  /** A test the script skipped with `pm.test.skip`; it counts as neither passed nor failed. */
  skipped?: boolean
  error?: string
}

export interface ScriptContext {
  environment: Record<string, string>
  variables: Record<string, string>
  /** Workspace-wide globals, readable and writable through `pm.globals`. */
  globals?: Record<string, string>
  /** Workspace collection variables, readable and writable through `pm.collectionVariables`. */
  collectionVariables?: Record<string, string>
  /** One row of a collection run's data file; empty outside a data-driven run. */
  iterationData?: Record<string, string>
  /** Run metadata exposed as `pm.info`. */
  info?: {
    eventName: 'prerequest' | 'test'
    iteration?: number
    iterationCount?: number
    requestName?: string
    requestId?: string
  }
  request: {
    method: string
    url: string
    headers: KeyValue[]
    params: KeyValue[]
    body?: string
  }
  response?: {
    status: number
    statusText: string
    headers: Record<string, string>
    body: string
    durationMs: number
    sizeBytes: number
    json?: unknown
  }
  dynamic: {
    timestamp: number
    uuid: string
    iso: string
  }
}

export interface EnvVariable {
  id: string
  key: string
  /** The value a run uses right now; an empty one falls back to `initialValue`. */
  value: string
  /** The stored value a reader shares, while `value` stays the local working copy. */
  initialValue?: string
  enabled: boolean
  secret?: boolean
}

export interface Environment {
  id: string
  name: string
  variables: EnvVariable[]
  color?: string
}

/** `SameSite` as a browser would read it; absent means the modern default, `Lax`. */
export type CookieSameSite = 'Strict' | 'Lax' | 'None'

/** A cookie the relay learned from a response and may send to the same domain/path later. */
export interface CookieRecord {
  id: string
  name: string
  value: string
  domain: string
  path: string
  expiresAt?: number
  secure?: boolean
  httpOnly?: boolean
  sameSite?: CookieSameSite
  /** When this row was last set or refreshed by a response; the jar evicts the oldest first. */
  updatedAt?: number
}

export interface TagNode {
  id: string
  name: string
  parentId: string | null
  color: string
  sortOrder: number
  createdAt: number
}

export interface HistoryEntry {
  id: string
  ts: number
  kind: RequestKind
  method: HttpMethod
  url: string
  name: string
  status: number
  durationMs: number
  sizeBytes: number
  request: HttpRequestConfig
  tags: string[]
  /** Pinned entries sort first and survive the rolling history limit. */
  pinned?: boolean
}

export interface ToolsSettings {
  followRedirects: boolean
  autoPrettify: boolean
  timeoutMs: number
  splitDirection: 'vertical' | 'horizontal'
  sidebarCollapsed: boolean
}

export interface Workspace {
  id: string
  name: string
  color: string
  sortOrder: number
  createdAt: number
}

export interface ApiTesterStateData {
  version: number
  nodes: CollectionNode[]
  environments: Environment[]
  globalVariables: EnvVariable[]
  collectionVariables: EnvVariable[]
  tags: TagNode[]
  cookies: CookieRecord[]
  settings: ToolsSettings
  activeEnvId: string | null
}

export interface ApiTesterState extends ApiTesterStateData {
  workspaceId: string
  history: HistoryEntry[]
}

export interface ResponseTiming {
  ttfbMs?: number
  downloadMs?: number
  totalMs: number
}

/** One redirect the relay saw: what it answered, where it pointed. */
export interface RedirectHop {
  status: number
  url: string
  location: string
}

export interface ResponseResult {
  status: number
  statusText: string
  headers: Array<{ key: string; value: string }>
  contentType: string
  sizeBytes: number
  durationMs: number
  body: string
  bodyB64?: string | null
  redirected: boolean
  url: string
  error?: string
  /** Each 30x the relay followed or stopped at, in order; absent when there was none. */
  redirects?: RedirectHop[]
  cookies?: Array<{
    name: string
    value: string
    domain?: string
    path?: string
    expiresAt?: number
    secure?: boolean
    httpOnly?: boolean
    sameSite?: CookieSameSite
  }>
  timing?: ResponseTiming
  /** True while event-stream chunks are still arriving; the panel keeps its tab instead of resetting. */
  streaming?: boolean
}

export interface ApiTesterFile {
  id: string
  kind: FileKind
  name: string
  contentType: string
  size: number
  createdAt: number
  expiresAt: number
  url: string
}

export interface ProxyRequest {
  method: HttpMethod
  url: string
  headers: Array<{ key: string; value: string }>
  body?: string
  bodyFileId?: string
  multipart?: MultipartField[]
  redirect: 'follow' | 'manual'
  timeoutMs: number
}

export interface ProxyResponse {
  status: number
  statusText: string
  headers: Array<{ key: string; value: string }>
  contentType: string
  sizeBytes: number
  durationMs: number
  body: string | null
  bodyB64: string | null
  redirected: boolean
  url: string
  /** Each 30x the relay followed or stopped at, in order; absent when there was none. */
  redirects?: RedirectHop[]
  cookies: Array<{
    name: string
    value: string
    domain?: string
    path?: string
    expiresAt?: number
    secure?: boolean
    httpOnly?: boolean
    sameSite?: CookieSameSite
  }>
  timing: ResponseTiming
  error?: string
}

export interface OAuthTokenRequest {
  tokenUrl: string
  grantType?: 'authorization_code' | 'refresh_token' | 'client_credentials'
  code?: string
  redirectUri?: string
  clientId?: string
  clientSecret?: string
  refreshToken?: string
  codeVerifier?: string
}

export interface OAuthTokenResponse {
  accessToken?: string
  refreshToken?: string
  tokenType?: string
  expiresIn?: number
  scope?: string
  error?: string
  errorDescription?: string
}

export interface WsTicketResponse {
  ticket: string
  url: string
}

export interface ApiTesterStateResponse {
  data: ApiTesterStateData
  rev: number
  updatedAt: number
}

export interface ApiTesterSaveResponse {
  rev: number
}

export type MockMethod = HttpMethod | 'ANY'

export interface MockHeader {
  key: string
  value: string
}

export interface MockRoute {
  id: string
  name: string
  method: MockMethod
  /** Path pattern starting with `/`; `:param` segments and a trailing `*` are supported. */
  path: string
  status: number
  delayMs: number
  headers: MockHeader[]
  body: string
  enabled: boolean
  createdAt: number
  updatedAt: number
}

export interface MockWorkspace {
  /** Unguessable workspace token used by the public mock URL. */
  token: string
  routes: MockRoute[]
}

export interface MockRouteInput {
  workspaceId: string
  name: string
  method: MockMethod
  path: string
  status: number
  delayMs: number
  headers: MockHeader[]
  body: string
  enabled: boolean
}
