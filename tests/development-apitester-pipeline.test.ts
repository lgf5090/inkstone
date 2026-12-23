// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultRequest, defaultState } from '../src/shared/development/api-tester/state'
import type { CollectionNode, ResponseResult, ScriptContext } from '../src/shared/development/api-tester/types'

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
  sendProxy: vi.fn(),
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
}))

const uiMock = vi.hoisted(() => ({ toast: vi.fn() }))

const relayMock = vi.hoisted(() => ({ executeRequest: vi.fn() }))
const scriptMock = vi.hoisted(() => ({ runPreScript: vi.fn(), runTests: vi.fn() }))

vi.mock('../src/client/features/development/api-tester/api', () => apiMock)
vi.mock('../src/client/store/ui', () => ({ useUi: { getState: () => uiMock } }))
vi.mock('../src/client/features/development/api-tester/lib/script-sandbox', () => scriptMock)
vi.mock('../src/client/features/development/api-tester/lib/relay-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/client/features/development/api-tester/lib/relay-client')>()
  return { ...actual, executeRequest: relayMock.executeRequest }
})

const { useApiTesterStore } = await import('../src/client/features/development/api-tester/store')
const { runNodePipeline, sendActiveRequest } = await import('../src/client/features/development/api-tester/send')
const { RelayClientError } = await import('../src/client/features/development/api-tester/lib/relay-client')

const NODE_ID = '01m99dahkt0sam38qx3kvew1a1'
const WORKSPACE_ID = '01m99dahkt0sam38qx3kvew1w1'

function requestNode(patch: Partial<CollectionNode> = {}, requestPatch: Partial<ReturnType<typeof defaultRequest>> = {}): CollectionNode {
  return {
    id: NODE_ID,
    type: 'request',
    name: 'probe',
    parentId: null,
    order: 1,
    updatedAt: 0,
    tags: [],
    kind: 'rest',
    request: { ...defaultRequest(), url: 'https://api.example.com/users', ...requestPatch },
    ...patch,
  }
}

function okResponse(patch: Partial<ResponseResult> = {}): ResponseResult {
  return {
    status: 200,
    statusText: 'OK',
    headers: [],
    contentType: 'application/json',
    sizeBytes: 2,
    durationMs: 5,
    body: '{}',
    redirected: false,
    url: 'https://api.example.com/users',
    ...patch,
  }
}

function seedStore(node: CollectionNode): void {
  useApiTesterStore.setState({
    activeWorkspaceId: WORKSPACE_ID,
    state: { ...defaultState(WORKSPACE_ID), nodes: [node] },
    activeId: node.id,
    openTabs: [node.id],
    results: {},
    loadingTabs: {},
    testResults: {},
  })
}

beforeEach(() => {
  apiMock.appendHistory.mockReset().mockResolvedValue({ ok: true })
  apiMock.exchangeOAuthToken.mockReset()
  uiMock.toast.mockReset()
  relayMock.executeRequest.mockReset().mockResolvedValue(okResponse())
  scriptMock.runPreScript.mockReset()
  scriptMock.runTests.mockReset()
})

describe('node pipeline variable precedence', () => {
  it('gives a data-file row the same priority in {{var}}, pm.variables and pm.iterationData', async () => {
    seedStore(requestNode({ preScript: 'pm.variables.get("col")', tests: 'pm.test("x", () => {})' }))
    const captured: ScriptContext[] = []
    scriptMock.runPreScript.mockImplementation(async (_script: string, context: ScriptContext) => {
      captured.push(context)
      return { ...context, variables: context.variables, env: context.environment, logs: [], logsTruncated: false, envSetKeys: [], envUnsetKeys: [] }
    })
    scriptMock.runTests.mockImplementation(async (_script: string, context: ScriptContext) => {
      captured.push(context)
      return { results: [], env: context.environment, logs: [], logsTruncated: false, envSetKeys: [], envUnsetKeys: [] }
    })

    const outcome = await runNodePipeline(useApiTesterStore, useApiTesterStore.getState().state.nodes[0]!, {
      environment: { col: 'from-env', onlyEnv: 'e' },
      variables: [
        { key: 'col', value: 'from-data', enabled: true },
        { key: 'col', value: 'from-env', enabled: true },
        { key: 'onlyEnv', value: 'e', enabled: true },
      ],
      iterationData: { col: 'from-data' },
      signal: new AbortController().signal,
      settings: useApiTesterStore.getState().state.settings,
    })

    expect(outcome.kind).toBe('done')
    expect(captured).toHaveLength(2)
    for (const context of captured) {
      expect(context.environment.col).toBe('from-env')
      expect(context.variables.col).toBe('from-data')
      expect(context.variables.onlyEnv).toBe('e')
      expect(context.iterationData?.col).toBe('from-data')
    }
    const sentVariables = relayMock.executeRequest.mock.calls[0]?.[1]?.variables as Array<{ key: string; value: string }>
    expect(sentVariables.find((variable) => variable.key === 'col')?.value).toBe('from-data')
  })
})