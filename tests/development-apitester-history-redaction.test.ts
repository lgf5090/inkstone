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
  // New entries are prepended, so the newest row is at the front.
  return history[0]!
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

  it('blanks credential query values and keeps the rest of the URL byte for byte', () => {
    useApiTesterStore.setState({ state: { ...useApiTesterStore.getState().state, history: [] } })
    const request: HttpRequestConfig = {
      ...credentialRequest(),
      url: 'https://api.example.com/users?api_key=url-key-secret&access_token=url-token-secret&page=2&q=hello%20world&monkey=banana#section',
      params: [
        { id: 'p1', key: 'page', value: '2', enabled: true },
        { id: 'p2', key: 'token', value: 'param-token-secret', enabled: true },
      ],
      formFields: [
        { id: 'f1', key: 'password', value: 'form-password-secret', enabled: true },
        { id: 'f2', key: 'name', value: 'Ada', enabled: true },
      ],
    }
    const entry = entryFor(request)

    expect(entry.url).toBe('https://api.example.com/users?api_key=••••&access_token=••••&page=2&q=hello%20world&monkey=banana#section')
    expect(entry.request.url).toBe(entry.url)
    expect(entry.request.params.find((param) => param.key === 'token')?.value).toBe('')
    expect(entry.request.params.find((param) => param.key === 'page')?.value).toBe('2')
    expect(entry.request.formFields.find((field) => field.key === 'password')?.value).toBe('')
    expect(entry.request.formFields.find((field) => field.key === 'name')?.value).toBe('Ada')
    const sent = JSON.stringify(apiMock.appendHistory.mock.calls.at(-1)?.[1])
    expect(sent).not.toContain('url-key-secret')
    expect(sent).not.toContain('url-token-secret')
    expect(sent).not.toContain('param-token-secret')
    expect(sent).not.toContain('form-password-secret')
    expect(request.url).toContain('url-key-secret')
  })

  it('blanks tokens an implicit-flow fragment carries and leaves plain fragments alone', () => {
    useApiTesterStore.setState({ state: { ...useApiTesterStore.getState().state, history: [] } })
    const withToken = entryFor({
      ...credentialRequest(),
      url: 'https://app.example.com/callback#access_token=fragment-secret&token_type=Bearer',
    })
    expect(withToken.url).toBe('https://app.example.com/callback#access_token=••••&token_type=Bearer')

    const plain = entryFor({ ...credentialRequest(), url: 'https://app.example.com/docs#section-1' })
    expect(plain.url).toBe('https://app.example.com/docs#section-1')
  })

  it('redacts custom credential headers without touching look-alike names', () => {
    useApiTesterStore.setState({ state: { ...useApiTesterStore.getState().state, history: [] } })
    const headers = [
      { key: 'X-Token', value: 'x-token-secret' },
      { key: 'X-Access-Token', value: 'x-access-token-secret' },
      { key: 'x-session-id', value: 'x-session-secret' },
      { key: 'X-CSRF-Token', value: 'csrf-secret' },
      { key: 'X-Amz-Security-Token', value: 'amz-secret' },
      { key: 'X-Amz-Signature', value: 'sig-secret' },
      { key: 'X-Request-Id', value: 'keep-request-id' },
      { key: 'X-Monkey', value: 'keep-monkey' },
      { key: 'X-Design', value: 'keep-design' },
      { key: 'X-Key', value: 'x-key-secret' },
    ].map((header, index) => ({ id: `h${index}`, key: header.key, value: header.value, enabled: true }))
    const entry = entryFor({ ...credentialRequest(), headers })

    for (const name of ['X-Token', 'X-Access-Token', 'x-session-id', 'X-CSRF-Token', 'X-Amz-Security-Token', 'X-Amz-Signature', 'X-Key']) {
      expect(entry.request.headers.find((header) => header.key === name)?.value, name).toBe('')
    }
    expect(entry.request.headers.find((header) => header.key === 'X-Request-Id')?.value).toBe('keep-request-id')
    expect(entry.request.headers.find((header) => header.key === 'X-Monkey')?.value).toBe('keep-monkey')
    expect(entry.request.headers.find((header) => header.key === 'X-Design')?.value).toBe('keep-design')
  })
})
