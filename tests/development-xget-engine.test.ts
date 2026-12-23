// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { xgetPathPrefix } from '../src/shared/development/xget/catalog'
import type { XgetConfigOverrides } from '../src/shared/development/xget/types'
import { handleXgetRequest, resolveProxyTarget } from '../src/worker/development/xget/lib/app/handle-request'
import { createConfig } from '../src/worker/development/xget/lib/config'
import { normalizeEffectivePath, resolveTarget } from '../src/worker/development/xget/lib/routing/resolve-target'
import { prepareRequestBody, readRequestBodyWithinLimit } from '../src/worker/development/xget/lib/upstream/fetch-upstream'
import { validateRequest } from '../src/worker/development/xget/lib/utils/validation'

const PROXY_BASE = 'https://proxy.example/api/development/xget'

function stubFetch(handler: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) {
  const fetchMock = vi.fn(handler)
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function call(
  path: string,
  init: RequestInit = {},
  overrides: XgetConfigOverrides = {},
): Promise<Response> {
  return handleXgetRequest(new Request(`https://proxy.example${path}`, init), overrides, PROXY_BASE)
}

function readUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.toString()
  return input.url
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('the Xget platform routing', () => {
  it('resolves plain, hyphenated and special platform prefixes', () => {
    expect(resolveProxyTarget('/gh/microsoft/vscode/archive/refs/heads/main.zip', {})).toEqual({
      ok: true,
      platform: 'gh',
      targetUrl: 'https://github.com/microsoft/vscode/archive/refs/heads/main.zip',
    })

    expect(resolveProxyTarget('/ip/openai/v1/models', {})).toEqual({
      ok: true,
      platform: 'ip-openai',
      targetUrl: 'https://api.openai.com/v1/models',
    })

    expect(resolveProxyTarget('/homebrew/api/formula/git.json', {})).toEqual({
      ok: true,
      platform: 'homebrew-api',
      targetUrl: 'https://formulae.brew.sh/api/formula/git.json',
    })

    expect(resolveProxyTarget('/homebrew/bottles/core/git/manifests/2.39.0', {})).toEqual({
      ok: true,
      platform: 'homebrew-bottles',
      targetUrl: 'https://ghcr.io/core/git/manifests/2.39.0',
    })
  })

  it('applies the crates, fedora and jenkins path transformers', () => {
    expect(resolveProxyTarget('/crates/serde', {})).toMatchObject({
      ok: true,
      platform: 'crates',
      targetUrl: 'https://crates.io/api/v1/crates/serde',
    })

    expect(resolveProxyTarget('/fedora/pub/fedora/linux/releases/39/Everything/os/Packages/n/nginx.rpm', {})).toMatchObject({
      ok: true,
      targetUrl: 'https://mirrors.kernel.org/fedora/releases/39/Everything/os/Packages/n/nginx.rpm',
    })

    expect(resolveProxyTarget('/jenkins/update-center.json', {})).toMatchObject({
      ok: true,
      targetUrl: 'https://updates.jenkins.io/current/update-center.json',
    })

    expect(resolveProxyTarget('/jenkins/plugin-versions.json', {})).toMatchObject({
      ok: true,
      targetUrl: 'https://updates.jenkins.io/current/plugin-versions.json',
    })
  })

  it('normalizes Docker Hub library images and leaves other registries alone', () => {
    expect(resolveProxyTarget('/cr/docker/v2/nginx/manifests/latest', {})).toMatchObject({
      ok: true,
      platform: 'cr-docker',
      targetUrl: 'https://registry-1.docker.io/v2/library/nginx/manifests/latest',
    })

    expect(resolveProxyTarget('/cr/quay/v2/nginxinc/nginx/manifests/latest', {})).toMatchObject({
      ok: true,
      platform: 'cr-quay',
      targetUrl: 'https://quay.io/v2/nginxinc/nginx/manifests/latest',
    })
  })

  it('keeps the query string on the target URL', () => {
    expect(resolveProxyTarget('/gh/o/r/archive/main.zip?ref=1', {})).toMatchObject({
      ok: true,
      targetUrl: 'https://github.com/o/r/archive/main.zip?ref=1',
    })
  })

  it('replaces every hyphen in a platform key, not just the first', () => {
    expect(xgetPathPrefix('homebrew-bottles')).toBe('homebrew/bottles')
    expect(xgetPathPrefix('ip-openai')).toBe('ip/openai')
  })

  it('normalizes the legacy /v2/cr/ Docker spelling', () => {
    const url = new URL('https://proxy.example/v2/cr/docker/library/nginx/manifests/latest')
    const normalized = normalizeEffectivePath(url, true)
    expect('effectivePath' in normalized && normalized.effectivePath).toBe(
      '/cr/docker/v2/library/nginx/manifests/latest',
    )

    const invalid = normalizeEffectivePath(new URL('https://proxy.example/v2/other/manifests/latest'), true)
    expect('response' in invalid && invalid.response.status).toBe(400)
  })

  it('varies the cache key by request origin for origin-bound rewrites', () => {
    const config = createConfig({})
    const npmUrl = new URL('https://proxy.example/npm/react')
    const npmTarget = resolveTarget(npmUrl, '/npm/react', config.PLATFORMS)
    expect('cacheTargetUrl' in npmTarget && npmTarget.cacheTargetUrl).toContain(
      '__xget_origin=https%3A%2F%2Fproxy.example',
    )

    const mutableUrl = new URL('https://proxy.example/gh/o/r/archive/main.zip')
    const mutableTarget = resolveTarget(mutableUrl, '/gh/o/r/archive/main.zip', config.PLATFORMS)
    expect('cacheTargetUrl' in mutableTarget && mutableTarget.cacheTargetUrl).not.toContain(
      '__xget_origin',
    )
  })

  it('rejects unknown platforms and bare platform prefixes', () => {
    expect(resolveProxyTarget('/unknown/thing', {})).toMatchObject({ ok: false })
    expect(resolveProxyTarget('/gh', {})).toMatchObject({ ok: false })
    expect(resolveProxyTarget('/gh/', {})).toMatchObject({ ok: false })
  })
})

describe('the Xget request validation', () => {
  it('rejects encoded directory traversal', async () => {
    const doubleEncoded = await call('/gh/%252e%252e/%252e%252e/etc/passwd')
    expect(doubleEncoded.status).toBe(400)

    const singleEncoded = await call('/gh/%2e%2e/%2e%2e/etc/passwd')
    expect(singleEncoded.status).toBe(400)
  })

  it('rejects ascii control characters in the path', () => {
    const config = createConfig({})
    const pathname = '/gh/a\u0001b'
    const fakeUrl = {
      pathname,
      searchParams: new URLSearchParams(),
      origin: 'https://proxy.example',
    } as unknown as URL
    const fakeRequest = {
      method: 'GET',
      url: `https://proxy.example${pathname}`,
      headers: new Headers(),
    } as unknown as Request

    expect(validateRequest(fakeRequest, fakeUrl, config)).toMatchObject({
      valid: false,
      status: 400,
    })
  })

  it('rejects disallowed methods and overlong paths', async () => {
    expect((await call('/npm/react', { method: 'POST' })).status).toBe(405)

    const overlong = await call(`/npm/${'a'.repeat(2100)}`)
    expect(overlong.status).toBe(414)
  })

  it('allows only read methods on Git discovery endpoints', async () => {
    const fetchMock = stubFetch(async () => new Response('ok', { status: 200 }))
    expect((await call('/gh/owner/repo/info/refs?service=git-upload-pack')).status).toBe(200)
    expect((await call('/gh/owner/repo/info/refs?service=git-upload-pack', { method: 'POST' })).status).toBe(405)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('allows POST on Git pack and LFS batch endpoints', async () => {
    stubFetch(async () => new Response('ok', { status: 200 }))
    expect((await call('/gh/owner/repo/git-upload-pack', { method: 'POST', body: 'payload' })).status).toBe(200)
    expect((await call('/gh/owner/repo/info/lfs/objects/batch', { method: 'POST', body: '{}' })).status).toBe(200)
  })

  it('only enables protocol traits on their own platform sets', async () => {
    let userAgent = ''
    stubFetch(async (_input, init) => {
      userAgent = new Headers(init?.headers).get('user-agent') ?? ''
      return new Response('ok', { status: 200 })
    })
    const response = await call('/npm/owner/repo/info/refs?service=git-upload-pack', {
      headers: { 'User-Agent': 'raw-client/1.0' },
    })
    expect(response.status).toBe(200)
    expect(userAgent).not.toBe('git/2.34.1')
    expect(userAgent).toBe('Wget/1.21.3')
  })

  it('can enforce configured methods on protocol paths when overrides are disabled', async () => {
    stubFetch(async () => new Response('ok', { status: 200 }))
    const response = await call(
      '/ip/openai/v1/chat/completions',
      { method: 'POST', body: '{}' },
      { PROTOCOL_OVERRIDE_METHODS: false },
    )
    expect(response.status).toBe(405)
  })

  it('omits the document CSP from streaming protocol responses', async () => {
    stubFetch(async () => new Response('data: ok\n\n', {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    }))
    const response = await call('/ip/openai/v1/models')
    expect(response.status).toBe(200)
    expect(response.headers.get('content-security-policy')).toBeNull()
    expect(response.headers.get('x-frame-options')).toBe('DENY')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
  })

  it('does not let Git or Docker hints widen ordinary platform methods', async () => {
    const fetchMock = stubFetch(async () => new Response('ok', { status: 200 }))
    const headerCases: Record<string, string>[] = [
      { 'User-Agent': 'git/2.42.0' },
      { 'User-Agent': 'docker/27.0.0' },
      { 'Content-Type': 'application/x-git-receive-pack-request' },
    ]
    for (const headers of headerCases) {
      const response = await call('/npm/react?service=git-receive-pack', { method: 'POST', headers })
      expect(response.status).toBe(405)
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('applies the shared configuration bounds', () => {
    expect(createConfig({})).toMatchObject({
      TIMEOUT_SECONDS: 30,
      MAX_RETRIES: 3,
      RETRY_DELAY_MS: 1000,
      CACHE_DURATION: 300,
      SECURITY: {
        ALLOWED_METHODS: ['GET', 'HEAD'],
        ALLOWED_ORIGINS: ['*'],
        MAX_PATH_LENGTH: 2048,
      },
    })

    expect(createConfig({ TIMEOUT_SECONDS: 0, MAX_RETRIES: 99, RETRY_DELAY_MS: -1 })).toMatchObject({
      TIMEOUT_SECONDS: 30,
      MAX_RETRIES: 3,
      RETRY_DELAY_MS: 1000,
    })

    expect(
      createConfig({
        SECURITY: {
          ALLOWED_METHODS: ['post', ' GET', 'post', 'NOTREAL'],
          ALLOWED_ORIGINS: ['https://Example.com', 'ftp://example.com', 'https://user:pass@example.com'],
          MAX_PATH_LENGTH: 0,
        },
      }),
    ).toMatchObject({
      SECURITY: {
        ALLOWED_METHODS: ['POST', 'GET'],
        ALLOWED_ORIGINS: ['https://example.com'],
        MAX_PATH_LENGTH: 2048,
      },
    })

    expect(createConfig({ SECURITY: { ALLOWED_ORIGINS: ['not-a-url'] } }).SECURITY.ALLOWED_ORIGINS).toEqual([])
    expect(createConfig({ SECURITY: { ALLOWED_ORIGINS: [] } }).SECURITY.ALLOWED_ORIGINS).toEqual([])
  })
})

describe('the Xget CORS preflight', () => {
  function preflight(origin: string, method: string) {
    return call('/npm/react', {
      method: 'OPTIONS',
      headers: {
        Origin: origin,
        'Access-Control-Request-Method': method,
      },
    })
  }

  it('answers an allowed preflight with the engine CORS headers', async () => {
    const response = await preflight('https://app.example', 'GET')
    expect(response.status).toBe(204)
    expect(response.headers.get('access-control-allow-origin')).toBe('*')
    expect(response.headers.get('access-control-allow-methods')).toBe('GET, HEAD')
    expect(response.headers.get('access-control-max-age')).toBe('86400')
  })

  it('rejects origins outside the configured allow list', async () => {
    const response = await call(
      '/npm/react',
      {
        method: 'OPTIONS',
        headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'GET' },
      },
      { SECURITY: { ALLOWED_ORIGINS: ['https://app.example'] } },
    )
    expect(response.status).toBe(403)
    expect(response.headers.get('access-control-allow-origin')).toBeNull()
  })

  it('echoes an allowed explicit origin', async () => {
    const response = await call(
      '/npm/react',
      {
        method: 'OPTIONS',
        headers: { Origin: 'https://app.example', 'Access-Control-Request-Method': 'GET' },
      },
      { SECURITY: { ALLOWED_ORIGINS: ['https://app.example'] } },
    )
    expect(response.status).toBe(204)
    expect(response.headers.get('access-control-allow-origin')).toBe('https://app.example')
  })

  it('rejects methods outside the allowed list', async () => {
    const response = await preflight('https://app.example', 'POST')
    expect(response.status).toBe(405)
  })

  it('answers preflight headers from the allow list instead of echoing the request', async () => {
    const mixed = await call('/npm/react', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://app.example',
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'X-Xget-Token, X-Not-Allowed, Content-Type',
      },
    })
    expect(mixed.status).toBe(204)
    expect(mixed.headers.get('access-control-allow-headers')).toBe('X-Xget-Token, Content-Type')

    const blocked = await call('/npm/react', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://app.example',
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'X-Not-Allowed',
      },
    })
    expect(blocked.status).toBe(204)
    expect(blocked.headers.get('access-control-allow-headers')).toBeNull()
  })

  it('allows third-party API headers and reports protocol methods on AI preflights', async () => {
    const response = await call('/ip/anthropic/v1/messages', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://app.example',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers':
          'content-type, x-api-key, anthropic-version, anthropic-beta, x-goog-api-key, openai-organization',
      },
    })
    expect(response.status).toBe(204)
    expect(response.headers.get('access-control-allow-methods')).toBe('GET, HEAD, POST')
    expect(response.headers.get('access-control-allow-headers')).toBe(
      'content-type, x-api-key, anthropic-version, anthropic-beta, x-goog-api-key, openai-organization',
    )
  })
})

