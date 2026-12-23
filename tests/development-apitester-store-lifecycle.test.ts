// @vitest-environment node
// Lifecycle coverage for the pieces of the client store that only run at the edges: closing a tab,
// deleting a workspace, resolving a conflict in the reader's favour, and opening a state a newer
// client wrote.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultRequest, defaultState } from '../src/shared/development/api-tester/state'
import { SAVE_DEBOUNCE_MS } from '../src/client/features/development/api-tester/persistence'
import { API_TESTER_STATE_VERSION } from '../src/shared/development/api-tester/limits'
import type { ApiTesterState } from '../src/shared/development/api-tester/types'

const apiMock = vi.hoisted(() => ({
  listWorkspaces: vi.fn(),
  getState: vi.fn(),
  putState: vi.fn(),
  listHistory: vi.fn(),
  appendHistory: vi.fn(),
  clearHistory: vi.fn(),
  createWsTicket: vi.fn(),
  deleteWorkspace: vi.fn(),
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
}))

const wsMock = vi.hoisted(() => ({ closeWsSession: vi.fn(), closeAllWsSessions: vi.fn() }))
const uiMock = vi.hoisted(() => ({ toast: vi.fn() }))

vi.mock('../src/client/features/development/api-tester/api', () => apiMock)
vi.mock('../src/client/features/development/api-tester/ws-session', () => wsMock)
vi.mock('../src/client/store/ui', () => ({ useUi: { getState: () => uiMock } }))

const WORKSPACE_A = '01m99dahkt0sam38qx3kvew1w1'
const WORKSPACE_B = '01m99dahkt0sam38qx3kvew1w2'
const NODE_A = '01m99dahkt0sam38qx3kvew1n1'
const NODE_B = '01m99dahkt0sam38qx3kvew1n2'

const WORKSPACES = [
  { id: WORKSPACE_A, name: 'A', color: 'blue', sortOrder: 0, createdAt: 1 },
  { id: WORKSPACE_B, name: 'B', color: 'red', sortOrder: 1, createdAt: 2 },
]

type Store = typeof import('../src/client/features/development/api-tester/store')['useApiTesterStore']

async function freshRegistry(): Promise<Store> {
  vi.resetModules()
  const { useApiTesterStore } = await import('../src/client/features/development/api-tester/store')
  return useApiTesterStore
}

function stateWithNode(workspaceId: string, name: string): ApiTesterState {
  return {
    ...defaultState(workspaceId),
    nodes: [
      {
        id: NODE_A,
        type: 'request',
        kind: 'rest',
        name,
        parentId: null,
        order: 1,
        tags: [],
        updatedAt: 1_700_000_000_000,
        request: defaultRequest(),
      },
    ],
  }
}

function persistedData(state: ApiTesterState) {
  const { history: _history, workspaceId: _workspaceId, ...data } = state
  return data
}

async function initializeOnA(store: Store, data: Record<string, unknown> = persistedData(stateWithNode(WORKSPACE_A, 'from A'))): Promise<void> {
  apiMock.listWorkspaces.mockResolvedValue(WORKSPACES)
  apiMock.getState.mockResolvedValue({ data, rev: 5, updatedAt: 1 })
  await store.getState().initialize()
  apiMock.getState.mockReset()
}

beforeEach(() => {
  vi.useFakeTimers()
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value) },
    removeItem: (key: string) => { storage.delete(key) },
  })
  apiMock.listWorkspaces.mockReset()
  apiMock.getState.mockReset()
  apiMock.putState.mockReset()
  apiMock.deleteWorkspace.mockReset()
  apiMock.listHistory.mockReset().mockResolvedValue([])
  wsMock.closeWsSession.mockReset()
  wsMock.closeAllWsSessions.mockReset()
  uiMock.toast.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('API Tester tab lifecycle', () => {
  it('closes the socket a tab owned when that tab closes', async () => {
    const store = await freshRegistry()
    await initializeOnA(store)

    store.getState().closeTab(NODE_A)

    expect(wsMock.closeWsSession).toHaveBeenCalledWith(NODE_A)
    expect(store.getState().openTabs).toEqual([])
  })

  it('closes the other tabs and their sockets together', async () => {
    const store = await freshRegistry()
    await initializeOnA(store)
    store.getState().openTab(NODE_B)

    store.getState().closeOtherTabs(NODE_B)

    expect(store.getState().openTabs).toEqual([NODE_B])
    expect(store.getState().activeId).toBe(NODE_B)
    expect(wsMock.closeWsSession).toHaveBeenCalledWith(NODE_A)
    expect(wsMock.closeWsSession).not.toHaveBeenCalledWith(NODE_B)
  })

  it('restores the tab strip a workspace was left with', async () => {
    const a = stateWithNode(WORKSPACE_A, 'from A')
    a.nodes = [
      ...a.nodes,
      {
        id: NODE_B,
        type: 'request',
        kind: 'rest',
        name: 'Second',
        parentId: null,
        order: 2,
        tags: [],
        updatedAt: 1_700_000_000_000,
        request: defaultRequest(),
      },
    ]
    const store = await freshRegistry()
    await initializeOnA(store, persistedData(a))
    store.getState().openTab(NODE_B)
    store.getState().setActiveTab(NODE_A)

    // A reload is a fresh registry over the same localStorage, exactly what the app does.
    const reloaded = await freshRegistry()
    apiMock.listWorkspaces.mockResolvedValue(WORKSPACES)
    apiMock.getState.mockResolvedValue({ data: persistedData(a), rev: 5, updatedAt: 1 })
    await reloaded.getState().initialize()

    expect(reloaded.getState().openTabs).toEqual([NODE_A, NODE_B])
    expect(reloaded.getState().activeId).toBe(NODE_A)
  })
})

