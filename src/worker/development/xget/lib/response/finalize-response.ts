// Derived from Xget (AGPL-3.0-only) src/response/finalize-response.js, via mpages functions/_lib/development/xget, with Inkstone adaptations.
import { XGET_MAX_REWRITE_BYTES } from '@shared/development/xget/constants'
import type { XgetConfig } from '../config'
import type { Cache } from '../upstream/cache'
import {
  isOriginBoundRewritePlatform,
  resolveCachePolicy,
  resolveResponseCachePolicy,
} from '../upstream/cache-policy'
import { stripUpstreamResponseHeaders } from '../utils/headers'
import { rewriteTextResponse, shouldRewriteTextResponse } from '../utils/rewrite'
import { addSecurityHeaders } from '../utils/security'
import type { RequestTraits } from '../utils/validation'

function normalizedContentEncoding(response: Response): string {
  return (response.headers.get('Content-Encoding') ?? '').trim().toLowerCase()
}

function canDecodeRewriteEncoding(encoding: string): boolean {
  return (
    encoding === '' ||
    encoding === 'identity' ||
    encoding === 'gzip' ||
    encoding === 'x-gzip' ||
    encoding === 'deflate'
  )
}

async function decompressBytes(
  bytes: Uint8Array,
  format: 'gzip' | 'deflate',
): Promise<Uint8Array | null> {
  try {
    const stream = new Response(bytes).body
    if (!stream) return null
    const decompressed = stream.pipeThrough(new DecompressionStream(format))
    return new Uint8Array(await new Response(decompressed).arrayBuffer())
  } catch {
    return null
  }
}

async function decodeRewriteBytes(
  bytes: Uint8Array,
  encoding: string,
): Promise<string | null> {
  if (!canDecodeRewriteEncoding(encoding)) return null
  if (encoding === 'gzip' || encoding === 'x-gzip') {
    if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
      const decoded = await decompressBytes(bytes, 'gzip')
      return decoded ? new TextDecoder().decode(decoded) : null
    }
    // Workers may expose an already-decoded body while retaining the header.
    return new TextDecoder().decode(bytes)
  }
  if (encoding === 'deflate') {
    const decoded = await decompressBytes(bytes, 'deflate')
    return new TextDecoder().decode(decoded ?? bytes)
  }
  return new TextDecoder().decode(bytes)
}

// A streaming response can still be rewritten, but only by buffering up to the limit first: past it
// the collected chunks are replayed and the rest of the stream passes through untouched.
async function readBoundedBody(
  response: Response,
): Promise<{ bytes: Uint8Array | null; body: ReadableStream<Uint8Array> | null }> {
  if (!response.body) return { bytes: new Uint8Array(0), body: null }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    size += value.byteLength
    if (size > XGET_MAX_REWRITE_BYTES) {
      return {
        bytes: null,
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            for (const chunk of chunks) controller.enqueue(chunk)
          },
          async pull(controller) {
            const next = await reader.read()
            if (next.done) {
              controller.close()
              return
            }
            controller.enqueue(next.value)
          },
          cancel(reason) {
            return reader.cancel(reason)
          },
        }),
      }
    }
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { bytes, body: null }
}

async function finalizeErrorResponse({
  requestContext,
  response,
  responseGeneratedLocally,
}: {
  requestContext: RequestTraits
  response: Response
  responseGeneratedLocally: boolean
}): Promise<Response> {
  if (responseGeneratedLocally || response.ok || response.status === 206) return response

  if (requestContext.isAI || requestContext.isHF || requestContext.isGit || requestContext.isGitLFS) {
    return response
  }

  if (
    requestContext.isDocker &&
    response.status === 401 &&
    response.headers.has('WWW-Authenticate')
  ) {
    return response
  }

  // Upstream error bodies can contain stack traces, internal hostnames or credentials. Return a
  // stable envelope instead of echoing them to the caller.
  await response.body?.cancel().catch(() => undefined)
  const status =
    response.status >= 400 && response.status <= 599 ? response.status : 502
  const headers = addSecurityHeaders(
    new Headers({
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    }),
  )

  if (requestContext.isDocker) {
    const body =
      response.status === 401
        ? { errors: [{ code: 'UNAUTHORIZED', message: 'authentication required', detail: null }] }
        : { errors: [{ code: 'UPSTREAM_ERROR', message: `Upstream returned ${status}`, detail: null }] }
    return new Response(JSON.stringify(body), { status, headers })
  }

  return new Response(
    JSON.stringify({
      error: {
        code: 'upstream_error',
        status,
        message: `Upstream returned ${status}`,
      },
    }),
    { status, headers },
  )
}