describe('the Xget entry responses', () => {
  it('serves the platform catalog at the root', async () => {
    const response = await call('/')
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('application/json')

    const body = (await response.json()) as {
      name: string
      platformCount: number
      platforms: { key: string; prefix: string }[]
    }
    expect(body.name).toBe('Inkstone Xget')
    expect(body.platformCount).toBe(84)
    expect(body.platforms).toHaveLength(84)
    expect(body.platforms.find((platform) => platform.key === 'ip-openai')?.prefix).toBe('/ip/openai/')
  })

  it('answers illegal platforms with a 400 JSON body instead of a redirect', async () => {
    for (const path of ['/unknown/thing', '/gh', '/gh/']) {
      const response = await call(path)
      expect(response.status).toBe(400)
      expect(response.headers.get('content-type')).toContain('application/json')
      const body = (await response.json()) as { error: string }
      expect(body.error.length).toBeGreaterThan(0)
    }
  })

  it('rejects non-read methods on the root catalog and Docker version probe', async () => {
    expect((await call('/', { method: 'POST' })).status).toBe(405)
    expect((await call('/v2/', { method: 'POST' })).status).toBe(405)
  })

  it('answers the Docker version probe and does not add performance metrics to protocol responses', async () => {
    const response = await call('/v2/')
    expect(response.status).toBe(200)
    expect(response.headers.get('docker-distribution-api-version')).toBe('registry/2.0')
    expect(response.headers.get('x-performance-metrics')).toBeNull()
  })
})