describe('API Tester workspace deletion', () => {
  it('flushes pending edits before deleting the active workspace, then stops writing to it', async () => {
    const store = await freshRegistry()
    await initializeOnA(store)
    apiMock.putState.mockResolvedValue({ rev: 6 })
    store.getState().patchState((state) => ({ ...state, nodes: [] }))

    apiMock.deleteWorkspace.mockResolvedValue([WORKSPACES[1]])
    apiMock.getState.mockResolvedValue({ data: persistedData(defaultState(WORKSPACE_B)), rev: 1, updatedAt: 2 })
    await store.getState().deleteWorkspace(WORKSPACE_A)

    expect(apiMock.putState).toHaveBeenCalledTimes(1)
    expect(apiMock.putState).toHaveBeenCalledWith(WORKSPACE_A, 5, expect.any(Object))
    expect(apiMock.putState.mock.invocationCallOrder[0]!)
      .toBeLessThan(apiMock.deleteWorkspace.mock.invocationCallOrder[0]!)
    expect(store.getState().activeWorkspaceId).toBe(WORKSPACE_B)

    // Nothing is left on a timer that would write into the row that just disappeared.
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS * 3)
    expect(apiMock.putState).toHaveBeenCalledTimes(1)
  })
})

describe('API Tester conflict resolution', () => {
  it('keeps the local copy by rebasing on the revision the server holds', async () => {
    const store = await freshRegistry()
    await initializeOnA(store)
    apiMock.getState.mockResolvedValue({
      data: persistedData(stateWithNode(WORKSPACE_A, 'from the other tab')),
      rev: 9,
      updatedAt: 3,
    })
    apiMock.putState.mockResolvedValue({ rev: 10 })
    store.setState({ conflict: true })

    await store.getState().keepLocalConflict()
    await store.getState().flush()

    expect(store.getState().conflict).toBe(false)
    expect(apiMock.putState).toHaveBeenCalledWith(WORKSPACE_A, 9, expect.any(Object))
    expect(apiMock.putState.mock.calls[0]?.[2]).toMatchObject({ nodes: [expect.objectContaining({ name: 'from A' })] })
  })

  it('falls back to an insert when the server row is gone', async () => {
    const store = await freshRegistry()
    await initializeOnA(store)
    const { ApiError } = await import('../src/client/lib/api')
    apiMock.getState.mockRejectedValue(new ApiError(404, 'not_found', 'missing'))
    apiMock.putState.mockResolvedValue({ rev: 1 })

    await store.getState().keepLocalConflict()
    await store.getState().flush()

    expect(apiMock.putState).toHaveBeenCalledWith(WORKSPACE_A, 0, expect.any(Object))
  })
})

describe('API Tester import replacement', () => {
  it('drops open tabs and results whose nodes the imported state does not contain', async () => {
    const store = await freshRegistry()
    await initializeOnA(store)
    store.getState().setResult(NODE_A, {
      status: 200,
      statusText: 'OK',
      headers: [],
      contentType: 'application/json',
      sizeBytes: 2,
      durationMs: 1,
      body: '{}',
      bodyB64: null,
      redirected: false,
      url: 'https://api.example.com/',
      cookies: [],
      timing: { totalMs: 1 },
    })
    expect(store.getState().openTabs).toEqual([NODE_A])

    const imported = defaultState(WORKSPACE_A)
    imported.nodes = [{
      id: 'imported-1',
      type: 'request',
      kind: 'rest',
      name: 'Imported',
      parentId: null,
      order: 1,
      tags: [],
      updatedAt: 1,
      request: defaultRequest(),
    }]
    store.getState().replaceState(imported)

    expect(store.getState().openTabs).toEqual([])
    expect(store.getState().activeId).toBeNull()
    expect(store.getState().results).toEqual({})
    expect(store.getState().state.nodes.map((node) => node.id)).toEqual(['imported-1'])
  })
})

describe('API Tester schema version guard', () => {  it('opens a state written by a newer client as read-only and never writes it back', async () => {
    const store = await freshRegistry()
    await initializeOnA(store, {
      ...persistedData(stateWithNode(WORKSPACE_A, 'from A')),
      version: API_TESTER_STATE_VERSION + 1,
    })

    expect(store.getState().readOnlyVersion).toBe(API_TESTER_STATE_VERSION + 1)

    store.getState().patchState((state) => ({ ...state, nodes: [] }))
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS * 3)

    expect(apiMock.putState).not.toHaveBeenCalled()
  })

  it('leaves a state at the current version writable', async () => {
    const store = await freshRegistry()
    await initializeOnA(store)

    expect(store.getState().readOnlyVersion).toBeNull()
  })
})

describe('API Tester response memory policy', () => {
  it('keeps only the most recent tab results while preserving the active tab', async () => {
    const store = await freshRegistry()
    store.setState({ activeId: 'r1', results: {} })
    for (let index = 1; index <= 7; index += 1) {
      store.getState().setResult(`r${index}`, { status: 200, statusText: 'OK', headers: [], contentType: '', sizeBytes: 0, durationMs: 1, body: '', redirected: false, url: 'https://example.com' })
    }

    expect(Object.keys(store.getState().results)).toEqual(['r1', 'r4', 'r5', 'r6', 'r7'])
  })
})
