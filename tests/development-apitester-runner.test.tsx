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

describe('the collection runner', () => {
  it('records a history entry and the last status for every request it runs', async () => {
    await mountAndRun(requestNode())

    expect(relayMock.executeRequest).toHaveBeenCalledTimes(1)
    expect(apiMock.appendHistory).toHaveBeenCalledTimes(1)
    const stored = useApiTesterStore.getState().state.nodes.find((node) => node.id === NODE_ID)
    expect(stored?.lastStatus).toBe(201)
    expect(useApiTesterStore.getState().state.history).toHaveLength(1)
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