describe('the Xget response rewriting', () => {
  it('rewrites npm metadata links through the proxy base', async () => {
    const body = JSON.stringify({
      tarball: 'https://registry.npmjs.org/left-pad/-/left-pad-1.0.0.tgz',
    })
    stubFetch(async () =>
      new Response(body, {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': String(new TextEncoder().encode(body).byteLength),
        },
      }),
    )

    const response = await call('/npm/left-pad')
    const text = await response.text()
    expect(text).toContain(`${PROXY_BASE}/npm/left-pad/-/left-pad-1.0.0.tgz`)
    expect(text).not.toContain('https://registry.npmjs.org/left-pad')
    expect(response.headers.get('content-length')).toBe(String(new TextEncoder().encode(text).byteLength))
  })

  it('rewrites pypi HTML links through the proxy base', async () => {
    const body =
      '<a href="https://files.pythonhosted.org/packages/source/r/requests/requests-2.31.0.tar.gz">x</a>'
    stubFetch(async () =>
      new Response(body, {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Length': String(new TextEncoder().encode(body).byteLength),
        },
      }),
    )

    const response = await call('/pypi/simple/requests/')
    const text = await response.text()
    expect(text).toContain(`${PROXY_BASE}/pypi/files/packages/source/r/requests/requests-2.31.0.tar.gz`)
    expect(response.headers.get('cache-control')).toBe('no-store')
  })

  it('rewrites flathub reference files through the proxy base', async () => {
    const body = 'Uri=https://dl.flathub.org/repo/appstream/org.example.App.flatpakref\n'
    stubFetch(async () =>
      new Response(body, {
        status: 200,
        headers: {
          'Content-Type': 'text/plain',
          'Content-Length': String(new TextEncoder().encode(body).byteLength),
        },
      }),
    )

    const response = await call('/flathub/repo/org.example.App.flatpakref')
    const text = await response.text()
    expect(text).toContain(`${PROXY_BASE}/flathub/repo/appstream/org.example.App.flatpakref`)
  })

  it('streams responses larger than the rewrite limit unchanged', async () => {
    const body = JSON.stringify({ tarball: 'https://registry.npmjs.org/left-pad/-/left-pad-1.0.0.tgz' })
    stubFetch(async () =>
      new Response(body, {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': String(9 * 1024 * 1024),
        },
      }),
    )

    const response = await call('/npm/left-pad')
    const text = await response.text()
    expect(text).toContain('https://registry.npmjs.org/left-pad')
    expect(text).not.toContain(`${PROXY_BASE}/npm/left-pad`)
  })

  it('rewrites a chunked response that declares no content length', async () => {
    const body = JSON.stringify({ tarball: 'https://registry.npmjs.org/left-pad/-/left-pad-1.0.0.tgz' })
    stubFetch(async () => {
      const encoded = new TextEncoder().encode(body)
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoded.slice(0, 10))
            controller.enqueue(encoded.slice(10))
            controller.close()
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    })

    const response = await call('/npm/left-pad')
    const text = await response.text()
    expect(text).toContain(`${PROXY_BASE}/npm/left-pad/-/left-pad-1.0.0.tgz`)
    expect(response.headers.get('content-length')).toBe(String(new TextEncoder().encode(text).byteLength))
  })

  it('passes a chunked response past the rewrite limit through byte for byte', async () => {
    const body = `${'x'.repeat(9 * 1024 * 1024)}https://registry.npmjs.org/left-pad/-/left-pad-1.0.0.tgz`
    stubFetch(async () => {
      const encoded = new TextEncoder().encode(body)
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoded.slice(0, 1024))
            controller.enqueue(encoded.slice(1024))
            controller.close()
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    })

    const response = await call('/npm/left-pad')
    const text = await response.text()
    expect(text).toBe(body)
    expect(response.headers.get('content-length')).toBeNull()
  })
})

