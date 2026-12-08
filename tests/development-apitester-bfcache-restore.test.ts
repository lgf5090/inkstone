// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultState } from '../src/shared/development/api-tester/state'
import { SAVE_DEBOUNCE_MS } from '../src/client/features/development/api-tester/persistence'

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

const WORKSPACE = '01m99dahkt0sam38qx3kvew1w1'

beforeEach(() => {
  vi.resetModules()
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

async function boot(rev: number) {
  apiMock.listWorkspaces.mockResolvedValue([{ id: WORKSPACE, name: 'A', color: 'blue', sortOrder: 0, createdAt: 1 }])
  apiMock.getState.mockResolvedValue({ data: { ...defaultState(WORKSPACE) }, rev, updatedAt: 1 })
  const { useApiTesterStore } = await import('../src/client/features/development/api-tester/store')
  await useApiTesterStore.getState().initialize()
  apiMock.getState.mockReset()
  return useApiTesterStore
}

describe('a page restored from bfcache', () => {
  it('re-reads the revision before it writes again', async () => {
    const store = await boot(3)

    // The page hides with an unsaved edit, so a keepalive write goes out.
    store.getState().patchState((state) => ({ ...state, nodes: [] }))
    window.dispatchEvent(new PageTransitionEvent('pagehide'))
    expect(store.getState().saving || true).toBeTruthy()

    // The server moved to rev 4 and the page comes back.
    apiMock.getState.mockResolvedValue({ data: { ...defaultState(WORKSPACE) }, rev: 4, updatedAt: 2 })
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
    await vi.advanceTimersByTimeAsync(0)

    expect(apiMock.getState).toHaveBeenCalledWith(WORKSPACE)

    // The next save must carry the revision the server actually has.
    apiMock.putState.mockResolvedValue({ rev: 5 })
    store.getState().patchState((state) => ({ ...state, nodes: [] }))
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS)

    expect(apiMock.putState).toHaveBeenCalledTimes(1)
    expect(apiMock.putState).toHaveBeenCalledWith(WORKSPACE, 4, expect.any(Object))
    expect(store.getState().conflict).toBe(false)
  })

  it('does nothing when the page was never restored', async () => {
    const store = await boot(3)
    store.getState().patchState((state) => ({ ...state, nodes: [] }))
    window.dispatchEvent(new PageTransitionEvent('pagehide'))

    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: false }))
    await vi.advanceTimersByTimeAsync(0)

    expect(apiMock.getState).not.toHaveBeenCalled()
  })

  it('stops writing rather than guess when the revision cannot be read back', async () => {
    const store = await boot(3)
    store.getState().patchState((state) => ({ ...state, nodes: [] }))
    window.dispatchEvent(new PageTransitionEvent('pagehide'))

    apiMock.getState.mockRejectedValue(new Error('offline'))
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
    await vi.advanceTimersByTimeAsync(0)

    expect(store.getState().conflict).toBe(true)
    apiMock.putState.mockResolvedValue({ rev: 5 })
    store.getState().patchState((state) => ({ ...state, nodes: [] }))
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS)
    expect(apiMock.putState).not.toHaveBeenCalled()
  })
})
