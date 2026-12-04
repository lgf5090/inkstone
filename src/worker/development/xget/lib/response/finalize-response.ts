// Derived from Xget (AGPL-3.0-only) src/response/finalize-response.js, via mpages functions/_lib/development/xget, with Inkstone adaptations.
import { XGET_MAX_REWRITE_BYTES } from '@shared/development/xget/constants'
import type { XgetConfig } from '../config'
import type { Cache } from '../upstream/cache'
import { resolveCachePolicy, resolveResponseCachePolicy } from '../upstream/cache-policy'
import { stripUpstreamResponseHeaders } from '../utils/headers'
import {
  isFlatpakReferenceFilePath,
  rewriteTextResponse,
  shouldRewriteTextResponse,
} from '../utils/rewrite'
import { addSecurityHeaders, createErrorResponse } from '../utils/security'
import type { RequestTraits } from '../utils/validation'

const ERROR_BODY_LIMIT_BYTES = 64 * 1024

async function readTextWithinLimit(response: Response, limit = ERROR_BODY_LIMIT_BYTES): Promise<string> {
  if (!response.body) return ''
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) {
        await reader.cancel()
        break
      }
      text += decoder.decode(value, { stream: true })
    }
    text += decoder.decode()
  } catch (error) {
    console.warn(
      '[xget] Failed to read an upstream error body:',
      error instanceof Error ? error.name : 'unknown error',
    )
    await reader.cancel().catch(() => undefined)
  }
  return text
}

function isWithinRewriteLimit(response: Response): boolean {
  const rawContentLength = response.headers.get('Content-Length')
  if (rawContentLength === null) return false
  const contentLength = Number(rawContentLength)
  return Number.isFinite(contentLength) && contentLength >= 0 && contentLength <= XGET_MAX_REWRITE_BYTES
}

// A streaming response can still be rewritten, but only by buffering up to the limit first: past it
// the collected chunks are replayed and the rest of the stream passes through untouched.
async function readBoundedBody(
  response: Response,
): Promise<{ text: string | null; body: ReadableStream<Uint8Array> | null }> {
  if (!response.body) return { text: '', body: null }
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
        text: null,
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
  return { text: new TextDecoder().decode(bytes), body: null }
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

  if (requestContext.isDocker && response.status === 401) {
    if (!response.headers.has('WWW-Authenticate')) {
      const isCustomError =
        response.headers.get('content-type') === 'application/json' &&
        (await readTextWithinLimit(response.clone())).includes('UNAUTHORIZED')

      if (!isCustomError) {
        const errorText = await readTextWithinLimit(response)
        return createErrorResponse(
          `Authentication required for this container registry resource. This may be a private repository. Original error: ${errorText}`,
          401,
          true,
        )
      }
    }
    return response
  }

  if (requestContext.isAI || requestContext.isHF || requestContext.isGit || requestContext.isGitLFS) {
    return response
  }

  const errorText = (await readTextWithinLimit(response)) || 'Unknown error'
  return createErrorResponse(
    `Upstream server error (${response.status}): ${errorText}`,
    response.status,
    true,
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
  let hasOriginBoundRewrite = false

  const contentType = response.headers.get('Content-Type') || ''
  if (response.body && shouldRewriteTextResponse(platform, effectivePath, contentType)) {
    let originalText: string | null = null
    if (isWithinRewriteLimit(response)) {
      originalText =
        platform === 'flathub' && isFlatpakReferenceFilePath(effectivePath)
          ? new TextDecoder().decode(await response.arrayBuffer())
          : await response.text()
    } else if (response.headers.get('Content-Length') === null) {
      const bounded = await readBoundedBody(response)
      if (bounded.text !== null) {
        originalText = bounded.text
      } else {
        response = new Response(bounded.body, {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers,
        })
        responseBody = response.body
      }
    }
    if (originalText !== null) {
      const rewrittenText = rewriteTextResponse(platform, effectivePath, originalText, proxyBaseUrl)
      responseBody = rewrittenText
      rewrittenContentLength = new TextEncoder().encode(rewrittenText).byteLength
      hasOriginBoundRewrite = platform === 'pypi'
    }
  }

  const headers = stripUpstreamResponseHeaders(new Headers(response.headers))
  if (rewrittenContentLength !== null) {
    headers.set('Content-Length', String(rewrittenContentLength))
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
    finalizedResponse.ok &&
    finalizedResponse.status === 200
  ) {
    const rangeHeader = request.headers.get('Range')
    const cacheKey = rangeHeader
      ? new Request(cacheTargetUrl, {
          method: 'GET',
          headers: new Headers(
            [...request.headers.entries()].filter(([key]) => key.toLowerCase() !== 'range'),
          ),
        })
      : new Request(cacheTargetUrl, { method: 'GET' })

    const cacheWrite = cache.put(cacheKey, finalizedResponse.clone()).catch((error) => {
      console.warn(
        '[xget] Cache put failed:',
        error instanceof Error ? error.name : 'unknown error',
      )
    })
    if (rangeHeader) {
      await cacheWrite
      try {
        const rangedResponse = await cache.match(
          new Request(cacheTargetUrl, { method: 'GET', headers: request.headers }),
        )
        if (rangedResponse) finalizedResponse = rangedResponse
      } catch (error) {
        console.warn(
          '[xget] Range cache read failed:',
          error instanceof Error ? error.name : 'unknown error',
        )
      }
    } else if (waitUntil) {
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
