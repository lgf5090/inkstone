import { act, createElement, type ReactElement } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { defaultRequest, defaultState } from '@shared/development/api-tester/state'
import type { MockRoute, MockWorkspace } from '@shared/development/api-tester/types'
import { ApiDocsDialog } from '../src/client/features/development/api-tester/components/ApiDocsDialog'
import { MockServerDialog } from '../src/client/features/development/api-tester/components/MockServerDialog'
import { useApiTesterStore } from '../src/client/features/development/api-tester/store'
import { initI18n, t } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { useUi } from '../src/client/store/ui'

const apiMock = vi.hoisted(() => ({
  listMocks: vi.fn(),
  createMock: vi.fn(),
  updateMock: vi.fn(),
  deleteMock: vi.fn(),
  mockUrl: (workspaceId: string, token: string, path: string) =>
    `https://inkstone.test/api/development/api-tester/mock/${workspaceId}/${token}/${path}`,
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
}))

vi.mock('../src/client/features/development/api-tester/api', () => apiMock)

const WS = 'ws-mock-1'

function route(overrides: Partial<MockRoute> = {}): MockRoute {
  return {
    id: 'route-1',
    name: 'Get user',
    method: 'GET',
    path: '/users/:id',
    status: 200,
    delayMs: 0,
    headers: [{ key: 'Content-Type', value: 'application/json' }],
    body: '{"ok":true}',
    enabled: true,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  }
}

const views: RenderedElement[] = []

function renderDialog(element: ReactElement): RenderedElement {
  const view = renderElement(element)
  views.push(view)
  return view
}

function byButton(root: HTMLElement, text: string): HTMLButtonElement {
  const found = [...root.querySelectorAll<HTMLButtonElement>('button')].find(
    (button) => (button.textContent ?? '').trim() === text,
  )
  if (!found) throw new Error(`no button "${text}"`)
  return found
}

function byLabel(root: HTMLElement, text: string): HTMLInputElement | HTMLTextAreaElement {
  const label = [...root.querySelectorAll<HTMLLabelElement>('label')].find(
    (element) => (element.textContent ?? '').trim() === text,
  )
  const control = label?.htmlFor ? document.getElementById(label.htmlFor) : null
  if (!(control instanceof HTMLInputElement) && !(control instanceof HTMLTextAreaElement)) {
    throw new Error(`no field labeled "${text}"`)
  }
  return control
}

function setText(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  act(() => {
    const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(element, value)
    element.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

beforeAll(async () => {
  await initI18n()
})

afterEach(() => {
  for (const view of views.splice(0)) view.unmount()
  useApiTesterStore.setState({ activeWorkspaceId: '', workspaces: [], state: defaultState('') })
  vi.clearAllMocks()
})

describe('MockServerDialog', () => {
  it('loads routes and saves edits through the API', async () => {
    const loaded: MockWorkspace = { token: 'mock-token', routes: [route()] }
    apiMock.listMocks.mockResolvedValue(loaded)
    apiMock.updateMock.mockResolvedValue([route({ name: 'Renamed' })])
    useApiTesterStore.setState({ activeWorkspaceId: WS })

    renderDialog(createElement(MockServerDialog, { open: true, onClose: () => {} }))
    await flush()
    expect(apiMock.listMocks).toHaveBeenCalledWith(WS)
    expect(document.body.textContent).toContain('/users/:id')

    const routeButton = [...document.body.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => (button.textContent ?? '').includes('/users/:id'),
    )
    if (!routeButton) throw new Error('no route button')
    act(() => routeButton.click())
    setText(byLabel(document.body, t('development.apitester.mock_name')), 'Renamed')
    act(() => byButton(document.body, t('development.apitester.common.save')).click())
    await flush()

    expect(apiMock.updateMock).toHaveBeenCalledWith(
      WS,
      'route-1',
      expect.objectContaining({ name: 'Renamed', path: '/users/:id', status: 200 }),
    )
    expect(useUi.getState().toasts.at(-1)?.title).toBe(t('development.apitester.mock_saved'))
  })

  it('rejects an empty new route without calling the API', async () => {
    apiMock.listMocks.mockResolvedValue({ token: 'mock-token', routes: [] })
    useApiTesterStore.setState({ activeWorkspaceId: WS })

    renderDialog(createElement(MockServerDialog, { open: true, onClose: () => {} }))
    await flush()
    act(() => byButton(document.body, t('development.apitester.common.save')).click())
    await flush()

    expect(apiMock.createMock).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain(t('development.apitester.mock_validation'))
  })
})

describe('ApiDocsDialog', () => {
  it('renders documented operations and switches to the OpenAPI view', async () => {
    const state = defaultState('ws-docs')
    state.nodes.push({
      id: 'node-docs',
      type: 'request',
      kind: 'rest',
      name: 'List users',
      parentId: null,
      order: 0,
      tags: [],
      updatedAt: 0,
      description: 'Lists every user',
      request: { ...defaultRequest(), method: 'GET', url: 'https://api.example.com/users?page=1' },
    })
    useApiTesterStore.setState({
      activeWorkspaceId: 'ws-docs',
      workspaces: [{ id: 'ws-docs', name: 'Docs', color: 'blue', createdAt: 1, sortOrder: 0 }],
      state,
    })

    renderDialog(createElement(ApiDocsDialog, { open: true, onClose: () => {} }))
    expect(document.body.textContent).toContain('List users')
    expect(document.body.textContent).toContain('Lists every user')

    const openApiTab = [...document.body.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')].find(
      (button) => (button.textContent ?? '').trim() === t('development.apitester.docs_openapi'),
    )
    if (!openApiTab) throw new Error('no OpenAPI tab')
    act(() => openApiTab.click())
    expect(document.body.textContent).toContain('"openapi": "3.0.3"')
  })
})