describe('the Xget header hygiene', () => {
  it('strips site, Cloudflare and hop-by-hop request headers while keeping credentials', async () => {
    let sentHeaders: Headers | null = null
    stubFetch(async (_input, init) => {
      sentHeaders = new Headers(init?.headers as Headers)
      return new Response('ok', {
        status: 200,
        headers: {
          'Set-Cookie': 'upstream=1',
          'Clear-Site-Data': '"*"',
          'Access-Control-Allow-Origin': 'https://registry.example',
        },
      })
    })

    const response = await call(
      '/gh/owner/repo/info/refs?service=git-upload-pack',
      {
        headers: {
          Cookie: 'session=secret',
          'X-Inkstone-Client': 'web',
          'X-Inkstone-Origin': 'https://app.example',
          'CF-Connecting-IP': '203.0.113.9',
          'CF-Ray': 'abc123',
          'X-Forwarded-For': '203.0.113.9',
          Forwarded: 'for=203.0.113.9;proto=https',
          'X-Client-IP': '203.0.113.9',
          'X-Real-IP': '203.0.113.9',
          Connection: 'keep-alive',
          'Proxy-Authorization': 'Basic cHJveHk=',
          Authorization: 'Bearer upstream-secret',
          Origin: 'https://app.example',
          Range: 'bytes=0-1',
          'User-Agent': 'git/2.42.0',
          Accept: 'application/json',
        },
      },
    )

    const headers = sentHeaders as Headers | null
    expect(headers).not.toBeNull()
    for (const name of [
      'cookie',
      'x-inkstone-client',
      'x-inkstone-origin',
      'cf-connecting-ip',
      'cf-ray',
      'x-forwarded-for',
      'forwarded',
      'x-client-ip',
      'x-real-ip',
      'connection',
      'proxy-authorization',
    ]) {
      expect((headers as Headers).get(name)).toBeNull()
    }
    expect((headers as Headers).get('authorization')).toBe('Bearer upstream-secret')
    expect((headers as Headers).get('origin')).toBe('https://app.example')
    expect((headers as Headers).get('range')).toBe('bytes=0-1')
    expect((headers as Headers).get('user-agent')).toBe('git/2.42.0')

    expect(response.headers.get('set-cookie')).toBeNull()
    expect(response.headers.get('clear-site-data')).toBeNull()
    expect(response.headers.get('access-control-allow-origin')).toBe('*')
    expect(response.headers.get('strict-transport-security')).toContain('max-age=31536000')
    expect(response.headers.get('x-frame-options')).toBe('DENY')
    expect(response.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin')
  })
})

describe('the Xget body limit', () => {
  it('rejects an oversized declared body with 413 before contacting upstream', async () => {
    const fetchMock = stubFetch(async () => new Response('nope', { status: 200 }))
    const response = await call('/gh/owner/repo/git-receive-pack', {
      method: 'POST',
      headers: { 'Content-Length': String(64 * 1024 * 1024 + 1) },
      body: 'x',
    })

    expect(response.status).toBe(413)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('stops a streamed body as soon as it crosses the limit', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('abcdef'))
        controller.close()
      },
    })
    const request = new Request('https://proxy.example/gh/owner/repo/git-receive-pack', {
      method: 'POST',
      body: stream,
      duplex: 'half',
    } as RequestInit)

    const result = await readRequestBodyWithinLimit(request, 3)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.response.status).toBe(413)
  })

  it('streams a body over the retry buffer and replays it intact', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('abcdef'))
        controller.close()
      },
    })
    const request = new Request('https://proxy.example/upload', {
      method: 'POST',
      body: stream,
      duplex: 'half',
    } as RequestInit)

    const prepared = await prepareRequestBody(request, { request: 32, buffered: 3 })
    expect(prepared.ok).toBe(true)
    if (!prepared.ok) return
    expect(prepared.buffered).toBe(false)
    const reader = (prepared.body as ReadableStream<Uint8Array>).getReader()
    const chunks: Uint8Array[] = []
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value)
    }
    expect(new TextDecoder().decode(chunks[0])).toBe('abcdef')
  })

  it('stops a streamed body when it crosses the hard limit', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of ['abc', 'def', 'ghi']) {
          controller.enqueue(new TextEncoder().encode(chunk))
        }
        controller.close()
      },
    })
    const request = new Request('https://proxy.example/upload', {
      method: 'POST',
      body: stream,
      duplex: 'half',
    } as RequestInit)

    const prepared = await prepareRequestBody(request, { request: 5, buffered: 2 })
    expect(prepared.ok).toBe(true)
    if (!prepared.ok) return
    expect(prepared.buffered).toBe(false)
    const reader = (prepared.body as ReadableStream<Uint8Array>).getReader()
    void reader.closed.catch(() => {})
    const first = await reader.read()
    expect(new TextDecoder().decode(first.value)).toBe('abc')
    await expect(reader.read()).rejects.toThrow()
    expect(prepared.tooLarge()).toBe(true)
  })

  it('rejects a declared body over the hard limit and streams one over the retry buffer', async () => {
    const tooLarge = new Request('https://proxy.example/upload', {
      method: 'POST',
      headers: { 'Content-Length': '11' },
      body: 'x',
      duplex: 'half',
    } as RequestInit)
    const rejected = await prepareRequestBody(tooLarge, { request: 10, buffered: 5 })
    expect(rejected.ok).toBe(false)
    if (!rejected.ok) expect(rejected.response.status).toBe(413)

    const streamed = new Request('https://proxy.example/upload', {
      method: 'POST',
      headers: { 'Content-Length': '6' },
      body: 'abcdef',
      duplex: 'half',
    } as RequestInit)
    const prepared = await prepareRequestBody(streamed, { request: 32, buffered: 3 })
    expect(prepared.ok).toBe(true)
    if (!prepared.ok) return
    expect(prepared.buffered).toBe(false)
    const reader = (prepared.body as ReadableStream<Uint8Array>).getReader()
    const { value } = await reader.read()
    expect(new TextDecoder().decode(value)).toBe('abcdef')
  })
})

