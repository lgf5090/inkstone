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
const { cancelActiveRequest, runNodePipeline, sendActiveRequest } = await import('../src/client/features/development/api-tester/send')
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

function scriptBase(context: ScriptContext) {
  return {
    variables: context.variables,
    env: context.environment,
    globals: context.globals ?? {},
    collectionVariables: context.collectionVariables ?? {},
    logs: [],
    logsTruncated: false,
    envSetKeys: [],
    envUnsetKeys: [],
    globalSetKeys: [],
    globalUnsetKeys: [],
    collectionSetKeys: [],
    collectionUnsetKeys: [],
    variableSetKeys: [],
    variableUnsetKeys: [],
  }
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
      return scriptBase(context)
    })
    scriptMock.runTests.mockImplementation(async (_script: string, context: ScriptContext) => {
      captured.push(context)
      return { results: [], ...scriptBase(context) }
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

describe('pre-script param edits', () => {
  it('sends a query parameter a pre-script upserted and reflects it on the returned request', async () => {
    seedStore(requestNode({ preScript: 'pm.request.params.upsert({ key: "sig", value: "abc" })' }, { url: 'https://api.example.com/users?page=2' }))
    let seen: ScriptContext | undefined
    scriptMock.runPreScript.mockImplementation(async (_script: string, context: ScriptContext) => {
      seen = context
      return {
        ...scriptBase(context),
        params: [...context.request.params, { id: 'new1', key: 'sig', value: 'abc', enabled: true }],
      }
    })

    const outcome = await runNodePipeline(useApiTesterStore, useApiTesterStore.getState().state.nodes[0]!, {
      environment: {},
      variables: [],
      signal: new AbortController().signal,
      settings: useApiTesterStore.getState().state.settings,
    })

    expect(seen?.request.params.map((entry) => [entry.key, entry.value])).toEqual([['page', '2']])
    expect(outcome.kind).toBe('done')
    if (outcome.kind === 'done') {
      expect(outcome.request.url).toBe('https://api.example.com/users?page=2&sig=abc')
      expect(outcome.request.params.map((entry) => entry.key)).toEqual(['page', 'sig'])
    }
    expect(relayMock.executeRequest.mock.calls[0]?.[0]?.url).toBe('https://api.example.com/users?page=2&sig=abc')
  })

  it('leaves the URL byte for byte when the script only reads the params table', async () => {
    const url = 'https://api.example.com/users?page=2&q=hello%20world&flag'
    seedStore(requestNode({ preScript: 'pm.request.params.get("page")' }, { url }))
    scriptMock.runPreScript.mockImplementation(async (_script: string, context: ScriptContext) => ({
      ...scriptBase(context),
      params: context.request.params.map((entry) => ({ ...entry })),
    }))

    await runNodePipeline(useApiTesterStore, useApiTesterStore.getState().state.nodes[0]!, {
      environment: {},
      variables: [],
      signal: new AbortController().signal,
      settings: useApiTesterStore.getState().state.settings,
    })

    expect(relayMock.executeRequest.mock.calls[0]?.[0]?.url).toBe(url)
  })
})

describe('pre-script globals and request body edits', () => {
  it('applies pm.globals changes to the workspace globals and feeds them into the request', async () => {
    seedStore({ ...requestNode({ preScript: 'pm.globals.set("tenant", "acme")' }), })
    useApiTesterStore.setState((current) => ({
      ...current,
      state: {
        ...current.state,
        globalVariables: [
          { id: 'g1', key: 'stale', value: 'old', enabled: true },
          { id: 'g2', key: 'disabled', value: 'keep', enabled: false },
        ],
      },
    }))
    scriptMock.runPreScript.mockImplementation(async (_script: string, context: ScriptContext) => ({
      ...scriptBase(context),
      globals: { ...context.globals, tenant: 'acme' },
      env: context.environment,
      globalSetKeys: ['tenant'],
      globalUnsetKeys: ['stale'],
    }))

    const outcome = await runNodePipeline(useApiTesterStore, useApiTesterStore.getState().state.nodes[0]!, {
      environment: {},
      variables: [],
      signal: new AbortController().signal,
      settings: useApiTesterStore.getState().state.settings,
      iteration: 2,
      iterationCount: 5,
    })

    expect(outcome.kind).toBe('done')
    if (outcome.kind === 'done') expect(outcome.variables.find((variable) => variable.key === 'tenant')?.value).toBe('acme')
    const globals = useApiTesterStore.getState().state.globalVariables
    expect(globals.map((variable) => [variable.key, variable.value, variable.enabled])).toEqual([
      ['disabled', 'keep', false],
      ['tenant', 'acme', true],
    ])
    const seen = scriptMock.runPreScript.mock.calls[0]?.[1] as ScriptContext
    expect(seen.info).toEqual({ eventName: 'prerequest', iteration: 2, iterationCount: 5, requestName: 'probe', requestId: '01m99dahkt0sam38qx3kvew1a1' })
  })

  it('uses a body replaced by pm.request.body.update in the outgoing request', async () => {
    seedStore(requestNode({ preScript: 'pm.request.body.update("{\\"n":1}")' }, { method: 'POST', bodyType: 'json', body: '{"n":0}' }))
    scriptMock.runPreScript.mockImplementation(async (_script: string, context: ScriptContext) => ({
      ...scriptBase(context),
      env: context.environment,
      body: '{"n":1}',
    }))

    const outcome = await runNodePipeline(useApiTesterStore, useApiTesterStore.getState().state.nodes[0]!, {
      environment: {},
      variables: [],
      signal: new AbortController().signal,
      settings: useApiTesterStore.getState().state.settings,
    })

    expect(outcome.kind).toBe('done')
    if (outcome.kind === 'done') expect(outcome.request.body).toBe('{"n":1}')
    expect(relayMock.executeRequest.mock.calls[0]?.[0]?.body).toBe('{"n":1}')
  })
})

describe('sendActiveRequest cancellation and error mapping', () => {
  it('leaves the tab without a result, status or history row when the reader cancels', async () => {
    seedStore(requestNode())
    relayMock.executeRequest.mockImplementation((_config: unknown, options: { signal?: AbortSignal }) => new Promise<ResponseResult>((_resolve, reject) => {
      const cancel = () => reject(new RelayClientError('cancelled', 'The request was cancelled'))
      if (options.signal?.aborted) cancel()
      else options.signal?.addEventListener('abort', cancel)
    }))

    const pending = sendActiveRequest()
    cancelActiveRequest(NODE_ID)
    await pending

    const state = useApiTesterStore.getState()
    expect(state.results[NODE_ID]).toBeUndefined()
    expect(state.loadingTabs[NODE_ID]).toBeUndefined()
    expect(state.state.nodes[0]?.lastStatus).toBeUndefined()
    expect(state.state.history).toHaveLength(0)
    expect(apiMock.appendHistory).not.toHaveBeenCalled()
  })

  it('reports a relay refusal with its own message rather than calling it cancelled', async () => {
    seedStore(requestNode())
    relayMock.executeRequest.mockRejectedValue(new RelayClientError('url_protocol', 'The request URL must start with http:// or https://'))

    await sendActiveRequest()

    const result = useApiTesterStore.getState().results[NODE_ID]
    expect(result?.status).toBe(0)
    expect(result?.error).toBe('development.apitester.url_protocol')
    expect(result?.error).not.toBe('development.apitester.request_cancelled')
  })

  it('keeps the message of an unmapped relay error code instead of mislabelling it', async () => {
    seedStore(requestNode())
    relayMock.executeRequest.mockRejectedValue(new RelayClientError('mystery' as never, 'Something unexpected'))

    await sendActiveRequest()

    expect(useApiTesterStore.getState().results[NODE_ID]?.error).toBe('Something unexpected')
  })
})