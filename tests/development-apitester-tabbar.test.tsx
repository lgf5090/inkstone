// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { CollectionNode } from '../src/shared/development/api-tester/types'
import { defaultRequest } from '../src/shared/development/api-tester/state'
import { TabBar } from '../src/client/features/development/api-tester/components/TabBar'
import { initI18n, t } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'

const views: RenderedElement[] = []

afterEach(() => {
  for (const view of views.splice(0)) view.unmount()
})

beforeAll(async () => {
  await initI18n()
})

function requestNode(id: string, name: string): CollectionNode {
  return {
    id,
    type: 'request',
    kind: 'rest',
    name,
    parentId: null,
    order: 0,
    tags: [],
    updatedAt: 0,
    request: { ...defaultRequest(), method: 'GET', url: `https://api.example.com/${id}` },
  }
}

function renderTabs(activeId: string, onSelect = vi.fn(), onClose = vi.fn()) {
  const tabs = [requestNode('tab-a', 'Alpha'), requestNode('tab-b', 'Beta')]
  const view = renderElement(
    <TabBar tabs={tabs} activeId={activeId} results={{}} loading={{}} onSelect={onSelect} onClose={onClose} />,
  )
  views.push(view)
  const buttons = [...view.container.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
  return { view, buttons, onSelect, onClose }
}

function press(element: HTMLElement, key: string) {
  act(() => {
    element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
  })
}

function clickByLabel(container: HTMLElement, label: string): void {
  const element = container.querySelector<HTMLElement>(`[aria-label="${label}"]`)
  if (!element) throw new Error(`missing ${label}`)
  act(() => {
    element.click()
  })
}

function clickByText(container: HTMLElement | Document, text: string): void {
  const element = [...container.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (item) => item.textContent?.trim() === text,
  )
  if (!element) throw new Error(`missing menu item ${text}`)
  act(() => {
    element.click()
  })
}

describe('API tester tab bar keyboard', () => {
  it('moves selection and focus between tabs with the arrow keys', () => {
    const { buttons, onSelect } = renderTabs('tab-a')
    act(() => buttons[0].focus())

    press(buttons[0], 'ArrowRight')
    expect(onSelect).toHaveBeenCalledWith('tab-b')
    expect(document.activeElement).toBe(buttons[1])

    press(buttons[1], 'ArrowLeft')
    expect(onSelect).toHaveBeenLastCalledWith('tab-a')
    expect(document.activeElement).toBe(buttons[0])

    press(buttons[0], 'ArrowLeft')
    expect(onSelect).toHaveBeenLastCalledWith('tab-b')
    expect(document.activeElement).toBe(buttons[1])
  })

  it('closes the focused tab with Delete and moves focus to the surviving tab', () => {
    const { buttons, onClose } = renderTabs('tab-a')
    act(() => buttons[0].focus())

    press(buttons[0], 'Delete')
    expect(onClose).toHaveBeenCalledWith('tab-a')
    expect(document.activeElement).toBe(buttons[1])
  })

  it('escapes an imported tab id before using it in a selector', () => {
    const tricky = 'tab-"'  // an id an imported workspace can carry
    const tabs = [requestNode(tricky, 'Quoted'), requestNode('tab-b', 'Beta')]
    const onSelect = vi.fn()
    const view = renderElement(
      <TabBar tabs={tabs} activeId={tricky} results={{}} loading={{}} onSelect={onSelect} onClose={vi.fn()} />,
    )
    views.push(view)
    const buttons = [...view.container.querySelectorAll<HTMLButtonElement>('[role="tab"]')]

    act(() => buttons[0].focus())
    expect(() => press(buttons[0], 'ArrowRight')).not.toThrow()
    expect(onSelect).toHaveBeenCalledWith('tab-b')
    expect(document.activeElement).toBe(buttons[1])
  })

  it('closes other tabs and all tabs from the strip menu', () => {
    const tabs = [requestNode('tab-a', 'Alpha'), requestNode('tab-b', 'Beta'), requestNode('tab-c', 'Gamma')]
    const onCloseOthers = vi.fn()
    const onCloseAll = vi.fn()
    const view = renderElement(
      <TabBar
        tabs={tabs}
        activeId="tab-b"
        results={{}}
        loading={{}}
        onSelect={vi.fn()}
        onClose={vi.fn()}
        onCloseOthers={onCloseOthers}
        onCloseAll={onCloseAll}
      />,
    )
    views.push(view)
    clickByLabel(view.container, t('development.apitester.tabs.more'))
    clickByText(document.body, t('development.apitester.tabs.close_others'))
    expect(onCloseOthers).toHaveBeenCalledWith('tab-b')

    clickByLabel(view.container, t('development.apitester.tabs.more'))
    clickByText(document.body, t('development.apitester.tabs.close_all'))
    expect(onCloseAll).toHaveBeenCalledTimes(1)
  })

  it('reorders tabs by dragging one onto another', () => {
    const tabs = [requestNode('tab-a', 'Alpha'), requestNode('tab-b', 'Beta')]
    const onReorder = vi.fn()
    const view = renderElement(
      <TabBar tabs={tabs} activeId="tab-a" results={{}} loading={{}} onSelect={vi.fn()} onClose={vi.fn()} onReorder={onReorder} />,
    )
    views.push(view)
    const first = view.container.querySelector<HTMLElement>('[data-tab-strip="tab-a"]')
    const second = view.container.querySelector<HTMLElement>('[data-tab-strip="tab-b"]')

    act(() => {
      first?.dispatchEvent(new MouseEvent('dragstart', { bubbles: true, cancelable: true }))
    })
    act(() => {
      second?.dispatchEvent(new MouseEvent('drop', { bubbles: true, cancelable: true }))
    })
    expect(onReorder).toHaveBeenCalledWith('tab-a', 'tab-b')
  })

  it('marks the strip when the workspace save failed', () => {
    const view = renderElement(
      <TabBar tabs={[requestNode('tab-a', 'Alpha')]} activeId="tab-a" results={{}} loading={{}} saveError="boom" onSelect={vi.fn()} onClose={vi.fn()} />,
    )
    views.push(view)
    expect(view.container.querySelector(`[aria-label="${t('development.apitester.app.save_failed')}"]`)).not.toBeNull()
  })

  it('points its tabs at the workspace panel', () => {
    const view = renderElement(
      <TabBar tabs={[requestNode('tab-a', 'Alpha')]} activeId="tab-a" results={{}} loading={{}} panelId="workspace-panel" onSelect={vi.fn()} onClose={vi.fn()} />,
    )
    views.push(view)
    expect(view.container.querySelector('[role="tab"]')?.getAttribute('aria-controls')).toBe('workspace-panel')
  })

  it('keeps the close button out of the tab order but named for assistive technology', () => {
    const { view } = renderTabs('tab-a')
    const close = view.container.querySelector<HTMLButtonElement>('button[title]')
    expect(close?.getAttribute('tabindex')).toBe('-1')
    expect(close?.getAttribute('aria-hidden')).toBeNull()
    expect(close?.getAttribute('aria-label')).toBe(t('development.apitester.tabs.close'))
  })
})
