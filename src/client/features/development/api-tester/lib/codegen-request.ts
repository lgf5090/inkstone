import type { HttpRequestConfig, RequestKind } from '@shared/development/api-tester/types'
import type { CodegenRequest } from './codegen'
import { buildUrl } from './codegen-helpers'
import {
  defaultAwsSigV4Config,
  defaultDigestConfig,
  defaultJwtConfig,
  signAwsV4,
  signJwt,
} from './auth-signing'
import { resolveAuth } from './relay-client'
import { paramsFromUrl, urlWithoutQuery } from './url-params'
import { resolveVariable, type Variable } from './variables'

/** A fixed boundary so the generated code is stable across renders and can be pasted verbatim. */
export const MULTIPART_BOUNDARY = '----InkstoneFormBoundaryV7A4YWx'

function multipartBody(fields: Array<{ key: string; value: string; isFile?: boolean; fileName?: string; fileId?: string }>): string {
  const quote = (value: string) => value.replace(/"/g, '\\"')
  const parts = fields.map((field) => {
    const filename = field.isFile ? `; filename="${quote(field.fileName ?? field.fileId ?? 'file')}"` : ''
    const value = field.isFile
      ? `[binary file contents: ${field.fileName ?? field.fileId ?? 'file'}]`
      : field.value
    return `--${MULTIPART_BOUNDARY}\r\nContent-Disposition: form-data; name="${quote(field.key)}"${filename}\r\n\r\n${value}`
  })
  return `${parts.join('\r\n')}\r\n--${MULTIPART_BOUNDARY}--\r\n`
}

/**
 * Request configuration → the generator's flat input shape.
 *
 * `{{variables}}` are resolved here rather than inside each of the twenty generators: a generated
 * snippet that still says `{{token}}` is a snippet that leaks the placeholder and works for nobody.
 */
export function toCodegenRequest(
  request: HttpRequestConfig,
  kind: RequestKind,
  variables: readonly Variable[] = [],
): CodegenRequest {
  const resolve = (text: string) => resolveVariable(text, variables)
  const resolvedUrl = resolve(request.url)
  const headers = request.headers
    .filter((header) => header.enabled && header.key)
    .map((header) => ({ key: resolve(header.key), value: resolve(header.value), enabled: true }))
  if (
    request.stream === true &&
    !headers.some((header) => header.key.toLowerCase() === 'accept' && header.value.toLowerCase().includes('text/event-stream'))
  ) {
    const index = headers.findIndex((header) => header.key.toLowerCase() === 'accept')
    const accept = { key: 'Accept', value: 'text/event-stream', enabled: true }
    if (index >= 0) headers[index] = accept
    else headers.push(accept)
  }
  // The URL owns the query string, exactly like the request pipeline; reading `request.params`
  // directly produced stale or duplicate parameters when the reader edited or pasted a URL.
  const queryParams = paramsFromUrl(resolvedUrl, request.params)
    .filter((param) => param.enabled && param.key)
    .map((param) => ({ key: resolve(param.key), value: resolve(param.value), enabled: true }))

  let body = ''
  let bodyType: CodegenRequest['bodyType'] = 'none'
  let formFields: CodegenRequest['formFields']

  if (kind === 'graphql') {
    let graphqlVariables: unknown = null
    try {
      graphqlVariables = request.graphqlVariables ? JSON.parse(resolve(request.graphqlVariables)) : null
    } catch (error) {
      // Invalid variables are a user mistake, not a generator failure: send the raw text as null.
      console.warn('[inkstone] API Tester GraphQL variables are not valid JSON', error)
      graphqlVariables = null
    }
    body = JSON.stringify({
      query: resolve(request.graphqlQuery),
      variables: graphqlVariables,
      ...(request.graphqlOperationName?.trim()
        ? { operationName: resolve(request.graphqlOperationName).trim() }
        : {}),
    }, null, 2)
    bodyType = 'json'
  } else {
    switch (request.bodyType) {
      case 'json':
        body = resolve(request.body)
        bodyType = 'json'
        break
      case 'raw':
        body = resolve(request.body)
        bodyType = 'raw'
        break
      case 'binary':
        body = request.body
        bodyType = 'binary'
        break
      case 'form-urlencoded':
        body = request.formFields
          .filter((field) => field.enabled && field.key)
          .map((field) => `${encodeURIComponent(resolve(field.key))}=${encodeURIComponent(resolve(field.value))}`)
          .join('&')
        bodyType = 'x-www-form-urlencoded'
        break
      case 'form-data': {
        // A real multipart body: the previous `k=v` text with a `multipart/form-data` header and no
        // boundary was not a multipart request at all, and every server rejected it.
        const fields = request.formFields
          .filter((field) => field.enabled && field.key)
          .map((field) => ({
            key: resolve(field.key),
            value: resolve(field.value),
            ...(field.isFile ? { isFile: true, fileName: resolve(field.fileName ?? field.fileId ?? 'file') } : {}),
          }))
        formFields = fields
        body = multipartBody(fields)
        bodyType = 'raw'
        if (!headers.some((header) => header.key.toLowerCase() === 'content-type')) {
          headers.push({
            key: 'Content-Type',
            value: `multipart/form-data; boundary=${MULTIPART_BOUNDARY}`,
            enabled: true,
          })
        }
        break
      }
      default:
        bodyType = 'none'
    }
  }

  const auth: CodegenRequest['auth'] =
    request.auth.type === 'none' || request.auth.type === 'inherit'
      ? undefined
      : request.auth.type === 'bearer'
        ? { type: 'bearer', token: resolve(request.auth.token) }
        : request.auth.type === 'basic'
          ? { type: 'basic', username: resolve(request.auth.username), password: resolve(request.auth.password) }
          : request.auth.type === 'oauth2'
            ? (() => {
                const token = resolve(request.auth.oauth2?.accessToken ?? '')
                if (!token) return undefined
                return {
                  type: 'bearer' as const,
                  token,
                  tokenType: resolve(request.auth.oauth2?.tokenType || 'Bearer') || 'Bearer',
                }
              })()
            : request.auth.type === 'apikey-header'
              ? { type: 'apikey_header', keyName: resolve(request.auth.keyName), keyValue: resolve(request.auth.keyValue) }
              : request.auth.type === 'apikey-query'
                ? { type: 'apikey_query', keyName: resolve(request.auth.keyName), keyValue: resolve(request.auth.keyValue) }
                : undefined

  return {
    method: kind === 'graphql' ? 'POST' : request.method,
    url: urlWithoutQuery(resolvedUrl),
    headers,
    queryParams,
    body,
    bodyType,
    auth,
    ...(formFields ? { formFields } : {}),
  }
}

export type CodegenAuthNotice = NonNullable<CodegenRequest['authNotice']>

export interface PreparedCodegenRequest {
  request: CodegenRequest
  notice?: CodegenAuthNotice
}

function withGeneratedHeaders(
  request: CodegenRequest,
  generated: Array<{ key: string; value: string }>,
): CodegenRequest {
  const replaced = new Set(generated.map((header) => header.key.toLowerCase()))
  const manual = request.headers.filter((header) => !replaced.has(header.key.toLowerCase()))
  return {
    ...request,
    headers: [
      ...manual,
      ...generated.map((header) => ({ ...header, enabled: true })),
    ],
    auth: undefined,
  }
}

/**
 * Shapes the request and fills in signing headers that can be computed locally.
 *
 * JWT and AWS SigV4 signatures are concrete request headers, so the snippet is immediately usable;
 * Digest needs the server's 401 challenge and stays a runtime notice.
 */
export async function prepareCodegenRequest(
  request: HttpRequestConfig,
  kind: RequestKind,
  variables: readonly Variable[] = [],
  now = Date.now(),
): Promise<PreparedCodegenRequest> {
  const shaped = toCodegenRequest(request, kind, variables)
  const authType = request.auth.type
  if (authType !== 'jwt' && authType !== 'aws-sigv4' && authType !== 'digest') {
    return { request: shaped }
  }
  const auth = resolveAuth(request.auth, variables)
  if (authType === 'jwt') {
    const jwt = { ...defaultJwtConfig(), ...auth.jwt }
    if (!jwt.secret) {
      return {
        request: { ...shaped, auth: undefined, authNotice: 'auth_config' },
        notice: 'auth_config',
      }
    }
    const token = await signJwt(jwt, now)
    return {
      request: withGeneratedHeaders(shaped, [{ key: 'Authorization', value: `Bearer ${token}` }]),
    }
  }
  if (authType === 'aws-sigv4') {
    const aws = { ...defaultAwsSigV4Config(), ...auth.awsSigV4 }
    if (!aws.accessKeyId || !aws.secretAccessKey) {
      return {
        request: { ...shaped, auth: undefined, authNotice: 'auth_config' },
        notice: 'auth_config',
      }
    }
    const signed = await signAwsV4({
      method: shaped.method,
      url: buildUrl(shaped),
      headers: shaped.headers
        .filter((header) => header.enabled)
        .map((header) => ({ key: header.key, value: header.value })),
      body: shaped.bodyType === 'none' ? null : shaped.body,
      unsignedPayload: request.bodyType === 'binary' || request.bodyType === 'form-data',
    }, aws, now)
    return { request: withGeneratedHeaders(shaped, signed) }
  }
  const digest = { ...defaultDigestConfig(), ...auth.digest }
  return digest.username
    ? {
        request: { ...shaped, auth: undefined, authNotice: 'digest_challenge' },
        notice: 'digest_challenge',
      }
    : {
        request: { ...shaped, auth: undefined, authNotice: 'auth_config' },
        notice: 'auth_config',
      }
}
