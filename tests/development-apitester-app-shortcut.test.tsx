// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultRequest, defaultState } from '../src/shared/development/api-tester/state'
import { initI18n, t } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'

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

const sendMock = vi.hoisted(() => ({ sendActiveRequest: vi.fn() }))

vi.mock('../src/client/features/development/api-tester/api', () => apiMock)
vi.mock('../src/client/features/development/api-tester/send', () => sendMock)

const { useApiTesterStore } = await import('../src/client/features/development/api-tester/store')
const { ApiTesterApp } = await import('../src/client/features/development/api-tester/ApiTesterApp')

const views: RenderedElement[] = []
const NODE_ID = '01m99dahkt0sam38qx3kvew1n1'

beforeAll(async () => {
  await initI18n()
})

beforeEach(() => {
  sendMock.sendActiveRequest.mockReset()
  useApiTesterStore.setState({
    loaded: true,
    loading: false,
    loadError: null,
    activeWorkspaceId: '01m99dahkt0sam38qx3kvew1w1',
    workspaces: [{ id: '01m99dahkt0sam38qx3kvew1w1', name: 'Default workspace', color: 'blue', sortOrder: 0, createdAt: 1 }],
    activeId: NODE_ID,
    openTabs: [NODE_ID],
    state: {
      ...defaultState('01m99dahkt0sam38qx3kvew1w1'),
      nodes: [{
        id: NODE_ID,
        type: 'request',
        kind: 'rest',
        name: 'shortcut probe',
        parentId: null,
        order: 1,
        tags: [],
        updatedAt: 0,
        request: { ...defaultRequest(), method: 'GET', url: 'https://api.example.com' },
      }],
    },
  })
})

afterEach(() => {
  for (const view of views.splice(0)) view.unmount()
})

async function renderApp(): Promise<HTMLElement> {
  const view = renderElement(<ApiTesterApp />)
  views.push(view)
  await act(async () => { await Promise.resolve() })
  return view.container
}

function pressSend(container: HTMLElement): void {
  const event = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', ctrlKey: true, bubbles: true, cancelable: true })
  container.ownerDocument.defaultView?.dispatchEvent(event)
}

function pressPalette(container: HTMLElement): void {
  const event = new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', ctrlKey: true, bubbles: true, cancelable: true })
  container.ownerDocument.defaultView?.dispatchEvent(event)
}

describe('the module-wide send shortcut', () => {
  it('collapses and expands the collections sidebar from the toolbar', async () => {
    // The toggle only exists on the desktop layout, and jsdom's breakpoint is not desktop, so the
    // toolbar is rendered on its own with `compact` pinned.
    const { AppToolbar } = await import('../src/client/features/development/api-tester/components/AppToolbar')
    const view = renderElement(<AppToolbar compact={false} onOpen={() => undefined} onOpenCollections={() => undefined} />)
    views.push(view)
    await act(async () => { await Promise.resolve() })

    const collapse = [...view.container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.getAttribute('aria-label') === t('development.apitester.toolbar.hide_collections'))
    expect(collapse).toBeTruthy()

    await act(async () => { collapse!.click() })
    expect(useApiTesterStore.getState().state.settings.sidebarCollapsed).toBe(true)

    const expand = [...view.container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.getAttribute('aria-label') === t('development.apitester.toolbar.show_collections'))
    expect(expand).toBeTruthy()
    await act(async () => { expand!.click() })
    expect(useApiTesterStore.getState().state.settings.sidebarCollapsed).toBe(false)
  })

  it('sends when nothing owns the keyboard', async () => {
    const container = await renderApp()
    pressSend(container)
    expect(sendMock.sendActiveRequest).toHaveBeenCalledTimes(1)
  })

  it('does not send while the settings menu is open', async () => {
    const container = await renderApp()
    const trigger = [...container.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="menu"]')]
      .find((button) => button.getAttribute('aria-label') === t('development.apitester.toolbar.settings'))
    expect(trigger).toBeTruthy()
    await act(async () => { trigger!.click() })
    await act(async () => { await Promise.resolve() })

    pressSend(container)
    expect(sendMock.sendActiveRequest).not.toHaveBeenCalled()
  })

  it('opens the command palette with Ctrl+K and filters it', async () => {
    const container = await renderApp()
    pressPalette(container)
    await act(async () => { await Promise.resolve() })

    const dialog = document.querySelector('[role="dialog"]')
    expect(dialog?.textContent).toContain(t('development.apitester.app.command_palette'))
    expect(document.querySelector('[data-palette-action="new-rest"]')).toBeTruthy()

    const search = document.querySelector<HTMLInputElement>(
      `input[aria-label="${t('development.apitester.app.command_palette_search')}"]`,
    )
    expect(search).toBeTruthy()
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    await act(async () => {
      setter!.call(search, 'websocket')
      search!.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(document.querySelector('[data-palette-action="new-rest"]')).toBeNull()
    expect(document.querySelector('[data-palette-action="new-websocket"]')).toBeTruthy()
  })

  it('runs the first matching command on Enter', async () => {
    const container = await renderApp()
    pressPalette(container)
    await act(async () => { await Promise.resolve() })

    const search = document.querySelector<HTMLInputElement>(
      `input[aria-label="${t('development.apitester.app.command_palette_search')}"]`,
    )
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    await act(async () => {
      setter!.call(search, 'new rest')
      search!.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      search!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })

    const created = useApiTesterStore.getState().state.nodes.find(
      (node) => node.name === t('development.apitester.new_request_name'),
    )
    expect(created?.type).toBe('request')
    expect(document.querySelector('[data-palette-action="new-rest"]')).toBeNull()
  })
})
