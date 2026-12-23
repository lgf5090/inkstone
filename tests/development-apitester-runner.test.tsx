// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultRequest } from '../src/shared/development/api-tester/state'
import type { CollectionNode } from '../src/shared/development/api-tester/types'
import { initI18n, t } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { cancelAllRequests } from '../src/client/features/development/api-tester/lib/inflight'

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

const relayMock = vi.hoisted(() => ({ executeRequest: vi.fn() }))

vi.mock('../src/client/features/development/api-tester/api', () => apiMock)
vi.mock('../src/client/features/development/api-tester/lib/relay-client', async () => {
  const actual = await vi.importActual<typeof import('../src/client/features/development/api-tester/lib/relay-client')>(
    '../src/client/features/development/api-tester/lib/relay-client',
  )
  return { ...actual, executeRequest: relayMock.executeRequest }
})

const { useApiTesterStore } = await import('../src/client/features/development/api-tester/store')
const { CollectionRunner } = await import('../src/client/features/development/api-tester/components/CollectionRunner')

const views: RenderedElement[] = []
const FOLDER_ID = '01m99dahkt0sam38qx3kvew1f1'
const NODE_ID = '01m99dahkt0sam38qx3kvew1n1'
const ENV_ID = '01m99dahkt0sam38qx3kvew1e1'

function requestNode(patch: Partial<CollectionNode> = {}): CollectionNode {
  return {
    id: NODE_ID,
    type: 'request',
    kind: 'rest',
    name: 'runner probe',
    parentId: FOLDER_ID,
    order: 1,
    tags: [],
    updatedAt: 0,
    request: { ...defaultRequest(), method: 'GET', url: 'https://api.example.com/runner' },
    ...patch,
  }
}

function seed(node: CollectionNode): void {
  useApiTesterStore.setState({
    loaded: true,
    loading: false,
    activeWorkspaceId: '01m99dahkt0sam38qx3kvew1w1',
    state: {
      version: 1,
      workspaceId: '01m99dahkt0sam38qx3kvew1w1',
      nodes: [
        { id: FOLDER_ID, type: 'folder', name: 'runner folder', parentId: null, order: 1, tags: [], updatedAt: 0 },
        node,
      ],
      environments: [],
      globalVariables: [],
      collectionVariables: [],
      tags: [],
      cookies: [],
      history: [],
      settings: { followRedirects: true, autoPrettify: true, timeoutMs: 5_000, splitDirection: 'vertical', sidebarCollapsed: false },
      activeEnvId: null,
    },
  })
}

async function mountAndRun(node: CollectionNode): Promise<void> {
  seed(node)
  const view = renderElement(
    <CollectionRunner open folder={{ id: FOLDER_ID, type: 'folder', name: 'runner folder', parentId: null, order: 1, tags: [], updatedAt: 0 }} onClose={() => undefined} />,
  )
  views.push(view)
  await act(async () => { await Promise.resolve() })
  const run = [...document.querySelectorAll('button')].find((button) => button.textContent?.includes(t('development.apitester.run_selected', { count: 1 })))
  if (!run) throw new Error('no run button')
  await act(async () => { run.click() })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)) })
}

beforeAll(async () => {
  await initI18n()
})

beforeEach(() => {
  apiMock.appendHistory.mockReset().mockResolvedValue({ ok: true })
  apiMock.exchangeOAuthToken.mockReset()
  relayMock.executeRequest.mockReset().mockResolvedValue({
    status: 201,
    statusText: 'Created',
    headers: [],
    contentType: 'text/plain',
    sizeBytes: 2,
    durationMs: 7,
    body: 'ok',
    redirected: false,
    url: 'https://api.example.com/runner',
    cookies: [],
  })
})

afterEach(() => {
  for (const view of views.splice(0)) view.unmount()
  cancelAllRequests()
  vi.restoreAllMocks()
})

