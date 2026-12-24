import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Env } from '../src/worker/env'
import { pollGithubDeviceFlow, startGithubDeviceFlow } from '../src/worker/development/github/device-flow'

const env = { GITHUB_OAUTH_CLIENT_ID: ' client-123 ' } as unknown as Env

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('GitHub Device Flow', () => {
  it('starts with a minimal scope and clamps timing fields', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      device_code: 'device-abc',
      user_code: 'ABCD-1234',
      verification_uri: 'https://github.com/login/device',
      expires_in: 9999,
      interval: 1,
    }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const flow = await startGithubDeviceFlow(env)
    expect(flow).toEqual({
      deviceCode: 'device-abc',
      userCode: 'ABCD-1234',
      verificationUri: 'https://github.com/login/device',
      expiresIn: 1800,
      interval: 5,
    })
    const body = String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body)
    expect(body).toContain('client_id=client-123')
    expect(body).toContain('public_repo+gist+read%3Auser')
  })

  it('reports pending and slow_down without leaking a token', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'authorization_pending' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'slow_down' }), { status: 200 })))
    await expect(pollGithubDeviceFlow(env, 'device-abc')).resolves.toEqual({ pending: true })
    await expect(pollGithubDeviceFlow(env, 'device-abc')).resolves.toEqual({ pending: true, slowDown: true })
  })

  it('returns the access token once authorized', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ access_token: 'gho_token' }), { status: 200 })))
    await expect(pollGithubDeviceFlow(env, 'device-abc')).resolves.toEqual({ pending: false, token: 'gho_token' })
  })

  it('fails clearly when the client id is not configured', async () => {
    await expect(startGithubDeviceFlow({} as Env)).rejects.toMatchObject({ status: 503, code: 'github_oauth_not_configured' })
  })
})