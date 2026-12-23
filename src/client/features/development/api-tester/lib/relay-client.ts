import type {
  AuthConfig,
  CookieRecord,
  HttpRequestConfig,
  MultipartField,
  ProxyResponse,
  RequestKind,
  ResponseResult,
} from '@shared/development/api-tester/types'
import { sendProxy, sendProxyStream } from '../api'
import { cookieHeaderFor } from './cookies'
import { appendQueryPair, encodeResolvedQuery } from './url-params'
import { resolveVariable, type Variable } from './variables'
import {
  buildDigestAuthorization,
  defaultAwsSigV4Config,
  defaultDigestConfig,
  defaultJwtConfig,
  parseDigestChallenge,
  signAwsV4,
  signJwt,
} from './auth-signing'

export interface ExecuteOptions {
  variables: Variable[]
  followRedirects: boolean
  timeoutMs: number
  kind: RequestKind
  cookies?: CookieRecord[]
  signal?: AbortSignal
  /** Receives snapshots while an event-stream response is still growing. */
  onStream?: (partial: ResponseResult) => void
}

export interface ResolvedRequest {
  method: string
  url: string
  headers: Array<{ key: string; value: string }>
  body: string | null
  bodyFileId?: string
  multipart?: MultipartField[]
}

export class RelayClientError extends Error {
  constructor(
    readonly code: 'url_required' | 'url_protocol' | 'cancelled' | 'graphql_variables' | 'auth_config',
    message: string,
  ) {
    super(message)
    this.name = 'RelayClientError'
  }
}

function utf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

export function resolveAuth(auth: AuthConfig, variables: readonly Variable[]): AuthConfig {
  return {
    ...auth,
    token: resolveVariable(auth.token, variables),
    username: resolveVariable(auth.username, variables),
    password: resolveVariable(auth.password, variables),
    keyName: resolveVariable(auth.keyName, variables),
    keyValue: resolveVariable(auth.keyValue, variables),
    oauth2: auth.oauth2
      ? { ...auth.oauth2, accessToken: resolveVariable(auth.oauth2.accessToken, variables) }
      : undefined,
    jwt: auth.jwt
      ? {
          ...auth.jwt,
          secret: resolveVariable(auth.jwt.secret, variables),
          issuer: resolveVariable(auth.jwt.issuer, variables),
          audience: resolveVariable(auth.jwt.audience, variables),
          subject: resolveVariable(auth.jwt.subject, variables),
        }
      : undefined,
    awsSigV4: auth.awsSigV4
      ? {
          ...auth.awsSigV4,
          accessKeyId: resolveVariable(auth.awsSigV4.accessKeyId, variables),
          secretAccessKey: resolveVariable(auth.awsSigV4.secretAccessKey, variables),
          region: resolveVariable(auth.awsSigV4.region, variables),
          service: resolveVariable(auth.awsSigV4.service, variables),
          sessionToken: resolveVariable(auth.awsSigV4.sessionToken, variables),
        }
      : undefined,
    digest: auth.digest
      ? {
          ...auth.digest,
          username: resolveVariable(auth.digest.username, variables),
          password: resolveVariable(auth.digest.password, variables),
        }
      : undefined,
  }
}

