// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { defaultRequest } from '../src/shared/development/api-tester/state'
import type { CollectionNode, TagNode } from '../src/shared/development/api-tester/types'
import { CollectionsPanel } from '../src/client/features/development/api-tester/components/CollectionsPanel'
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
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
}))

vi.mock('../src/client/features/development/api-tester/api', () => apiMock)

const views: RenderedElement[] = []

function folder(id: string, name: string, parentId: string | null, order: number): CollectionNode {
  return { id, type: 'folder', name, parentId, order, tags: [], updatedAt: 0 }
}

function request(id: string, name: string, parentId: string | null, order: number): CollectionNode {
  return {
    id,
    type: 'request',
    kind: 'rest',
    name,
    parentId,
    order,
    tags: [],
    updatedAt: 0,
    request: { ...defaultRequest(), method: 'GET', url: `https://api.example.com/${id}` },
  }
}

const NODES: CollectionNode[] = [
  folder('folder-products', 'Products', null, 1),
  request('req-list', 'List users', 'folder-products', 1),
  request('req-health', 'Health', null, 2),
]

const TAGS: TagNode[] = [
  { id: 'tag-backend', name: 'Backend', parentId: null, color: 'blue', sortOrder: 0, createdAt: 0 },
  { id: 'tag-auth', name: 'Auth', parentId: 'tag-backend', color: 'emerald', sortOrder: 1, createdAt: 0 },
]

beforeAll(async () => {
  await initI18n()
})

afterEach(() => {
  for (const view of views.splice(0)) view.unmount()
  vi.restoreAllMocks()
})

function mount(): HTMLElement {
  useApiTesterStore.setState({
    loaded: true,
    loading: false,
    activeWorkspaceId: 'ws-1',
    state: {
      version: 1,
      workspaceId: '01m99dahkt0sam38qx3kvew1w1',
      history: [],
      nodes: NODES,
      environments: [],
      globalVariables: [],
      collectionVariables: [],
      tags: TAGS,
      cookies: [],
      settings: { followRedirects: true, autoPrettify: true, timeoutMs: 30_000, splitDirection: 'vertical', sidebarCollapsed: false },
      activeEnvId: null,
    },
  })
  const view = renderElement(<CollectionsPanel compact={false} onOpenTagManager={() => undefined} onRunCollection={() => undefined} onRequestClose={() => undefined} />)
  views.push(view)
  return view.container
}

function collectionsTree(container: HTMLElement): HTMLElement {
  const tree = [...container.querySelectorAll<HTMLElement>('[role="tree"]')]
    .find((candidate) => candidate.querySelector('[data-node-id]'))
  if (!tree) throw new Error('no collection tree')
  return tree
}

function items(container: HTMLElement): HTMLElement[] {
  return [...collectionsTree(container).querySelectorAll<HTMLElement>('[role="treeitem"]')]
}

function press(element: HTMLElement, key: string): void {
  act(() => {
    element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  })
}

describe('the collection tree semantics', () => {
  it('marks the tree, its rows and their place in it', () => {
    const container = mount()
    expect(collectionsTree(container)).not.toBeNull()

    const rows = items(container)
    const health = container.querySelector<HTMLElement>('[data-node-id="req-health"]')
    const products = container.querySelector<HTMLElement>('[data-node-id="folder-products"]')
    expect(rows).toHaveLength(2)
    expect(products?.getAttribute('aria-level')).toBe('1')
    expect(products?.getAttribute('aria-setsize')).toBe('2')
    expect(products?.getAttribute('aria-posinset')).toBe('1')
    expect(products?.getAttribute('aria-expanded')).toBe('false')
    expect(health?.getAttribute('aria-level')).toBe('1')
    expect(health?.getAttribute('aria-posinset')).toBe('2')
    expect(health?.getAttribute('aria-selected')).toBe('false')
  })

  it('gives the tree one tab stop and reaches the rest with the arrow keys', () => {
    const container = mount()
    const rows = items(container)
    const tabbable = rows.filter((row) => row.getAttribute('tabindex') === '0')
    expect(tabbable).toHaveLength(1)

    tabbable[0]!.focus()
    press(tabbable[0]!, 'ArrowDown')
    expect(document.activeElement).toBe(rows[1])
    press(rows[1]!, 'ArrowUp')
    expect(document.activeElement).toBe(rows[0])
    press(rows[0]!, 'End')
    expect(document.activeElement).toBe(rows[rows.length - 1])
    press(rows[rows.length - 1]!, 'Home')
    expect(document.activeElement).toBe(rows[0])
  })

  it('expands a folder with ArrowRight and moves into it', () => {
    const container = mount()
    const products = container.querySelector<HTMLElement>('[data-node-id="folder-products"]')!
    press(products, 'ArrowRight')
    expect(container.querySelector('[data-node-id="folder-products"]')?.getAttribute('aria-expanded')).toBe('true')

    const list = container.querySelector<HTMLElement>('[data-node-id="req-list"]')
    expect(list).not.toBeNull()
    expect(list?.getAttribute('aria-level')).toBe('2')
    expect(list?.getAttribute('aria-setsize')).toBe('1')
    expect(list?.getAttribute('aria-posinset')).toBe('1')
  })

  it('collapses with ArrowLeft and then steps out to the parent', () => {
    const container = mount()
    const products = container.querySelector<HTMLElement>('[data-node-id="folder-products"]')!
    press(products, 'ArrowRight')
    const list = container.querySelector<HTMLElement>('[data-node-id="req-list"]')!
    press(list, 'ArrowLeft')
    expect(document.activeElement).toBe(products)
  })

  it('starts renaming the focused row with F2 and marks the focus ring', () => {
    const container = mount()
    const health = container.querySelector<HTMLElement>('[data-node-id="req-health"]')!
    expect(health.getAttribute('aria-keyshortcuts')).toBe('F2')
    expect(health.className).toContain('focus-visible:outline')
    press(health, 'F2')
    expect(container.querySelector('[data-action="rename-input"]')).not.toBeNull()
  })

  it('does not answer the tree keys on a control inside a row', () => {
    const container = mount()
    const products = container.querySelector<HTMLElement>('[data-node-id="folder-products"]')!
    const more = products.querySelector<HTMLElement>('button[aria-haspopup="menu"]')!
    press(more, 'ArrowRight')
    expect(container.querySelector('[data-node-id="folder-products"]')?.getAttribute('aria-expanded')).toBe('false')
  })

  it('keeps the tag tree on the same contract', () => {
    const container = mount()
    const tagTree = [...container.querySelectorAll('[role="tree"]')].find((tree) => tree.querySelector('[data-tag-id]'))
    expect(tagTree).toBeTruthy()
    const backend = tagTree!.querySelector<HTMLElement>('[data-tag-id="tag-backend"]')!
    expect(backend.getAttribute('role')).toBe('treeitem')
    expect(backend.getAttribute('aria-level')).toBe('1')
    expect(backend.getAttribute('aria-expanded')).toBe('false')
    press(backend, 'ArrowRight')
    expect(tagTree!.querySelector('[data-tag-id="tag-auth"]')?.getAttribute('aria-level')).toBe('2')
  })
})
