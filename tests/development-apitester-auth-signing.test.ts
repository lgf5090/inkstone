// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { normalizeRequest } from '../src/shared/development/api-tester/state'
import {
  buildDigestAuthorization,
  parseDigestChallenge,
  signAwsV4,
  signJwt,
} from '../src/client/features/development/api-tester/lib/auth-signing'

const proxy = vi.fn()
const streamProxy = vi.fn()
vi.mock('../src/client/features/development/api-tester/api', () => ({
  sendProxy: (...args: unknown[]) => proxy(...args),
  sendProxyStream: (...args: unknown[]) => streamProxy(...args),
}))

import { executeRequest } from '../src/client/features/development/api-tester/lib/relay-client'

function baseConfig(auth: Record<string, unknown>) {
  return normalizeRequest({
    method: 'GET',
    url: 'https://example.com/items?b=2&a=1',
    auth: { type: 'none', ...auth },
  })
}

function proxyResponse(overrides: Record<string, unknown> = {}) {
  return {
    status: 200,
    statusText: 'OK',
    headers: [],
    contentType: 'application/json',
    sizeBytes: 2,
    durationMs: 5,
    body: '{}',
    bodyB64: null,
    redirected: false,
    url: 'https://example.com/items?b=2&a=1',
    cookies: [],
    timing: { totalMs: 5 },
    ...overrides,
  }
}

afterEach(() => {
  proxy.mockReset()
  streamProxy.mockReset()
})

describe('JWT bearer signing', () => {
  it('produces a verifiable HS256 token with standard claims', async () => {
    const token = await signJwt({
      algorithm: 'HS256',
      secret: 'top-secret',
      issuer: 'inkstone',
      audience: 'api',
      subject: 'user-1',
      expiresInSec: 60,
    }, 1_700_000_000_000)
    const [header, payload, signature] = token.split('.')
    expect(JSON.parse(Buffer.from(header!, 'base64url').toString())).toEqual({ alg: 'HS256', typ: 'JWT' })
    expect(JSON.parse(Buffer.from(payload!, 'base64url').toString())).toEqual({
      iat: 1_700_000_000,
      exp: 1_700_000_060,
      iss: 'inkstone',
      aud: 'api',
      sub: 'user-1',
    })
    const { createHmac } = await import('node:crypto')
    const expected = createHmac('sha256', 'top-secret').update(`${header}.${payload}`).digest('base64url')
    expect(signature).toBe(expected)
  })

  it('adds Authorization from resolved JWT config and rejects missing secret', async () => {
    proxy.mockResolvedValue(proxyResponse())
    const config = baseConfig({ type: 'jwt', jwt: { algorithm: 'HS384', secret: '{{secret}}', expiresInSec: 0 } })
    await executeRequest(config, {
      variables: [{ key: 'secret', value: 's3cr3t' }],
      followRedirects: true,
      timeoutMs: 1000,
      kind: 'rest',
    })
    const sent = proxy.mock.calls[0]?.[0] as { headers: Array<{ key: string; value: string }> }
    expect(sent.headers.find((header) => header.key === 'Authorization')?.value).toMatch(/^Bearer [^.]+\.eyJpYXQi/)
    await expect(executeRequest(baseConfig({ type: 'jwt' }), {
      variables: [], followRedirects: true, timeoutMs: 1000, kind: 'rest',
    })).rejects.toMatchObject({ code: 'auth_config' })
  })
})