export function buildResolvedRequest(
  config: HttpRequestConfig,
  variables: readonly Variable[],
  kind: RequestKind,
  cookies: readonly CookieRecord[] = [],
): ResolvedRequest {
  const headers: Array<{ key: string; value: string }> = []
  const seen = new Set<string>()
  const pushHeader = (key: string, value: string) => {
    const lower = key.toLowerCase()
    const index = headers.findIndex((header) => header.key.toLowerCase() === lower)
    if (index >= 0) {
      headers[index] = { key, value }
      return
    }
    seen.add(lower)
    headers.push({ key, value })
  }
  for (const header of config.headers) {
    if (header.enabled && header.key.trim()) {
      pushHeader(resolveVariable(header.key, variables), resolveVariable(header.value, variables))
    }
  }

  // Auth headers take precedence over a manually written header of the same name (the Auth editor
  // warns about that); a manual Cookie header suppresses cookies injected from the jar.
  const auth = resolveAuth(config.auth, variables)
  if (auth.type === 'bearer' && auth.token) {
    pushHeader('Authorization', `Bearer ${auth.token}`)
  } else if (auth.type === 'basic') {
    const raw = `${auth.username}:${auth.password}`
    pushHeader('Authorization', `Basic ${utf8Base64(raw)}`)
  } else if (auth.type === 'apikey-header' && auth.keyName) {
    pushHeader(auth.keyName, auth.keyValue)
  } else if (auth.type === 'oauth2' && auth.oauth2?.accessToken) {
    pushHeader('Authorization', `${auth.oauth2.tokenType || 'Bearer'} ${auth.oauth2.accessToken}`)
  }

  let body: string | null = null
  let bodyFileId: string | undefined
  let multipart: MultipartField[] | undefined
  let method = config.method

  if (kind === 'graphql') {
    let graphqlVariables: unknown = null
    const rawVariables = resolveVariable(config.graphqlVariables, variables)
    if (rawVariables.trim()) {
      try {
        graphqlVariables = JSON.parse(rawVariables)
      } catch {
        // Sending `null` where the user wrote variables would look like a successful query against a
        // different document; refusing is the only answer that tells them the truth.
        throw new RelayClientError('graphql_variables', 'GraphQL variables are not valid JSON')
      }
    }
    body = JSON.stringify({
      query: resolveVariable(config.graphqlQuery, variables),
      variables: graphqlVariables,
      ...(config.graphqlOperationName?.trim()
        ? { operationName: resolveVariable(config.graphqlOperationName, variables).trim() }
        : {}),
    }, null, 2)
    method = 'POST'
    pushHeader('Content-Type', 'application/json')
  } else {
    switch (config.bodyType) {
      case 'json':
        body = resolveVariable(config.body, variables)
        if (body && !seen.has('content-type')) pushHeader('Content-Type', 'application/json')
        break
      case 'raw':
        body = resolveVariable(config.body, variables)
        break
      case 'form-urlencoded': {
        const parts: string[] = []
        for (const field of config.formFields) {
          if (field.enabled && field.key) {
            parts.push(`${encodeURIComponent(resolveVariable(field.key, variables))}=${encodeURIComponent(resolveVariable(field.value, variables))}`)
          }
        }
        body = parts.join('&')
        if (!seen.has('content-type')) pushHeader('Content-Type', 'application/x-www-form-urlencoded')
        break
      }
      case 'form-data': {
        multipart = []
        for (const field of config.formFields) {
          if (!field.enabled || !field.key) continue
          const key = resolveVariable(field.key, variables)
          if (field.isFile && field.fileId) {
            multipart.push({
              key,
              value: '',
              isFile: true,
              fileId: field.fileId,
              fileName: field.fileName ?? 'file',
              contentType: field.fileType || 'application/octet-stream',
            })
          } else {
            multipart.push({ key, value: resolveVariable(field.value, variables) })
          }
        }
        // fetch writes the multipart boundary; forwarding a user Content-Type would break it.
        headers.splice(0, headers.length, ...headers.filter((header) => header.key.toLowerCase() !== 'content-type'))
        break
      }
      case 'binary':
        bodyFileId = config.bodyFileId
        if (!bodyFileId) body = resolveVariable(config.body, variables) || null
        break
      case 'none':
      default:
        body = null
    }
  }

  let url = encodeResolvedQuery(resolveVariable(config.url, variables))
  if (auth.type === 'apikey-query' && auth.keyName) {
    // Only an absolute URL is a relay target. A relative path must not silently become a call to
    // the Inkstone origin the user is reading this module on.
    try {
      new URL(url)
      url = appendQueryPair(url, auth.keyName, auth.keyValue)
    } catch {
      // Leave the text untouched; executeRequest turns a non-http(s) value into a visible error.
    }
  }

  if (!seen.has('cookie') && cookies.length > 0) {
    try {
      const parsed = new URL(url)
      const header = cookieHeaderFor(parsed, cookies)
      if (header) pushHeader('Cookie', header)
    } catch {
      // The URL check in executeRequest reports the malformed target.
    }
  }

  // The stream toggle promises an event-stream response even when the caller did not type the
  // header by hand. It must land before JWT/SigV4 signing so the signature covers the real headers.
  if (
    config.stream === true &&
    !headers.some((header) => header.key.toLowerCase() === 'accept' && header.value.toLowerCase().includes('text/event-stream'))
  ) {
    pushHeader('Accept', 'text/event-stream')
  }

  // The relay refuses a body on GET or HEAD, and the request builder already says the body will not
  // be sent. Dropping it here keeps a configured-but-unused body from failing the whole request.
  if (method === 'GET' || method === 'HEAD') {
    body = null
    bodyFileId = undefined
    multipart = undefined
  }

  return { method: method.toUpperCase(), url, headers, body, bodyFileId, multipart }
}