describe('the Xget performance metrics', () => {
  it('adds a JSON metrics header to non-protocol responses', async () => {
    stubFetch(async () => new Response('ok', { status: 200, headers: { 'Content-Type': 'text/plain' } }))
    const response = await call('/npm/react')

    const rawMetrics = response.headers.get('x-performance-metrics')
    expect(rawMetrics).not.toBeNull()
    const metrics = JSON.parse(rawMetrics as string) as Record<string, number>
    expect(metrics.complete).toBeTypeOf('number')
    expect(metrics.attempt_0).toBeTypeOf('number')
  })

  it('keeps the metrics header off protocol responses', async () => {
    stubFetch(async () => new Response('ok', { status: 200 }))
    const response = await call('/gh/owner/repo/info/refs?service=git-upload-pack')
    expect(response.status).toBe(200)
    expect(response.headers.get('x-performance-metrics')).toBeNull()
  })
})

describe('the Docker authentication proxy', () => {
  it('returns 400 for an auth request without a registry target', async () => {
    const response = await call('/v2/auth')
    expect(response.status).toBe(400)
  })

  it('returns 502 for an invalid upstream challenge instead of an uncaught 500', async () => {
    stubFetch(async () =>
      new Response('{}', {
        status: 401,
        headers: { 'WWW-Authenticate': 'Bearer nonsense' },
      }),
    )

    const response = await call('/cr/docker/v2/auth?scope=repository:library/nginx:pull')
    expect(response.status).toBe(502)
  })

  it('rejects a private registry token realm without contacting it', async () => {
    const fetchMock = stubFetch(async () =>
      new Response('{}', {
        status: 401,
        headers: {
          'WWW-Authenticate': 'Bearer realm="https://127.0.0.1/token",service="registry.example"',
        },
      }),
    )

    const response = await call('/cr/docker/v2/auth?scope=repository:library/nginx:pull')

    expect(response.status).toBe(502)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('rejects a public token realm that is not allow-listed for the registry', async () => {
    const fetchMock = stubFetch(async () =>
      new Response('{}', {
        status: 401,
        headers: {
          'WWW-Authenticate': 'Bearer realm="https://evil.example/token",service="registry.example"',
        },
      }),
    )

    const response = await call(
      '/cr/docker/v2/auth?scope=repository:library/nginx:pull',
      { headers: { Authorization: 'Bearer caller-secret' } },
    )

    expect(response.status).toBe(502)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(readUrl(fetchMock.mock.calls[0][0])).toBe('https://registry-1.docker.io/v2/')
  })

  it('returns 502 when the registry auth probe times out', async () => {
    stubFetch(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const error = new Error('aborted')
            error.name = 'AbortError'
            reject(error)
          })
        }),
    )

    const response = await call(
      '/cr/docker/v2/auth?scope=repository:library/nginx:pull',
      {},
      { TIMEOUT_SECONDS: 1 },
    )
    expect(response.status).toBe(502)
  })

  it('never echoes the upstream URL in an invalid challenge response', async () => {
    stubFetch(async () =>
      new Response('{}', {
        status: 401,
        headers: { 'WWW-Authenticate': 'Bearer realm="https://user:pass@registry.example" service="x"' },
      }),
    )

    const response = await call('/cr/docker/v2/auth?scope=repository:library/nginx:pull')
    expect(response.status).toBe(502)
    expect(await response.text()).not.toContain('user:pass')
  })
})

