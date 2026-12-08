// @vitest-environment node
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultRequest, defaultState } from '../src/shared/development/api-tester/state'
import type { ScriptContext } from '../src/shared/development/api-tester/types'
import { initI18n } from '../src/client/lib/i18n'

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

type WorkerBehaviour = 'reply' | 'error' | 'silent'

const workerMock = vi.hoisted(() => ({
  behaviour: 'reply' as 'reply' | 'error' | 'silent',
  terminated: 0,
  created: 0,
  onmessage: null as ((event: MessageEvent<unknown>) => void) | null,
  onerror: null as ((event: { message: string }) => void) | null,
}))

class FakeWorker {
  constructor() {
    workerMock.created += 1
  }

  onmessage: ((event: MessageEvent<unknown>) => void) | null = null
  onerror: ((event: { message: string }) => void) | null = null

  postMessage(request: { id: number }): void {
    const behaviour = workerMock.behaviour
    if (behaviour === 'error') {
      queueMicrotask(() => this.onerror?.({ message: 'sandbox exploded' }))
      return
    }
    if (behaviour === 'silent') return
    queueMicrotask(() => {
      this.onmessage?.({
        data: {
          id: request.id,
          result: {
            variables: {},
            env: {},
            tests: [],
            logs: [],
            logsTruncated: false,
            envSetKeys: [],
            envUnsetKeys: [],
          },
        },
      } as MessageEvent<unknown>)
    })
  }

  terminate(): void {
    workerMock.terminated += 1
  }
}

function context(): ScriptContext {
  return {
    environment: { base: 'https://api.example.com' },
    variables: { base: 'https://api.example.com' },
    request: { method: 'GET', url: 'https://api.example.com', headers: [], params: [], body: '' },
    dynamic: { timestamp: 1, uuid: 'u', iso: '1970-01-01T00:00:00.000Z' },
  }
}

beforeAll(() => {
  initI18n()
})

beforeEach(() => {
  vi.stubGlobal('Worker', FakeWorker)
  workerMock.behaviour = 'reply'
  workerMock.created = 0
  workerMock.terminated = 0
  uiMock.toast.mockReset()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('script sandbox worker lifecycle', () => {
  it('answers with a result instead of rejecting when the worker errors', async () => {
    workerMock.behaviour = 'error'
    vi.resetModules()
    const { runPreScript } = await import('../src/client/features/development/api-tester/lib/script-sandbox')

    const result = await runPreScript('console.log(1)', context())

    expect(result.error).toContain('sandbox exploded')
    expect(result.logs).toEqual([])
    expect(result.envSetKeys).toEqual([])
  })

  it('throws the dead worker away so the next run gets a fresh one', async () => {
    workerMock.behaviour = 'error'
    vi.resetModules()
    const { runPreScript } = await import('../src/client/features/development/api-tester/lib/script-sandbox')
    await runPreScript('console.log(1)', context())
    expect(workerMock.terminated).toBe(1)

    workerMock.behaviour = 'reply'
    const second = await runPreScript('console.log(2)', context())

    expect(second.error).toBeUndefined()
    expect(workerMock.created).toBe(2)
  })

  it('answers with a result instead of rejecting when the worker never replies', async () => {
    vi.useFakeTimers()
    workerMock.behaviour = 'silent'
    vi.resetModules()
    const { runTests } = await import('../src/client/features/development/api-tester/lib/script-sandbox')

    const pending = runTests('pm.test("x", function () {})', context())
    await vi.advanceTimersByTimeAsync(3_100)
    const result = await pending

    expect(result.error).toContain('timed out')
    expect(result.results).toEqual([])
    expect(workerMock.terminated).toBe(1)
  })

  it('frees the worker on dispose so the WASM heap does not outlive the module', async () => {
    vi.resetModules()
    const { runPreScript, disposeScriptSandbox } = await import('../src/client/features/development/api-tester/lib/script-sandbox')
    await runPreScript('console.log(1)', context())

    disposeScriptSandbox()

    expect(workerMock.terminated).toBe(1)
  })
})

describe('a send whose pre-script cannot run', () => {
  it('clears the tab loading flag and leaves no controller behind', async () => {
    workerMock.behaviour = 'error'
    vi.resetModules()
    const { initI18n: freshInitI18n } = await import('../src/client/lib/i18n')
    freshInitI18n()
    const { useApiTesterStore } = await import('../src/client/features/development/api-tester/store')
    const { sendActiveRequest } = await import('../src/client/features/development/api-tester/send')

    const nodeId = '01m99dahkt0sam38qx3kvew1n1'
    useApiTesterStore.setState({
      activeWorkspaceId: '01m99dahkt0sam38qx3kvew1w1',
      loaded: true,
      loading: false,
      activeId: nodeId,
      openTabs: [nodeId],
      state: {
        ...defaultState('01m99dahkt0sam38qx3kvew1w1'),
        nodes: [{
          id: nodeId,
          type: 'request',
          kind: 'rest',
          name: 'pre-script probe',
          parentId: null,
          order: 1,
          tags: [],
          updatedAt: 1_700_000_000_000,
          preScript: 'console.log("never runs")',
          request: { ...defaultRequest(), url: 'https://api.example.com' },
        }],
      },
    })

    await sendActiveRequest()

    const snapshot = useApiTesterStore.getState()
    expect(snapshot.loadingTabs[nodeId]).toBeFalsy()
    expect(snapshot.results[nodeId]?.statusText).toBe('Pre-script Error')
    // The panel's own copy is localized, so the raw reason is asserted where the store keeps it.
    expect(snapshot.testResults[nodeId]?.error).toContain('sandbox exploded')
    expect(snapshot.testResults[nodeId]?.logs).toEqual([])
  })
})