function toResponse(data: ProxyResponse): ResponseResult {
  return {
    status: data.status,
    statusText: data.statusText,
    headers: data.headers,
    contentType: data.contentType,
    sizeBytes: data.sizeBytes,
    durationMs: data.durationMs,
    body: data.body ?? '',
    bodyB64: data.bodyB64,
    redirected: data.redirected,
    url: data.url,
    redirects: data.redirects,
    error: data.error,
    cookies: data.cookies,
    timing: data.timing,
  }
}

function withHeader(
  headers: Array<{ key: string; value: string }>,
  key: string,
  value: string,
): Array<{ key: string; value: string }> {
  const lower = key.toLowerCase()
  const next = headers.filter((header) => header.key.toLowerCase() !== lower)
  next.push({ key, value })
  return next
}

export async function executeRequest(config: HttpRequestConfig, options: ExecuteOptions): Promise<ResponseResult> {
  const resolved = buildResolvedRequest(config, options.variables, options.kind, options.cookies)
  if (!resolved.url) throw new RelayClientError('url_required', 'The request URL is empty')
  if (!/^https?:\/\//i.test(resolved.url)) throw new RelayClientError('url_protocol', 'The request URL must start with http:// or https://')
  const auth = resolveAuth(config.auth, options.variables)
  let headers = resolved.headers
  if (auth.type === 'jwt') {
    const jwt = { ...defaultJwtConfig(), ...auth.jwt }
    if (!jwt.secret) throw new RelayClientError('auth_config', 'JWT signing needs a secret')
    headers = withHeader(headers, 'Authorization', `Bearer ${await signJwt(jwt)}`)
  } else if (auth.type === 'aws-sigv4') {
    const aws = { ...defaultAwsSigV4Config(), ...auth.awsSigV4 }
    if (!aws.accessKeyId || !aws.secretAccessKey) {
      throw new RelayClientError('auth_config', 'AWS Signature v4 needs an access key id and secret access key')
    }
    headers = await signAwsV4(
      {
        method: resolved.method,
        url: resolved.url,
        headers,
        body: resolved.body,
        unsignedPayload: Boolean(resolved.bodyFileId || resolved.multipart),
      },
      aws,
    )
  }
  const wantsStream = resolved.headers.some((header) =>
    header.key.toLowerCase() === 'accept' && header.value.toLowerCase().includes('text/event-stream'))
  const send = (requestHeaders: Array<{ key: string; value: string }>, allowStream: boolean) => {
    const payload = {
      method: resolved.method as HttpRequestConfig['method'],
      url: resolved.url,
      headers: requestHeaders,
      body: resolved.body ?? undefined,
      bodyFileId: resolved.bodyFileId,
      multipart: resolved.multipart,
      redirect: options.followRedirects ? 'follow' as const : 'manual' as const,
      timeoutMs: options.timeoutMs,
    }
    if (wantsStream && allowStream && options.onStream) {
      return sendProxyStream(payload, (partial) => {
        options.onStream?.({ ...toResponse(partial), streaming: true })
      }, options.signal)
    }
    return sendProxy(payload, options.signal)
  }
  try {
    if (auth.type === 'digest') {
      const digest = { ...defaultDigestConfig(), ...auth.digest }
      if (!digest.username) throw new RelayClientError('auth_config', 'Digest authentication needs a username')
      // The unauthenticated probe is a plain request; only the signed retry may open a stream.
      const first = await send(headers, false)
      const challengeHeader = first.headers.find((header) => header.key.toLowerCase() === 'www-authenticate')?.value
      const challenge = challengeHeader ? parseDigestChallenge(challengeHeader) : null
      if (first.status === 401 && challenge) {
        const parsed = new URL(resolved.url)
        const uri = `${parsed.pathname}${parsed.search}`
        const authorization = await buildDigestAuthorization({
          challenge,
          username: digest.username,
          password: digest.password,
          method: resolved.method,
          uri,
        })
        const second = await send(withHeader(headers, 'Authorization', authorization), true)
        return toResponse(second)
      }
      return toResponse(first)
    }
    return toResponse(await send(headers, true))
  } catch (error) {
    if (options.signal?.aborted) throw new RelayClientError('cancelled', 'The request was cancelled')
    throw error
  }
}

export function tryParseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

export function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64.replace(/\s+/g, ''))
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return bytes
}