function setField(label: string, value: string): void {
  // The modal renders through a portal, so fields live on `document`, not inside the mount container.
  const field = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[aria-label="${label}"]`)
  if (!field) throw new Error(`missing field ${label}`)
  const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set
  if (!setter) throw new Error('missing value setter')
  act(() => {
    setter.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function mountRunner(node: CollectionNode): Promise<HTMLElement> {
  seed(node)
  const view = renderElement(
    <CollectionRunner open folder={{ id: FOLDER_ID, type: 'folder', name: 'runner folder', parentId: null, order: 1, tags: [], updatedAt: 0 }} onClose={() => undefined} />,
  )
  views.push(view)
  await act(async () => { await Promise.resolve() })
  return view.container
}

async function clickRun(): Promise<void> {
  const run = [...document.querySelectorAll('button')].find((button) =>
    button.textContent?.includes(t('development.apitester.run_selected', { count: 1 })))
  if (!run) throw new Error('no run button')
  await act(async () => { run.click() })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)) })
}

describe('the collection runner', () => {
  it('runs the selection once per configured iteration', async () => {
    await mountRunner(requestNode())
    setField(t('development.apitester.runner_iterations'), '2')
    await clickRun()

    expect(relayMock.executeRequest).toHaveBeenCalledTimes(2)
    expect(apiMock.appendHistory).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain(t('development.apitester.runner_attempts', { count: 2 }))
  })

  it('feeds each CSV data row into the request as iteration variables', async () => {
    await mountRunner(requestNode({
      request: { ...defaultRequest(), method: 'GET', url: 'https://api.example.com/users/{{name}}' },
    }))
    setField(t('development.apitester.runner_data'), 'name\nAda\nGrace')

    await clickRun()

    // The mock replaces `executeRequest`, so the assertion is on the variables it was handed.
    const variables = relayMock.executeRequest.mock.calls.map(
      (call) => (call[1] as { variables: Array<{ key: string; value: string }> }).variables,
    )
    expect(variables).toHaveLength(2)
    expect(variables[0]).toContainEqual(expect.objectContaining({ key: 'name', value: 'Ada' }))
    expect(variables[1]).toContainEqual(expect.objectContaining({ key: 'name', value: 'Grace' }))
  })

  it('reports an invalid data file instead of running it', async () => {
    await mountRunner(requestNode())
    setField(t('development.apitester.runner_data'), '{"not":"an array"}')

    expect(document.body.textContent).toContain(t('development.apitester.runner_data_invalid_json'))
  })

  it('updates the last status once at the end without writing a history row per request', async () => {
    await mountAndRun(requestNode())

    expect(relayMock.executeRequest).toHaveBeenCalledTimes(1)
    expect(apiMock.appendHistory).not.toHaveBeenCalled()
    const stored = useApiTesterStore.getState().state.nodes.find((node) => node.id === NODE_ID)
    expect(stored?.lastStatus).toBe(201)
    expect(useApiTesterStore.getState().state.history).toHaveLength(0)
  })

  it('keeps environment writes from a script in memory for the next request and flushes them once', async () => {
    const secondId = '01m99dahkt0sam38qx3kvew1n2'
    const first = requestNode({ preScript: 'pm.environment.set("token", "t-123")' })
    seed(first)
    useApiTesterStore.setState((current) => ({
      ...current,
      state: {
        ...current.state,
        nodes: [
          ...current.state.nodes,
          requestNode({
            id: secondId,
            name: 'second probe',
            order: 2,
            tests: 'pm.test("saw token", () => pm.expect(pm.environment.get("token")).to.equal("t-123"))',
          }),
        ],
        activeEnvId: ENV_ID,
        environments: [{ id: ENV_ID, name: 'staging', variables: [{ id: 'v1', key: 'token', value: 'old', enabled: true }] }],
      },
    }))
    const view = renderElement(
      <CollectionRunner open folder={{ id: FOLDER_ID, type: 'folder', name: 'runner folder', parentId: null, order: 1, tags: [], updatedAt: 0 }} onClose={() => undefined} />,
    )
    views.push(view)
    await act(async () => { await Promise.resolve() })
    const run = [...document.querySelectorAll('button')].find((button) => button.textContent?.includes(t('development.apitester.run_selected', { count: 2 })))
    if (!run) throw new Error('no run button')
    await act(async () => { run.click() })
    for (let poll = 0; poll < 40; poll += 1) {
      if (useApiTesterStore.getState().state.environments[0]?.variables.find((variable) => variable.key === 'token')?.value === 't-123') break
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)) })
    }

    const env = useApiTesterStore.getState().state.environments[0]
    expect(env?.variables.find((variable) => variable.key === 'token')?.value).toBe('t-123')
    const secondVariables = relayMock.executeRequest.mock.calls[1]?.[1] as { variables: Array<{ key: string; value: string }> }
    expect(secondVariables.variables).toContainEqual(expect.objectContaining({ key: 'token', value: 't-123' }))
  })

  it('keeps collection and local variables in memory for later requests and only persists collection variables', async () => {
    const secondId = '01m99dahkt0sam38qx3kvew1n2'
    const first = requestNode({ preScript: 'pm.collectionVariables.set("tenant", "acme"); pm.variables.set("local", "v1")' })
    seed(first)
    useApiTesterStore.setState((current) => ({
      ...current,
      state: {
        ...current.state,
        collectionVariables: [{ id: 'c1', key: 'tenant', value: 'old', enabled: true }],
        nodes: [
          ...current.state.nodes,
          requestNode({
            id: secondId,
            name: 'second probe',
            order: 2,
            tests: 'pm.test("sees run scopes", () => { pm.expect(pm.collectionVariables.get("tenant")).to.equal("acme"); pm.expect(pm.variables.get("local")).to.equal("v1") })',
          }),
        ],
      },
    }))
    const view = renderElement(
      <CollectionRunner open folder={{ id: FOLDER_ID, type: 'folder', name: 'runner folder', parentId: null, order: 1, tags: [], updatedAt: 0 }} onClose={() => undefined} />,
    )
    views.push(view)
    await act(async () => { await Promise.resolve() })
    const run = [...document.querySelectorAll('button')].find((button) => button.textContent?.includes(t('development.apitester.run_selected', { count: 2 })))
    if (!run) throw new Error('no run button')
    await act(async () => { run.click() })
    for (let poll = 0; poll < 40; poll += 1) {
      if (useApiTesterStore.getState().state.collectionVariables.find((variable) => variable.key === 'tenant')?.value === 'acme') break
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)) })
    }

    expect(useApiTesterStore.getState().state.collectionVariables.find((variable) => variable.key === 'tenant')?.value).toBe('acme')
    const secondVariables = relayMock.executeRequest.mock.calls[1]?.[1] as { variables: Array<{ key: string; value: string }> }
    expect(secondVariables.variables).toContainEqual(expect.objectContaining({ key: 'local', value: 'v1' }))
    expect(useApiTesterStore.getState().state.globalVariables).toEqual([])
  })

  it('refreshes an expired OAuth token before the request leaves', async () => {
    apiMock.exchangeOAuthToken.mockResolvedValue({ accessToken: 'fresh', expiresIn: 3600, tokenType: 'Bearer' })
    const node = requestNode({
      request: {
        ...defaultRequest(),
        method: 'GET',
        url: 'https://api.example.com/runner',
        auth: {
          type: 'oauth2',
          token: '',
          username: '',
          password: '',
          keyName: '',
          keyValue: '',
          oauth2: {
            authUrl: '',
            tokenUrl: 'https://auth.example.com/token',
            clientId: 'id',
            clientSecret: 'secret',
            scope: '',
            accessToken: 'stale',
            refreshToken: 'refresh',
            expiresAt: 1,
          },
        },
      },
    })

    await mountAndRun(node)

    expect(apiMock.exchangeOAuthToken).toHaveBeenCalledTimes(1)
    const sent = relayMock.executeRequest.mock.calls[0]?.[0] as { auth: { oauth2?: { accessToken?: string } } }
    expect(sent.auth.oauth2?.accessToken).toBe('fresh')
  })

  it('retries a failing request up to the configured retries and stops on first failure when asked', async () => {
    const secondId = '01m99dahkt0sam38qx3kvew1n2'
    relayMock.executeRequest.mockReset().mockResolvedValue({
      status: 500, statusText: 'Server Error', headers: [], contentType: 'text/plain', sizeBytes: 0, durationMs: 3,
      body: '', redirected: false, url: 'https://api.example.com/runner', cookies: [],
    })
    seed(requestNode())
    useApiTesterStore.setState((current) => ({
      ...current,
      state: {
        ...current.state,
        nodes: [...current.state.nodes, requestNode({ id: secondId, name: 'second probe', order: 2 })],
      },
    }))
    const view = renderElement(
      <CollectionRunner open folder={{ id: FOLDER_ID, type: 'folder', name: 'runner folder', parentId: null, order: 1, tags: [], updatedAt: 0 }} onClose={() => undefined} />,
    )
    views.push(view)
    await act(async () => { await Promise.resolve() })
    setField(t('development.apitester.runner_retries'), '1')
    const stopBox = [...document.querySelectorAll<HTMLElement>('[role="checkbox"]')].find((node) => node.getAttribute('aria-label') === t('development.apitester.runner_stop_on_error'))
    if (!stopBox) throw new Error('no stop checkbox')
    act(() => { stopBox.click() })
    const run = [...document.querySelectorAll('button')].find((button) => button.textContent?.includes(t('development.apitester.run_selected', { count: 2 })))
    if (!run) throw new Error('no run button')
    await act(async () => { run.click() })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 900)) })

    // First request is tried twice (initial + 1 retry), then the run stops before the second request.
    expect(relayMock.executeRequest).toHaveBeenCalledTimes(2)
    const attempts = [...document.querySelectorAll('span')].map((node) => node.textContent ?? '').join(' ')
    expect(attempts).toContain(t('development.apitester.runner_attempts', { count: 2 }))
  })

  it('stops when every request is cancelled, the way a workspace switch cancels a tab', async () => {
    relayMock.executeRequest.mockImplementation(async () => {
      cancelAllRequests()
      return {
        status: 200, statusText: 'OK', headers: [], contentType: '', sizeBytes: 0, durationMs: 1,
        body: '', redirected: false, url: 'https://api.example.com/runner', cookies: [],
      }
    })

    await mountAndRun(requestNode())

    expect(apiMock.appendHistory).not.toHaveBeenCalled()
  })
})