describe('the request body buffer helper', () => {
  it('returns the assembled body for reads under the limit', async () => {
    const result = await readRequestBodyWithinLimit(
      new Request('https://proxy.example/upload', { method: 'POST', body: 'abc' }),
    )
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.body).not.toBeNull()
      expect(new TextDecoder().decode(result.body as Uint8Array)).toBe('abc')
    }
  })

  it('reads the URL from the request passed to fetch', async () => {
    const fetchMock = stubFetch(async () => new Response('ok', { status: 200 }))
    await call('/npm/react')
    const [input] = fetchMock.mock.calls[0]
    expect(readUrl(input)).toBe('https://registry.npmjs.org/react')
  })
})

describe('the site cookie and the shared cache', () => {
  it('does not let the Inkstone session cookie turn a browser download private', async () => {
    const stored = new Map<string, Response>()
    const cache = {
      async match(request: Request) {
        return stored.get(request.url)
      },
      async put(request: Request, response: Response) {
        stored.set(request.url, response.clone())
      },
    }
    vi.stubGlobal('caches', { default: cache })
    const fetchMock = stubFetch(async () =>
      new Response('package', { status: 200, headers: { 'Content-Type': 'application/json' } }),
    )
    const headers = { Cookie: 'inkstone_session=site-secret' }
    const first = await call('/npm/react', { headers })
    expect(first.status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(stored.size).toBe(1)
    const second = await call('/npm/react', { headers })
    expect(second.status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('does not answer a range request from the full cached response', async () => {
    const cache = {
      match: vi.fn(async () =>
        new Response('abcdef', { status: 200, headers: { 'Content-Length': '6' } }),
      ),
      put: vi.fn(async () => undefined),
    }
    vi.stubGlobal('caches', { default: cache })
    const fetchMock = stubFetch(async () =>
      new Response('abc', {
        status: 206,
        headers: { 'Content-Range': 'bytes 0-2/6', 'Content-Length': '3' },
      }),
    )

    const response = await call('/npm/react', { headers: { Range: 'bytes=0-2' } })
    expect(response.status).toBe(206)
    expect(await response.text()).toBe('abc')
    expect(cache.match).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(cache.put).not.toHaveBeenCalled()
  })

  it('registers the cache write with waitUntil when the caller supplies one', async () => {
    const cache = {
      match: vi.fn(async () => undefined),
      put: vi.fn(async () => undefined),
    }
    vi.stubGlobal('caches', { default: cache })
    stubFetch(async () =>
      new Response('package', { status: 200, headers: { 'Content-Type': 'application/json' } }),
    )
    const tasks: Promise<unknown>[] = []
    const waitUntil = vi.fn((task: Promise<unknown>) => {
      tasks.push(task)
    })

    const response = await handleXgetRequest(
      new Request('https://proxy.example/npm/react'),
      {},
      PROXY_BASE,
      waitUntil,
    )

    expect(response.status).toBe(200)
    expect(waitUntil).toHaveBeenCalledTimes(1)
    await Promise.all(tasks)
    expect(cache.put).toHaveBeenCalledTimes(1)
  })
})

describe('the Homebrew bottle registry path', () => {
  it('keeps Accept and retries with an anonymous token like the /cr/ghcr prefix', async () => {
    const calls: { url: string; accept: string | null; authorization: string | null }[] = []
    stubFetch(async (input, init) => {
      const url = readUrl(input)
      const headers = new Headers(init?.headers as Headers)
      calls.push({
        url,
        accept: headers.get('accept'),
        authorization: headers.get('authorization'),
      })
      if (url.startsWith('https://ghcr.io/token?')) {
        return new Response(JSON.stringify({ token: 'bottle-token' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (headers.get('authorization') === 'Bearer bottle-token') {
        return new Response('manifest', { status: 200 })
      }
      return new Response('{}', {
        status: 401,
        headers: { 'WWW-Authenticate': 'Bearer realm="https://ghcr.io/token",service="ghcr.io"' },
      })
    })

    const response = await call('/homebrew/bottles/v2/homebrew/core/git/manifests/2.39.0', {
      headers: { Accept: 'application/vnd.oci.image.manifest.v1+json' },
    })

    expect(response.status).toBe(200)
    expect(await response.text()).toBe('manifest')
    expect(calls[0]?.accept).toBe('application/vnd.oci.image.manifest.v1+json')
    expect(calls.some((entry) => entry.url.startsWith('https://ghcr.io/token?'))).toBe(true)
    expect(calls.some((entry) => entry.authorization === 'Bearer bottle-token')).toBe(true)
  })

  it('challenges through the bottle auth path when no token is issued', async () => {
    stubFetch(async (input) => {
      if (readUrl(input).startsWith('https://ghcr.io/token?')) return new Response('no', { status: 401 })
      return new Response('{}', {
        status: 401,
        headers: { 'WWW-Authenticate': 'Bearer realm="https://ghcr.io/token",service="ghcr.io"' },
      })
    })

    const response = await call('/homebrew/bottles/v2/homebrew/core/git/manifests/2.39.0')

    expect(response.status).toBe(401)
    expect(response.headers.get('www-authenticate')).toContain('/homebrew/bottles/v2/auth')
  })

  it('proxies the bottle auth path to the registry token service', async () => {
    let tokenUrl = ''
    stubFetch(async (input) => {
      const url = readUrl(input)
      if (url === 'https://ghcr.io/v2/') {
        return new Response('{}', {
          status: 401,
          headers: { 'WWW-Authenticate': 'Bearer realm="https://ghcr.io/token",service="ghcr.io"' },
        })
      }
      tokenUrl = url
      return new Response(JSON.stringify({ token: 'bottle-token' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })

    const response = await call('/homebrew/bottles/v2/auth?scope=repository:homebrew/core/git:pull')

    expect(response.status).toBe(200)
    expect(tokenUrl).toContain('service=ghcr.io')
    expect(tokenUrl).toContain('scope=repository%3Ahomebrew%2Fcore%2Fgit%3Apull')
  })
})

describe('the upstream content negotiation', () => {
  it('forwards the client Accept header on a cacheable GET', async () => {
    let sent: Headers | null = null
    stubFetch(async (_input, init) => {
      sent = new Headers(init?.headers as Headers)
      return new Response('package', { status: 200, headers: { 'Content-Type': 'application/json' } })
    })

    await call('/npm/react', { headers: { Accept: 'application/vnd.npm.install-v1+json' } })

    expect((sent as unknown as Headers).get('accept')).toBe('application/vnd.npm.install-v1+json')
  })

  it('uses a user agent crates.io accepts while other platforms keep the downloader agent', async () => {
    const agents: string[] = []
    stubFetch(async (_input, init) => {
      agents.push(new Headers(init?.headers as Headers).get('user-agent') ?? '')
      return new Response('ok', { status: 200 })
    })

    await call('/crates/serde')
    await call('/npm/react')

    expect(agents).toEqual(['Xget/1.0', 'Wget/1.21.3'])
  })

  it('wraps a streamed request body in FixedLengthStream so workerd keeps Content-Length', async () => {
    const size = 8 * 1024 * 1024 + 1
    const lengths: number[] = []
    vi.stubGlobal(
      'FixedLengthStream',
      class extends TransformStream<Uint8Array, Uint8Array> {
        constructor(length: number) {
          super()
          lengths.push(length)
        }
      },
    )
    let sent: Headers | null = null
    let received = 0
    stubFetch(async (_input, init) => {
      sent = new Headers(init?.headers as Headers)
      if (init?.body) {
        received = (await new Response(init.body as ReadableStream).arrayBuffer()).byteLength
      }
      return new Response('ok', { status: 200 })
    })

    const body = new Uint8Array(size)
    const response = await call('/gh/owner/repo/git-receive-pack', {
      method: 'POST',
      headers: {
        'Content-Length': String(size),
        'Content-Type': 'application/x-git-receive-pack-request',
      },
      body,
    })

    expect(response.status).toBe(200)
    expect(lengths).toEqual([size])
    expect(received).toBe(size)
    expect((sent as unknown as Headers).get('content-length')).toBeNull()
  })
})

describe('the Xget cache status header', () => {
  function stubCache(seed: Map<string, Response>): void {
    vi.stubGlobal('caches', {
      default: {
        match: async (request: Request) => seed.get(request.url)?.clone(),
        put: async (request: Request, response: Response) => {
          seed.set(request.url, response.clone())
        },
      },
    })
  }

  it('labels a cacheable response that had to reach the upstream as a miss', async () => {
    stubCache(new Map())
    stubFetch(async () => new Response('fresh', { status: 200 }))
    const response = await call('/npm/left-pad/-/left-pad-1.0.0.tgz')
    expect(response.headers.get('x-cache-status')).toBe('MISS')
  })

  it('labels a response served from the cache as a hit and skips the upstream', async () => {
    stubCache(
      new Map([
        [
          'https://registry.npmjs.org/left-pad/-/left-pad-1.0.0.tgz',
          new Response('cached', { status: 200 }),
        ],
      ]),
    )
    const fetchMock = stubFetch(async () => new Response('fresh', { status: 200 }))
    const response = await call('/npm/left-pad/-/left-pad-1.0.0.tgz')
    expect(response.headers.get('x-cache-status')).toBe('HIT')
    expect(await response.text()).toBe('cached')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('labels range, sensitive and non-read requests as bypass', async () => {
    stubCache(new Map())
    stubFetch(async () => new Response('fresh', { status: 200 }))
    const path = '/npm/left-pad/-/left-pad-1.0.0.tgz'
    expect((await call(path, { headers: { Range: 'bytes=0-1' } })).headers.get('x-cache-status')).toBe('BYPASS')
    expect((await call(path, { headers: { Authorization: 'Bearer secret' } })).headers.get('x-cache-status')).toBe('BYPASS')
    expect((await call(path, { method: 'POST' })).headers.get('x-cache-status')).toBe('BYPASS')
  })

  it('answers a HEAD cache hit with headers and an empty body', async () => {
    stubCache(
      new Map([
        [
          'https://registry.npmjs.org/left-pad/-/left-pad-1.0.0.tgz',
          new Response('cached', { status: 200, headers: { 'Content-Length': '6' } }),
        ],
      ]),
    )
    const fetchMock = stubFetch(async () => new Response('fresh', { status: 200 }))
    const response = await call('/npm/left-pad/-/left-pad-1.0.0.tgz', { method: 'HEAD' })
    expect(response.status).toBe(200)
    expect(response.headers.get('x-cache-status')).toBe('HIT')
    expect(response.headers.get('content-length')).toBe('6')
    expect(await response.text()).toBe('')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('partitions the cache key by the Accept header', async () => {
    const cache = new Map<string, Response>()
    stubCache(cache)
    let calls = 0
    const fetchMock = stubFetch(async () => {
      calls += 1
      return new Response(`variant-${calls}`, { status: 200 })
    })
    const path = '/npm/left-pad/-/left-pad-1.0.0.tgz'
    const first = await call(path, { headers: { Accept: 'application/json' } })
    expect(await first.text()).toBe('variant-1')
    const second = await call(path, { headers: { Accept: 'application/octet-stream' } })
    expect(await second.text()).toBe('variant-2')
    expect(cache.size).toBe(2)
    expect(calls).toBe(2)

    const third = await call(path, { headers: { Accept: 'application/json' } })
    expect(await third.text()).toBe('variant-1')
    expect(third.headers.get('x-cache-status')).toBe('HIT')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('bypasses the cache read for origin-bound PyPI rewrites', async () => {
    const cache = {
      match: vi.fn(async () => new Response('stale-cached-pypi', { status: 200 })),
      put: vi.fn(async () => undefined),
    }
    vi.stubGlobal('caches', { default: cache })
    const fetchMock = stubFetch(async () =>
      new Response('<a href="https://files.pythonhosted.org/packages/a.whl">a</a>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      }),
    )
    const response = await call('/pypi/simple/requests/')
    expect(response.status).toBe(200)
    expect(await response.text()).toContain(`${PROXY_BASE}/pypi/files/packages/a.whl`)
    expect(cache.match).not.toHaveBeenCalled()
    expect(cache.put).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('the Xget compressed rewrite path', () => {
  it('decompresses gzip text, rewrites links and drops stale validators', async () => {
    let acceptEncoding = ''
    const gzipStream = new Response('<a href="https://files.pythonhosted.org/packages/a.whl">a</a>').body
    const gzipBytes = new Uint8Array(
      await new Response(gzipStream!.pipeThrough(new CompressionStream('gzip'))).arrayBuffer(),
    )
    stubFetch(async (_input, init) => {
      acceptEncoding = new Headers(init?.headers).get('accept-encoding') ?? ''
      return new Response(gzipBytes, {
        status: 200,
        headers: {
          'Content-Type': 'text/html',
          'Content-Encoding': 'gzip',
          'Content-Length': String(gzipBytes.byteLength),
          ETag: '"stale"',
          'Last-Modified': 'Wed, 01 Jan 2025 00:00:00 GMT',
        },
      })
    })

    const response = await call('/pypi/simple/requests/')
    expect(acceptEncoding).toBe('identity')
    const text = await response.text()
    expect(text).toContain(`${PROXY_BASE}/pypi/files/packages/a.whl`)
    expect(response.headers.get('content-encoding')).toBeNull()
    expect(response.headers.get('etag')).toBeNull()
    expect(response.headers.get('last-modified')).toBeNull()
    expect(response.headers.get('content-length')).toBe(
      String(new TextEncoder().encode(text).byteLength),
    )
  })
})

  it('hides the platform index when the public index setting is disabled', async () => {
    const response = await call('/', { method: 'GET' }, { ROOT_INDEX_ENABLED: false })
    expect(response.status).toBe(404)
    expect(await response.text()).not.toContain('platformCount')
  })

  it('streams SSE responses through the AI proxy without document CSP rewriting', async () => {
    stubFetch(async () => new Response('data: hello\n\n', {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
    }))
    const response = await call('/ip/openai/v1/chat/completions', { method: 'POST', body: '{}' })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/event-stream')
    expect(response.headers.get('content-security-policy')).toBeNull()
    expect(await response.text()).toBe('data: hello\n\n')
  })

  it('puts the cache generation only in the cache key, not the upstream URL', () => {
    const resolved = resolveTarget(
      new URL('https://proxy.example/gh/a/b.zip'),
      '/gh/a/b.zip',
      createConfig().PLATFORMS,
      undefined,
      3,
    )
    if ('response' in resolved) throw new Error('expected a resolved target')
    expect(resolved.cacheTargetUrl).toContain('__xget_v=3')
    expect(resolved.targetUrl).toBe('https://github.com/a/b.zip')
  })
