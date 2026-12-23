// @vitest-environment node
/**
 * Bounds on what an OAuth authorization server can make this worker read.
 *
 * Every metadata, registration and token reply comes from an address some remote document named, so the
 * size ceiling is enforced while the stream is read rather than after it: a body that never ends pins the
 * event loop here if the reader has no ceiling, and this file's streams rely on exactly that.
 */
import { describe, expect, it, vi } from 'vitest'
import { ApiError } from '../src/worker/lib/errors'
import {
  discoverMcpOAuth,
  exchangeMcpOAuthCode,
  registerMcpOAuthClient,
  type McpOAuthClient,
  type McpOAuthEndpoints,
} from '../src/worker/assistant/mcp-oauth'

const ENDPOINTS: McpOAuthEndpoints = {
  issuer: 'https://auth.example.test',
  authorizationEndpoint: 'https://auth.example.test/authorize',
  tokenEndpoint: 'https://auth.example.test/token',
  registrationEndpoint: 'https://auth.example.test/register',
  scopes: ['mcp:tools'],
}
const CLIENT: McpOAuthClient = { clientId: 'client-1', clientSecret: '' }

/** A reply body that never ends, so a reader without a ceiling can only hang on it. */
function endlessReply(chunkBytes = 64 * 1024) {
  const state = { pulls: 0, cancelled: false }
  const chunk = new Uint8Array(chunkBytes).fill(0x78)
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      state.pulls += 1
      controller.enqueue(chunk)
    },
    cancel() {
      state.cancelled = true
    },
  })
  return { stream, state }
}

async function failureOf(work: Promise<unknown>): Promise<unknown> {
  return await work.then(() => null, (error: unknown) => error)
}

describe('bounded reads from an OAuth server', () => {
  it('stops reading oversized metadata at its ceiling instead of buffering the whole reply', async () => {
    const replies: ReturnType<typeof endlessReply>[] = []
    const fetchImpl = vi.fn(async () => {
      const reply = endlessReply()
      replies.push(reply)
      return new Response(reply.stream, { headers: { 'content-type': 'application/json' } })
    })
    const failure = await failureOf(discoverMcpOAuth(fetchImpl, 'https://mcp.example.test/mcp'))
    expect(failure).toBeInstanceOf(ApiError)
    expect((failure as ApiError).status).toBe(400)
    expect(replies.length, 'no metadata document was requested').toBeGreaterThan(0)
    for (const reply of replies) {
      expect(reply.state.pulls, 'a metadata reply was read past its ceiling').toBeLessThanOrEqual(4)
      expect(reply.state.cancelled, 'the oversized metadata stream was left open').toBe(true)
    }
  })

  it('answers a malformed authorization server as a refusal, not an internal error', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ authorization_servers: ['not a url'] }), {
      headers: { 'content-type': 'application/json' },
    }))
    const failure = await failureOf(discoverMcpOAuth(fetchImpl, 'https://mcp.example.test/mcp'))
    expect(failure).toBeInstanceOf(ApiError)
    expect((failure as ApiError).status).toBe(400)
    expect((failure as ApiError).message).toMatch(/not a URL/)
  })

  it('stops reading an oversized registration reply at its ceiling', async () => {
    const reply = endlessReply()
    const fetchImpl = vi.fn(async () => new Response(reply.stream, { status: 201, headers: { 'content-type': 'application/json' } }))
    const failure = await failureOf(registerMcpOAuthClient(fetchImpl, ENDPOINTS, 'http://localhost/callback', 'Inkstone', ''))
    expect(failure).toBeInstanceOf(ApiError)
    expect((failure as ApiError).status).toBe(400)
    expect(reply.state.pulls, 'the registration reply was read past its ceiling').toBeLessThanOrEqual(4)
    expect(reply.state.cancelled).toBe(true)
  })

  it('stops reading an oversized token reply at its ceiling', async () => {
    const reply = endlessReply()
    const fetchImpl = vi.fn(async () => new Response(reply.stream, { headers: { 'content-type': 'application/json' } }))
    const failure = await failureOf(exchangeMcpOAuthCode(fetchImpl, ENDPOINTS, CLIENT, {
      code: 'a-code',
      redirectUri: 'http://localhost/callback',
      verifier: 'a-verifier',
      resource: 'https://mcp.example.test/mcp',
    }))
    expect(failure).toBeInstanceOf(ApiError)
    expect((failure as ApiError).status).toBe(400)
    expect(reply.state.pulls, 'the token reply was read past its ceiling').toBeLessThanOrEqual(4)
    expect(reply.state.cancelled).toBe(true)
  })
})