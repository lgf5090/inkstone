// @vitest-environment jsdom
import { act, useRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NavLinkGrid, navGridOffsets, navGridRange, navGridViewport } from '../src/client/features/nav/NavLinkGrid'
import { cardGridClass, NAV_CARD_MIN_WIDTH } from '../src/client/features/nav/nav-app-support'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'
import type { NavLink } from '../src/shared/nav/model'

let rendered: RenderedElement | null = null

const nextFrame = (): Promise<void> => new Promise((resolve) => window.requestAnimationFrame(() => resolve()))

afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('navigation grid windowing', () => {
  it('shares the card minimum width between smart sections and the virtualized grid', () => {
    expect(NAV_CARD_MIN_WIDTH).toBe(220)
    expect(cardGridClass(true)).toContain('220px')
    expect(cardGridClass(true)).toContain('gap-3')
    expect(cardGridClass(false)).toContain('gap-2')
  })

  it('computes a bounded row range with overscan', () => {
    const offsets = [0, 100, 200, 300, 400, 500]
    expect(navGridRange(offsets, 150, 100, 0)).toEqual({ start: 1, end: 3, total: 500 })
    expect(navGridRange(offsets, 450, 100, 1)).toEqual({ start: 3, end: 5, total: 500 })
  })

  it('adds the vertical gap to virtualized row offsets and trims it from the total height', () => {
    expect(navGridOffsets(3, new Map([[1, 120]]), 86, 12)).toEqual([0, 98, 230, 328])
    expect(navGridOffsets(0, new Map(), 86, 12)).toEqual([0])
  })

  it('tells cards when they render inside a virtualized row', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
    const flags: boolean[] = []
    const links: NavLink[] = Array.from({ length: 160 }, (_, index) => ({
      id: String(index).padStart(26, '0'), title: `Link ${index}`, url: `https://example.com/${index}`,
      icon: null, description: null, categoryId: 'a'.repeat(26), tags: [], pinned: false, pinnedOrder: 0,
      sortOrder: index, createdAt: index + 1, updatedAt: index + 1,
    }))
    function Harness() {
      const root = useRef<HTMLElement>(null)
      return <main ref={root}><NavLinkGrid links={links} detailed sorting={false} layout="grid" columns={4} resetKey="flag" scrollRootRef={root} renderLink={(item, virtualized) => { flags.push(virtualized); return <article key={item.id}>{item.title}</article> }} /></main>
    }
    rendered = renderElement(<Harness />)
    await act(async () => {})
    expect(flags.length).toBeGreaterThan(0)
    expect(flags.every(Boolean)).toBe(true)
  })

  it('positions virtualized rows with the same vertical gap as the plain grid', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
    const links: NavLink[] = Array.from({ length: 160 }, (_, index) => ({
      id: String(index).padStart(26, '0'), title: `Link ${index}`, url: `https://example.com/${index}`,
      icon: null, description: null, categoryId: 'a'.repeat(26), tags: [], pinned: false, pinnedOrder: 0,
      sortOrder: index, createdAt: index + 1, updatedAt: index + 1,
    }))
    function Harness() {
      const root = useRef<HTMLElement>(null)
      return <main ref={root}><NavLinkGrid links={links} detailed sorting={false} layout="grid" columns={4} resetKey="gap" label="All links" scrollRootRef={root} renderLink={(link) => <article key={link.id}>{link.title}</article>} /></main>
    }
    rendered = renderElement(<Harness />)
    await act(async () => {})
    const grid = rendered.container.querySelector<HTMLElement>('[role="grid"]')!
    expect(grid.getAttribute('aria-label')).toBe('All links')
    const rows = [...grid.querySelectorAll<HTMLElement>('[data-nav-grid-row]')]
    expect(rows[0]!.style.top).toBe('0px')
    expect(rows[1]!.style.top).toBe('98px')
    expect(grid.style.height).toBe(`${40 * 86 + 39 * 12}px`)
  })

  it('measures the visible window inside the scroll root instead of the browser viewport', () => {
    expect(navGridViewport({ top: -1440, bottom: 10_000 }, { top: 60, bottom: 660 })).toEqual({ top: 1500, height: 600 })
    expect(navGridViewport({ top: 360, bottom: 4000 }, { top: 60, bottom: 660 })).toEqual({ top: 0, height: 300 })
    expect(navGridViewport({ top: 2000, bottom: 3000 }, { top: 60, bottom: 660 })).toEqual({ top: 0, height: 0 })
    expect(navGridViewport({ top: -5000 }, { top: 0, bottom: 0 })).toEqual({ top: 5000, height: 0 })
  })

  it('advances focus scroll relative to the current offset when the grid sits below a pinned section', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
    const links: NavLink[] = Array.from({ length: 160 }, (_, index) => ({
      id: String(index).padStart(26, '0'), title: `Link ${index}`, url: `https://example.com/${index}`,
      icon: null, description: null, categoryId: 'a'.repeat(26), tags: [], pinned: false, pinnedOrder: 0,
      sortOrder: index, createdAt: index + 1, updatedAt: index + 1,
    }))
    function Harness() {
      const root = useRef<HTMLElement>(null)
      return <main ref={root} data-testid="scroll-root"><NavLinkGrid links={links} detailed sorting={false} layout="grid" columns={4} resetKey="focus" scrollRootRef={root} renderLink={(link) => <article key={link.id}><button type="button">{link.title}</button></article>} /></main>
    }
    rendered = renderElement(<Harness />)
    await act(async () => {})
    const root = rendered.container.querySelector<HTMLElement>('[data-testid="scroll-root"]')!
    const grid = rendered.container.querySelector<HTMLElement>('[role="grid"]')!
    vi.spyOn(root, 'getBoundingClientRect').mockReturnValue({ top: 60, bottom: 660, left: 0, right: 600, width: 600, height: 600, x: 0, y: 60, toJSON: () => ({}) } as DOMRect)
    vi.spyOn(grid, 'getBoundingClientRect').mockImplementation(() => {
      const top = 360 - root.scrollTop
      return { top, bottom: top + 4000, left: 0, right: 1000, width: 1000, height: 4000, x: 0, y: top, toJSON: () => ({}) } as DOMRect
    })
    root.scrollTop = 1000
    await act(async () => { root.dispatchEvent(new Event('scroll')); await nextFrame() })
    const lastRow = [...grid.querySelectorAll<HTMLElement>('[data-nav-grid-row]')].at(-1)!
    const lastButton = lastRow.querySelector<HTMLButtonElement>('button')!
    await act(async () => { lastButton.focus() })
    expect(root.scrollTop).toBe(1098)
    const rowsAfter = [...grid.querySelectorAll<HTMLElement>('[data-nav-grid-row]')]
    expect(Number(rowsAfter.at(-1)!.dataset.navGridRow)).toBeGreaterThan(Number(lastRow.dataset.navGridRow))
  })

  it('coalesces rapid scroll events into one measurement per animation frame', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
    const links: NavLink[] = Array.from({ length: 160 }, (_, index) => ({
      id: String(index).padStart(26, '0'), title: `Link ${index}`, url: `https://example.com/${index}`,
      icon: null, description: null, categoryId: 'a'.repeat(26), tags: [], pinned: false, pinnedOrder: 0,
      sortOrder: index, createdAt: index + 1, updatedAt: index + 1,
    }))
    function Harness() {
      const root = useRef<HTMLElement>(null)
      return <main ref={root} data-testid="scroll-root"><NavLinkGrid links={links} detailed sorting={false} layout="grid" columns={4} resetKey="throttle" scrollRootRef={root} renderLink={(link) => <article key={link.id}>{link.title}</article>} /></main>
    }
    rendered = renderElement(<Harness />)
    await act(async () => {})
    const root = rendered.container.querySelector<HTMLElement>('[data-testid="scroll-root"]')!
    const grid = rendered.container.querySelector<HTMLElement>('[role="grid"]')!
    const measure = vi.spyOn(grid, 'getBoundingClientRect')
    await act(async () => {
      root.dispatchEvent(new Event('scroll'))
      root.dispatchEvent(new Event('scroll'))
      root.dispatchEvent(new Event('scroll'))
      await nextFrame()
    })
    expect(measure).toHaveBeenCalledTimes(1)
  })

  it('keeps one ResizeObserver while rows report measured heights', async () => {
    const observers: Array<{ callback: ResizeObserverCallback; observe: ReturnType<typeof vi.fn>; unobserve: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }> = []
    class FakeObserver {
      observe = vi.fn()
      unobserve = vi.fn()
      disconnect = vi.fn()
      callback: ResizeObserverCallback
      constructor(callback: ResizeObserverCallback) {
        this.callback = callback
        observers.push(this)
      }
    }
    vi.stubGlobal('ResizeObserver', FakeObserver)
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
    const links: NavLink[] = Array.from({ length: 160 }, (_, index) => ({
      id: String(index).padStart(26, '0'), title: `Link ${index}`, url: `https://example.com/${index}`,
      icon: null, description: null, categoryId: 'a'.repeat(26), tags: [], pinned: false, pinnedOrder: 0,
      sortOrder: index, createdAt: index + 1, updatedAt: index + 1,
    }))
    function Harness() {
      const root = useRef<HTMLElement>(null)
      return <main ref={root}><NavLinkGrid links={links} detailed sorting={false} layout="grid" columns={4} resetKey="measure" scrollRootRef={root} renderLink={(link) => <article key={link.id}>{link.title}</article>} /></main>
    }
    rendered = renderElement(<Harness />)
    await act(async () => {})
    const grid = rendered.container.querySelector<HTMLElement>('[role="grid"]')!
    const row = grid.querySelector<HTMLElement>('[data-nav-grid-row="0"]')!
    const observer = observers.find((candidate) => candidate.observe.mock.calls.some((call) => call[0] === row))!
    expect(observer).toBeDefined()
    const created = observers.length
    await act(async () => {
      observer.callback([{ target: row, borderBoxSize: [{ blockSize: 120 }] } as unknown as ResizeObserverEntry], observer as unknown as ResizeObserver)
    })
    expect(observers).toHaveLength(created)
    expect(observer.disconnect).not.toHaveBeenCalled()
    expect(grid.querySelector<HTMLElement>('[data-nav-grid-row="1"]')!.style.top).toBe('132px')
  })

  it('uses one column in list layout even when four columns are configured', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
    const links: NavLink[] = Array.from({ length: 160 }, (_, index) => ({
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

  it('keeps 150 links in the plain grid and virtualizes only beyond the threshold', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
    const link = (index: number): NavLink => ({
      id: String(index).padStart(26, '0'), title: `Link ${index}`, url: `https://example.com/${index}`,
      icon: null, description: null, categoryId: 'a'.repeat(26), tags: [], pinned: false, pinnedOrder: 0,
      sortOrder: index, createdAt: index + 1, updatedAt: index + 1,
    })
    function Harness({ count }: { count: number }) {
      const root = useRef<HTMLElement>(null)
      return <main ref={root}><NavLinkGrid links={Array.from({ length: count }, (_, index) => link(index))} detailed sorting={false} layout="grid" columns={4} resetKey={`n-${count}`} scrollRootRef={root} renderLink={(item) => <article key={item.id}>{item.title}</article>} /></main>
    }
    rendered = renderElement(<Harness count={150} />)
    await act(async () => {})
    expect(rendered.container.querySelector('[role="grid"]')).toBeNull()
    expect(rendered.container.querySelectorAll('article')).toHaveLength(150)
    rendered.rerender(<Harness count={151} />)
    await act(async () => {})
    expect(rendered.container.querySelector('[role="grid"]')?.getAttribute('aria-rowcount')).toBeTruthy()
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
    expect(grid.getAttribute('role')).toBe('grid')
    expect(grid.getAttribute('aria-rowcount')).toBe(String(Math.ceil(20_000 / 4)))
    const firstRow = grid.querySelector<HTMLElement>('[data-nav-grid-row]')!
    expect(firstRow.getAttribute('role')).toBe('row')
    expect(firstRow.getAttribute('aria-rowindex')).toBe('1')
    expect(firstRow.firstElementChild?.getAttribute('role')).toBe('gridcell')
    const firstCount = rendered.container.querySelectorAll('[data-link-id]').length
    expect(firstCount).toBeGreaterThan(0)
    expect(firstCount).toBeLessThan(100)
    const lastRow = [...grid.querySelectorAll<HTMLElement>('[data-nav-grid-row]')].at(-1)!
    const lastButton = lastRow.querySelector<HTMLButtonElement>('button')!
    await act(async () => { lastButton.focus() })
    expect(lastButton.isConnected).toBe(true)
    expect(Number([...grid.querySelectorAll<HTMLElement>('[data-nav-grid-row]')].at(-1)!.dataset.navGridRow)).toBeGreaterThan(Number(lastRow.dataset.navGridRow))
    expect(root.scrollTop).toBe(98)

    Object.defineProperty(grid, 'getBoundingClientRect', { configurable: true, value: () => ({ top: -5000 }) })
    root.scrollTop = 5000
    await act(async () => { root.dispatchEvent(new Event('scroll')); await nextFrame() })
    const ids = [...rendered.container.querySelectorAll<HTMLElement>('[data-link-id]')].map((node) => node.dataset.linkId)
    expect(ids.length).toBeLessThan(100)
    expect(ids).toContain(String(230).padStart(26, '0'))
    expect(ids).not.toContain(String(0).padStart(26, '0'))
  })
})
