// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultRequest } from '../src/shared/development/api-tester/state'
import type { HttpRequestConfig } from '../src/shared/development/api-tester/types'

const apiMock = vi.hoisted(() => ({
  listWorkspaces: vi.fn(),
  getState: vi.fn(),
  putState: vi.fn(),
  listHistory: vi.fn(),
  appendHistory: vi.fn(),
  clearHistory: vi.fn(),
  createWsTicket: vi.fn(),
  deleteWorkspace: vi.fn(),
  exchangeOAuthToken: vi.fn(),
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
}))

const uiMock = vi.hoisted(() => ({ toast: vi.fn() }))

vi.mock('../src/client/features/development/api-tester/api', () => apiMock)
vi.mock('../src/client/store/ui', () => ({ useUi: { getState: () => uiMock } }))

const { useApiTesterStore } = await import('../src/client/features/development/api-tester/store')
const { recordHistory } = await import('../src/client/features/development/api-tester/send')

beforeEach(() => {
  apiMock.appendHistory.mockReset().mockResolvedValue({ ok: true })
})

function credentialRequest(): HttpRequestConfig {
  return {
    ...defaultRequest(),
    method: 'POST',
    url: 'https://api.example.com/login',
    headers: [
      { id: 'h1', key: 'Authorization', value: 'Bearer header-secret', enabled: true },
      { id: 'h2', key: 'cookie', value: 'sid=cookie-secret', enabled: true },
      { id: 'h3', key: 'X-Api-Key', value: 'key-secret', enabled: true },
      { id: 'h4', key: 'X-Trace', value: 'keep-me', enabled: true },
    ],
    auth: {
      type: 'oauth2',
      token: 'bearer-secret',
      username: 'user',
      password: 'password-secret',
      keyName: 'X-Key',
      keyValue: 'apikey-secret',
      oauth2: {
        authUrl: 'https://auth.example.com/authorize',
        tokenUrl: 'https://auth.example.com/token',
        clientId: 'client-id',
        clientSecret: 'client-secret',
        scope: 'read',
        accessToken: 'access-secret',
        refreshToken: 'refresh-secret',
        tokenType: 'Bearer',
        expiresAt: 1_700_000_000_000,
      },
    },
  }
}

function entryFor(request: HttpRequestConfig) {
  recordHistory(
    { id: 'node', type: 'request', name: 'probe', tags: ['t1'], parentId: null, order: 1, updatedAt: 0 },
    request,
    { status: 200, statusText: 'OK', headers: [], contentType: '', sizeBytes: 0, durationMs: 1, body: '', redirected: false, url: request.url },
  )
  const history = useApiTesterStore.getState().state.history
  return history[history.length - 1]!
}

describe('history entries', () => {
  it('keeps the request shape but no credential value', () => {
    useApiTesterStore.setState({ state: { ...useApiTesterStore.getState().state, history: [] } })
    const entry = entryFor(credentialRequest())
    const stored = entry.request

    expect(stored.auth.type).toBe('oauth2')
    expect(stored.auth.token).toBe('')
    expect(stored.auth.password).toBe('')
    expect(stored.auth.keyValue).toBe('')
    expect(stored.auth.oauth2?.clientSecret).toBe('')
    expect(stored.auth.oauth2?.accessToken).toBe('')
    expect(stored.auth.oauth2?.refreshToken).toBeUndefined()
    expect(stored.headers.find((header) => header.key === 'Authorization')?.value).toBe('')
    expect(stored.headers.find((header) => header.key === 'cookie')?.value).toBe('')
    expect(stored.headers.find((header) => header.key === 'X-Api-Key')?.value).toBe('')
  })

  it('keeps everything that is not a credential', () => {
    useApiTesterStore.setState({ state: { ...useApiTesterStore.getState().state, history: [] } })
    const entry = entryFor(credentialRequest())
    const stored = entry.request

    expect(stored.url).toBe('https://api.example.com/login')
    expect(stored.method).toBe('POST')
    expect(stored.auth.username).toBe('user')
    expect(stored.auth.keyName).toBe('X-Key')
    expect(stored.auth.oauth2?.clientId).toBe('client-id')
    expect(stored.auth.oauth2?.tokenUrl).toBe('https://auth.example.com/token')
    expect(stored.auth.oauth2?.scope).toBe('read')
    expect(stored.auth.oauth2?.expiresAt).toBe(1_700_000_000_000)
    expect(stored.headers.find((header) => header.key === 'X-Trace')?.value).toBe('keep-me')
    expect(entry.tags).toEqual(['t1'])
  })

  it('never writes the secret to the server either', () => {
    useApiTesterStore.setState({ state: { ...useApiTesterStore.getState().state, history: [] } })
    apiMock.appendHistory.mockReset().mockResolvedValue({ ok: true })
    entryFor(credentialRequest())

    expect(apiMock.appendHistory).toHaveBeenCalledTimes(1)
    const sent = JSON.stringify(apiMock.appendHistory.mock.calls[0]?.[1])
    for (const secret of ['header-secret', 'cookie-secret', 'key-secret', 'bearer-secret', 'password-secret', 'apikey-secret', 'client-secret', 'access-secret', 'refresh-secret']) {
      expect(sent, `history carried ${secret}`).not.toContain(secret)
    }
  })

  it('leaves the live request untouched', () => {
    useApiTesterStore.setState({ state: { ...useApiTesterStore.getState().state, history: [] } })
    const request = credentialRequest()
    entryFor(request)

    expect(request.auth.token).toBe('bearer-secret')
    expect(request.auth.oauth2?.accessToken).toBe('access-secret')
    expect(request.headers.find((header) => header.key === 'Authorization')?.value).toBe('Bearer header-secret')
  })
})
