// @vitest-environment jsdom
import { act, useRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NavLinkGrid, navGridRange } from '../src/client/features/nav/NavLinkGrid'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'
import type { NavLink } from '../src/shared/nav/model'

let rendered: RenderedElement | null = null

afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.restoreAllMocks()
})

describe('navigation grid windowing', () => {
  it('computes a bounded row range with overscan', () => {
    const offsets = [0, 100, 200, 300, 400, 500]
    expect(navGridRange(offsets, 150, 100, 0)).toEqual({ start: 1, end: 3, total: 500 })
    expect(navGridRange(offsets, 450, 100, 1)).toEqual({ start: 3, end: 5, total: 500 })
  })

  it('uses one column in list layout even when four columns are configured', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
    const links: NavLink[] = Array.from({ length: 100 }, (_, index) => ({
      id: String(index).padStart(26, '0'), title: `Link ${index}`, url: `https://example.com/${index}`,
      icon: null, description: null, categoryId: 'a'.repeat(26), tags: [], pinned: false, pinnedOrder: 0,
      sortOrder: index, createdAt: index + 1, updatedAt: index + 1,
    }))
    function Harness() {
      const root = useRef<HTMLElement>(null)
      return <main ref={root}><NavLinkGrid links={links} detailed sorting={false} layout="list" columns={4} resetKey="list" scrollRootRef={root} renderLink={(link) => <article key={link.id}>{link.title}</article>} /></main>
    }
    rendered = renderElement(<Harness />)
    await act(async () => {})
    const firstRow = rendered.container.querySelector<HTMLElement>('[data-nav-grid-row="0"]')!
    expect(firstRow.children).toHaveLength(1)
    expect(firstRow.style.gridTemplateColumns).toBe('repeat(1, minmax(0, 1fr))')
  })

  it('keeps only nearby cards in the DOM for a 20k library and advances on scroll', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
    const links: NavLink[] = Array.from({ length: 20_000 }, (_, index) => ({
      id: String(index).padStart(26, '0'),
      title: `Link ${index}`,
      url: `https://example.com/${index}`,
      icon: null,
      description: null,
      categoryId: 'a'.repeat(26), tags: [],
      pinned: false,
      pinnedOrder: 0,
      sortOrder: index,
      createdAt: index + 1,
      updatedAt: index + 1,
    }))
    function Harness() {
      const root = useRef<HTMLElement>(null)
      return (
        <main ref={root} data-testid="scroll-root">
          <NavLinkGrid
            links={links}
            detailed
            sorting={false}
            layout="grid"
            columns="auto"
            resetKey="20k"
            scrollRootRef={root}
            renderLink={(link) => <article key={link.id} data-link-id={link.id}><button type="button">{link.title}</button></article>}
          />
        </main>
      )
    }
    rendered = renderElement(<Harness />)
    await act(async () => {})
    await act(async () => { window.dispatchEvent(new Event('resize')) })
    const root = rendered.container.querySelector<HTMLElement>('[data-testid="scroll-root"]')!
    expect(root.clientHeight).toBe(600)
    const grid = rendered.container.querySelector<HTMLElement>('.relative.w-full')!
    const firstCount = rendered.container.querySelectorAll('[data-link-id]').length
    expect(firstCount).toBeGreaterThan(0)
    expect(firstCount).toBeLessThan(100)
    const lastRow = [...grid.querySelectorAll<HTMLElement>('[data-nav-grid-row]')].at(-1)!
    const lastButton = lastRow.querySelector<HTMLButtonElement>('button')!
    await act(async () => { lastButton.focus() })
    expect(lastButton.isConnected).toBe(true)
    expect(Number([...grid.querySelectorAll<HTMLElement>('[data-nav-grid-row]')].at(-1)!.dataset.navGridRow)).toBeGreaterThan(Number(lastRow.dataset.navGridRow))

    Object.defineProperty(grid, 'getBoundingClientRect', { configurable: true, value: () => ({ top: -5000 }) })
    root.scrollTop = 5000
    await act(async () => { root.dispatchEvent(new Event('scroll')) })
    const ids = [...rendered.container.querySelectorAll<HTMLElement>('[data-link-id]')].map((node) => node.dataset.linkId)
    expect(ids.length).toBeLessThan(100)
    expect(ids).toContain(String(230).padStart(26, '0'))
    expect(ids).not.toContain(String(0).padStart(26, '0'))
  })
})
