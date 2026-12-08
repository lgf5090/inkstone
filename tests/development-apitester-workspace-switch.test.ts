// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultRequest, defaultState } from '../src/shared/development/api-tester/state'
import { SAVE_DEBOUNCE_MS } from '../src/client/features/development/api-tester/persistence'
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

const uiMock = vi.hoisted(() => ({ toast: vi.fn() }))

vi.mock('../src/client/features/development/api-tester/api', () => apiMock)
vi.mock('../src/client/store/ui', () => ({ useUi: { getState: () => uiMock } }))

const WORKSPACE_A = '01m99dahkt0sam38qx3kvew1w1'
const WORKSPACE_B = '01m99dahkt0sam38qx3kvew1w2'

type Store = typeof import('../src/client/features/development/api-tester/store')['useApiTesterStore']
type ApiErrorClass = typeof import('../src/client/lib/api')['ApiError']

/**
 * The store keeps its saver, load sequence and initialization promise at module scope, so each test
 * needs a fresh registry — and `ApiError` has to come from that same registry, or the store's
 * `instanceof` check sees a different class than the one the test throws.
 */
async function freshRegistry(): Promise<{ store: Store; ApiError: ApiErrorClass }> {
  vi.resetModules()
  const [{ useApiTesterStore }, { ApiError }] = await Promise.all([
    import('../src/client/features/development/api-tester/store'),
    import('../src/client/lib/api'),
  ])
  return { store: useApiTesterStore, ApiError }
}

function stateWithNode(workspaceId: string, name: string): ApiTesterState {
  const base = defaultState(workspaceId)
  return {
    ...base,
    nodes: [
      {
        id: '01m99dahkt0sam38qx3kvew1n1',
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

const WORKSPACES = [
  { id: WORKSPACE_A, name: 'A', color: 'blue', sortOrder: 0, createdAt: 1 },
  { id: WORKSPACE_B, name: 'B', color: 'red', sortOrder: 1, createdAt: 2 },
]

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
  apiMock.listHistory.mockReset().mockResolvedValue([])
  uiMock.toast.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function initializeOnA(store: Store): Promise<void> {
  apiMock.listWorkspaces.mockResolvedValue(WORKSPACES)
  apiMock.getState.mockResolvedValue({ data: persistedData(stateWithNode(WORKSPACE_A, 'from A')), rev: 5, updatedAt: 1 })
  await store.getState().initialize()
  apiMock.getState.mockReset()
}

describe('API Tester workspace switching', () => {
  it('commits the workspace id together with the state it loaded', async () => {
    const { store, ApiError } = await freshRegistry()
    await initializeOnA(store)
    apiMock.getState.mockResolvedValue({ data: persistedData(stateWithNode(WORKSPACE_B, 'from B')), rev: 9, updatedAt: 2 })

    await store.getState().switchWorkspace(WORKSPACE_B)

    const snapshot = store.getState()
    expect(snapshot.activeWorkspaceId).toBe(WORKSPACE_B)
    expect(snapshot.state.workspaceId).toBe(WORKSPACE_B)
    expect(snapshot.state.nodes[0]?.name).toBe('from B')
  })

  it('leaves the reader on the previous workspace when the new one fails to load', async () => {
    const { store, ApiError } = await freshRegistry()
    await initializeOnA(store)
    apiMock.getState.mockRejectedValue(new ApiError(500, 'internal', 'boom'))

    await store.getState().switchWorkspace(WORKSPACE_B)

    const snapshot = store.getState()
    expect(snapshot.activeWorkspaceId).toBe(WORKSPACE_A)
    expect(snapshot.state.workspaceId).toBe(WORKSPACE_A)
    expect(snapshot.state.nodes[0]?.name).toBe('from A')
    expect(snapshot.loadError).toBeNull()
    expect(snapshot.loading).toBe(false)
    expect(uiMock.toast).toHaveBeenCalledTimes(1)
  })

  it('never writes one workspace state under another workspace id after a failed switch', async () => {
    const { store, ApiError } = await freshRegistry()
    await initializeOnA(store)
    apiMock.getState.mockRejectedValue(new ApiError(500, 'internal', 'boom'))
    await store.getState().switchWorkspace(WORKSPACE_B)

    apiMock.putState.mockResolvedValue({ rev: 6 })
    store.getState().patchState((state) => ({ ...state, nodes: [] }))
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS)

    expect(apiMock.putState).toHaveBeenCalledTimes(1)
    expect(apiMock.putState).toHaveBeenCalledWith(WORKSPACE_A, 5, expect.any(Object))
  })

  it('adopts a brand new workspace as empty when the server has no row yet', async () => {
    const { store, ApiError } = await freshRegistry()
    await initializeOnA(store)
    apiMock.getState.mockRejectedValue(new ApiError(404, 'not_found', 'missing'))

    await store.getState().switchWorkspace(WORKSPACE_B)

    const snapshot = store.getState()
    expect(snapshot.activeWorkspaceId).toBe(WORKSPACE_B)
    expect(snapshot.state.workspaceId).toBe(WORKSPACE_B)
    expect(snapshot.state.nodes).toEqual([])
  })

  it('shows the full-screen load error only when nothing is loaded yet', async () => {
    const { store, ApiError } = await freshRegistry()
    apiMock.listWorkspaces.mockResolvedValue(WORKSPACES)
    apiMock.getState.mockRejectedValue(new ApiError(500, 'internal', 'boom'))

    await store.getState().initialize()

    const snapshot = store.getState()
    expect(snapshot.loadError).toBe('boom')
    expect(snapshot.loaded).toBe(true)
    expect(uiMock.toast).not.toHaveBeenCalled()
  })
})

describe('StateSaver workspace guard', () => {
  it('stops saving rather than write a state that belongs to another workspace', async () => {
    vi.resetModules()
    const { StateSaver } = await import('../src/client/features/development/api-tester/persistence')
    const errors: string[] = []
    const saver = new StateSaver({
      read: () => ({ state: stateWithNode(WORKSPACE_A, 'from A'), workspaceId: WORKSPACE_B }),
      onSaving: () => {},
      onSaved: () => {},
      onConflict: () => {},
      onError: (message) => errors.push(message),
    })
    saver.setRev(0)
    apiMock.putState.mockResolvedValue({ rev: 1 })

    saver.markDirty()
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS)

    expect(apiMock.putState).not.toHaveBeenCalled()
    expect(errors).toHaveLength(1)
  })
})
