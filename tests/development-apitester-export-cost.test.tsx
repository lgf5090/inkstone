// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultRequest } from '../src/shared/development/api-tester/state'
import { initI18n } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { useApiTesterStore } from '../src/client/features/development/api-tester/store'

const apiMock = vi.hoisted(() => ({
  listWorkspaces: vi.fn(),
  getState: vi.fn(),
  putState: vi.fn(),
  listHistory: vi.fn(),
  appendHistory: vi.fn(),
  clearHistory: vi.fn(),
  createWsTicket: vi.fn(),
  deleteWorkspace: vi.fn(),
  listFiles: vi.fn(),
  fetchFileText: vi.fn(),
  uploadText: vi.fn(),
  deleteFile: vi.fn(),
  fileUrl: (id: string) => `/files/${id}`,
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
}))

vi.mock('../src/client/features/development/api-tester/api', () => apiMock)

const { ImportExportDialog } = await import('../src/client/features/development/api-tester/components/ImportExportDialog')

const views: RenderedElement[] = []

function seed(nodeCount: number): void {
  const nodes = Array.from({ length: nodeCount }, (_, index) => ({
    id: `node-${index}`,
    type: 'request' as const,
    kind: 'rest' as const,
    name: `Request ${index}`,
    parentId: null,
    order: index,
    tags: [],
    updatedAt: 0,
    request: { ...defaultRequest(), method: 'GET' as const, url: `https://api.example.com/${index}` },
  }))
  useApiTesterStore.setState({
    loaded: true,
    loading: false,
    activeWorkspaceId: 'ws-1',
    state: {
      version: 1,
      workspaceId: 'ws-1',
      history: [],
      nodes,
      environments: [],
      globalVariables: [],
      collectionVariables: [],
      tags: [],
      cookies: [],
      settings: { followRedirects: true, autoPrettify: true, timeoutMs: 30_000, splitDirection: 'vertical', sidebarCollapsed: false },
      activeEnvId: null,
    },
  })
}

beforeAll(async () => {
  await initI18n()
})

beforeEach(() => {
  const stringify = vi.spyOn(JSON, 'stringify')
  stringify.mockClear()
  apiMock.listFiles.mockReset().mockResolvedValue([])
})

afterEach(() => {
  for (const view of views.splice(0)) view.unmount()
  vi.restoreAllMocks()
})

describe('the export dialog', () => {
  it('builds no export payload while it is closed', async () => {
    seed(200)
    const view = renderElement(<ImportExportDialog open={false} onClose={() => undefined} />)
    views.push(view)
    await act(async () => { await Promise.resolve() })

    // Only the store's own bookkeeping may serialise; the workspace dump must not be built.
    const dumps = vi.mocked(JSON.stringify).mock.calls.filter((call) => call[2] === 2)
    expect(dumps).toHaveLength(0)
  })

  it('builds it once when it opens', async () => {
    seed(200)
    const view = renderElement(<ImportExportDialog open onClose={() => undefined} />)
    views.push(view)
    await act(async () => { await Promise.resolve() })

    const dumps = vi.mocked(JSON.stringify).mock.calls.filter((call) => call[2] === 2)
    expect(dumps.length).toBeGreaterThan(0)
    expect(dumps.length).toBeLessThanOrEqual(2)
  })
})