describe('AWS Signature v4', () => {
  it('matches the AWS SigV4 test-vector style canonical signature', async () => {
    const now = Date.UTC(2024, 0, 2, 3, 4, 5)
    const headers = await signAwsV4(
      { method: 'GET', url: 'https://examplebucket.s3.amazonaws.com/test.txt?b=2&a=1', headers: [{ key: 'Range', value: 'bytes=0-9' }], body: null },
      { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY', region: 'us-east-1', service: 's3', sessionToken: '' },
      now,
    )
    const authorization = headers.find((header) => header.key === 'Authorization')?.value ?? ''
    expect(authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/20240102\/us-east-1\/s3\/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/)
    expect(headers.find((header) => header.key === 'x-amz-date')?.value).toBe('20240102T030405Z')
    expect(headers.find((header) => header.key === 'x-amz-content-sha256')?.value).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  })

  it('adds the session token header and rejects missing credentials', async () => {
    const headers = await signAwsV4(
      { method: 'POST', url: 'https://api.example.com/', headers: [], body: '{"a":1}' },
      { accessKeyId: 'AK', secretAccessKey: 'SK', region: 'eu-west-1', service: 'execute-api', sessionToken: 'TOKEN' },
      0,
    )
    expect(headers.find((header) => header.key === 'x-amz-security-token')?.value).toBe('TOKEN')
    await expect(executeRequest(baseConfig({ type: 'aws-sigv4' }), {
      variables: [], followRedirects: true, timeoutMs: 1000, kind: 'rest',
    })).rejects.toMatchObject({ code: 'auth_config' })
  })
})

describe('HTTP Digest authentication', () => {
  it('builds the RFC 2617 MD5 response and parses quoted challenges', async () => {
    const challenge = parseDigestChallenge('Digest realm="testrealm@host.com", qop="auth,auth-int", nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093", opaque="5ccc069c403ebaf9f0171e9517f40e41"')
    expect(challenge).toMatchObject({ realm: 'testrealm@host.com', nonce: 'dcd98b7102dd2f0e8b11d0f600bfb0c093' })
    const header = await buildDigestAuthorization({
      challenge: challenge!,
      username: 'Mufasa',
      password: 'Circle Of Life',
      method: 'GET',
      uri: '/dir/index.html',
      cnonce: '0a4f113b',
      nonceCount: 1,
    })
    expect(header).toContain('response="6629fae49393a05397450978507c4ef1"')
    expect(header).toContain('qop=auth')
    expect(header).toContain('nc=00000001')
  })

  it('retries a 401 Digest challenge with an Authorization header', async () => {
    proxy
      .mockResolvedValueOnce(proxyResponse({ status: 401, headers: [{ key: 'WWW-Authenticate', value: 'Digest realm="r", nonce="n", qop="auth"' }] }))
      .mockResolvedValueOnce(proxyResponse({ status: 200 }))
    const config = baseConfig({ type: 'digest', digest: { username: 'alice', password: 'pw', algorithm: 'MD5' } })
    const result = await executeRequest(config, {
      variables: [], followRedirects: true, timeoutMs: 1000, kind: 'rest',
    })
    expect(result.status).toBe(200)
    expect(proxy).toHaveBeenCalledTimes(2)
    const firstHeaders = (proxy.mock.calls[0]?.[0] as { headers: Array<{ key: string }> }).headers
    expect(firstHeaders.some((header) => header.key.toLowerCase() === 'authorization')).toBe(false)
    const secondHeaders = (proxy.mock.calls[1]?.[0] as { headers: Array<{ key: string; value: string }> }).headers
    expect(secondHeaders.find((header) => header.key === 'Authorization')?.value).toMatch(/^Digest username="alice"/)
  })

  it('streams the signed Digest retry while keeping the challenge probe on the plain relay', async () => {
    proxy.mockResolvedValueOnce(proxyResponse({
      status: 401,
      headers: [{ key: 'WWW-Authenticate', value: 'Digest realm="r", nonce="n", qop="auth"' }],
    }))
    streamProxy.mockImplementationOnce(async (_payload: unknown, onPartial: (partial: unknown) => void) => {
      const streamed = proxyResponse({ status: 200, contentType: 'text/event-stream', body: 'data: x\n\n' })
      onPartial(streamed)
      return streamed
    })
    const partials: string[] = []
    const config = {
      ...baseConfig({
        type: 'digest',
        digest: { username: 'alice', password: 'pw', algorithm: 'MD5' },
      }),
      stream: true,
    }
    const result = await executeRequest(config, {
      variables: [],
      followRedirects: true,
      timeoutMs: 1000,
      kind: 'rest',
      onStream: (partial) => partials.push(partial.body),
    })
    expect(result.body).toBe('data: x\n\n')
    expect(partials).toEqual(['data: x\n\n'])
    expect(proxy).toHaveBeenCalledTimes(1)
    expect(streamProxy).toHaveBeenCalledTimes(1)
    const firstPayload = proxy.mock.calls[0]?.[0] as { headers: Array<{ key: string; value: string }> }
    expect(firstPayload.headers.find((header) => header.key.toLowerCase() === 'accept')?.value).toBe('text/event-stream')
    const secondPayload = streamProxy.mock.calls[0]?.[0] as { headers: Array<{ key: string; value: string }> }
    expect(secondPayload.headers.find((header) => header.key === 'Authorization')?.value).toMatch(/^Digest username="alice"/)
    expect(secondPayload.headers.find((header) => header.key.toLowerCase() === 'accept')?.value).toBe('text/event-stream')
  })

  it('supports SHA-256 challenges', async () => {
    const challenge = parseDigestChallenge('Digest realm="r", nonce="abc", algorithm=SHA-256, qop="auth"')
    const header = await buildDigestAuthorization({
      challenge: challenge!,
      username: 'alice',
      password: 'pw',
      method: 'GET',
      uri: '/x',
      cnonce: 'c',
    })
    expect(header).toContain('algorithm=SHA-256')
    expect(header).toMatch(/response="[0-9a-f]{64}"/)
  })
})