async function finalizeSuccessfulResponse({
  cache,
  cacheTargetUrl,
  canUseCache,
  config,
  effectivePath,
  hasSensitiveHeaders,
  platform,
  request,
  requestContext,
  response,
  targetUrl = cacheTargetUrl,
  proxyBaseUrl,
  waitUntil,
}: {
  cache: Cache | null
  cacheTargetUrl: string
  canUseCache: boolean
  config: XgetConfig
  effectivePath: string
  hasSensitiveHeaders: boolean
  platform: string
  request: Request
  requestContext: RequestTraits
  response: Response
  targetUrl?: string
  proxyBaseUrl: string
  waitUntil?: (task: Promise<unknown>) => void
}): Promise<Response> {
  const { isAI, isDocker, isGit, isGitLFS, isHF } = requestContext

  let responseBody: string | ReadableStream<Uint8Array> | null = response.body
  let rewrittenContentLength: number | null = null
  const hasOriginBoundRewrite = isOriginBoundRewritePlatform(platform)

  const contentType = response.headers.get('Content-Type') || ''
  const encoding = normalizedContentEncoding(response)
  const declaredLength = response.headers.get('Content-Length')
  const declaredSize = declaredLength === null ? null : Number(declaredLength)
  const tooLargeToRewrite =
    declaredSize !== null &&
    (!Number.isFinite(declaredSize) || declaredSize > XGET_MAX_REWRITE_BYTES)
  if (
    response.body &&
    !tooLargeToRewrite &&
    canDecodeRewriteEncoding(encoding) &&
    shouldRewriteTextResponse(platform, effectivePath, contentType)
  ) {
    const bounded = await readBoundedBody(response)
    if (bounded.bytes !== null) {
      const originalText = await decodeRewriteBytes(bounded.bytes, encoding)
      if (originalText !== null) {
        const rewrittenText = rewriteTextResponse(platform, effectivePath, originalText, proxyBaseUrl)
        responseBody = rewrittenText
        rewrittenContentLength = new TextEncoder().encode(rewrittenText).byteLength
      }
    } else {
      response = new Response(bounded.body, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      })
      responseBody = response.body
    }
  }

  const headers = stripUpstreamResponseHeaders(new Headers(response.headers))
  if (rewrittenContentLength !== null) {
    headers.set('Content-Length', String(rewrittenContentLength))
    // The rewritten payload no longer matches the upstream validators or encoding.
    headers.delete('Content-Encoding')
    headers.delete('ETag')
    headers.delete('Content-MD5')
    headers.delete('Digest')
    headers.delete('Content-Range')
    headers.delete('Last-Modified')
  }

  const requestCachePolicy = resolveCachePolicy({
    canUseCache,
    config,
    effectivePath,
    hasOriginBoundRewrite,
    hasSensitiveHeaders,
    platform,
    request,
    requestContext,
    targetUrl,
  })
  const cachePolicy = resolveResponseCachePolicy({
    basePolicy: requestCachePolicy,
    response,
  })

  if (!isGit && !isGitLFS && !isDocker && !isAI && !isHF) {
    headers.set('Cache-Control', cachePolicy.cacheControl)

    if (cachePolicy.mode === 'private') {
      const existingVary = headers.get('Vary')
      headers.set(
        'Vary',
        existingVary ? `${existingVary}, Authorization, Cookie` : 'Authorization, Cookie',
      )
    }

    headers.set('X-Content-Type-Options', 'nosniff')
    headers.set('Accept-Ranges', 'bytes')
    addSecurityHeaders(headers)
  }

  let finalizedResponse = new Response(responseBody, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })

  if (
    cache &&
    cachePolicy.allowCacheApi &&
    request.method === 'GET' &&
    request.headers.get('Range') === null &&
    finalizedResponse.ok &&
    finalizedResponse.status === 200
  ) {
    const cacheWrite = cache
      .put(new Request(cacheTargetUrl, { method: 'GET' }), finalizedResponse.clone())
      .catch((error) => {
        console.warn(
          '[xget] Cache put failed:',
          error instanceof Error ? error.name : 'unknown error',
        )
      })
    if (waitUntil) {
      waitUntil(cacheWrite)
    } else {
      void cacheWrite
    }
  }

  return finalizedResponse
}

export async function finalizeResponse({
  cache,
  cacheTargetUrl,
  canUseCache,
  config,
  effectivePath,
  hasSensitiveHeaders,
  platform,
  request,
  requestContext,
  response,
  responseGeneratedLocally,
  targetUrl = cacheTargetUrl,
  proxyBaseUrl,
  waitUntil,
}: {
  cache: Cache | null
  cacheTargetUrl: string
  canUseCache: boolean
  config: XgetConfig
  effectivePath: string
  hasSensitiveHeaders: boolean
  platform: string
  request: Request
  requestContext: RequestTraits
  response: Response
  responseGeneratedLocally: boolean
  targetUrl?: string
  proxyBaseUrl: string
  waitUntil?: (task: Promise<unknown>) => void
}): Promise<Response> {
  const errorResponse = await finalizeErrorResponse({
    requestContext,
    response,
    responseGeneratedLocally,
  })

  if (errorResponse !== response || !errorResponse.ok) return errorResponse

  return await finalizeSuccessfulResponse({
    cache,
    cacheTargetUrl,
    canUseCache,
    config,
    effectivePath,
    hasSensitiveHeaders,
    platform,
    request,
    requestContext,
    response: errorResponse,
    targetUrl,
    proxyBaseUrl,
    waitUntil,
  })
}
