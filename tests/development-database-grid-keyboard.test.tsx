// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n, t } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { ResultGrid } from '../src/client/features/development/database/ResultGrid'

let rendered: RenderedElement | null = null

beforeEach(async () => {
  installTestGlobals()
  await initI18n()
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const COLUMNS = ['id', 'name']
const ROWS = [[1, 'Ada'], [2, 'Bob'], [3, 'Cy']]

function press(target: Element, key: string, init: KeyboardEventInit = {}): void {
  act(() => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }))
  })
}

function cell(container: HTMLElement, row: number, vcol: number): HTMLElement {
  const element = container.querySelector<HTMLElement>(`[data-cell="${row}-${vcol}"]`)
  if (!element) throw new Error(`missing cell ${row}-${vcol}`)
  return element
}

function columnHeader(container: HTMLElement, name: string): HTMLElement {
  const header = [...container.querySelectorAll<HTMLElement>('th[role="columnheader"]')]
    .find((element) => element.textContent?.includes(name))
  if (!header) throw new Error(`missing column ${name}`)
  return header
}

describe('ResultGrid keyboard', () => {
  it('exposes grid roles and moves focus with arrow keys', () => {
    const onRowClick = vi.fn()
    rendered = renderElement(<ResultGrid columns={COLUMNS} rows={ROWS} onRowClick={onRowClick} />)
    const grid = rendered.container.querySelector('[role="grid"]')
    expect(grid?.getAttribute('aria-rowcount')).toBe('4')
    expect(grid?.getAttribute('aria-colcount')).toBe('3')
    expect(rendered.container.querySelector('[role="row"][aria-rowindex="2"]')).not.toBeNull()
    const first = cell(rendered.container, 0, 0)
    expect(first.getAttribute('role')).toBe('gridcell')
    expect(first.getAttribute('tabindex')).toBe('0')
    act(() => { first.focus() })
    expect(document.activeElement).toBe(first)
    press(first, 'ArrowDown')
    expect(document.activeElement).toBe(cell(rendered.container, 1, 0))
    press(document.activeElement as Element, 'ArrowRight')
    expect(document.activeElement).toBe(cell(rendered.container, 1, 1))
    press(document.activeElement as Element, 'Enter')
    expect(onRowClick).toHaveBeenCalledWith(1)
  })

  it('selects with Space and copies the focused cell with Ctrl+C', async () => {
    const onSelectionChange = vi.fn()
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    rendered = renderElement(
      <ResultGrid columns={COLUMNS} rows={ROWS} selectedRows={new Set()} onSelectionChange={onSelectionChange} />,
    )
    const target = cell(rendered.container, 2, 1)
    act(() => { target.focus() })
    press(target, ' ')
    expect(onSelectionChange).toHaveBeenCalledTimes(1)
    expect([...onSelectionChange.mock.calls[0]![0] as Set<number>]).toEqual([2])
    press(target, 'c', { ctrlKey: true })
    await act(async () => { await Promise.resolve() })
    expect(writeText).toHaveBeenCalledWith('Cy')
  })

  it('starts editing on Enter and F2 when editable', () => {
    const onEdit = vi.fn()
    rendered = renderElement(
      <ResultGrid
        columns={COLUMNS}
        rows={ROWS}
        editable
        editing={null}
        editValue=""
        onEdit={onEdit}
        onEditValueChange={() => undefined}
        onEditCommit={() => undefined}
        onEditCancel={() => undefined}
      />,
    )
    const target = cell(rendered.container, 0, 1)
    act(() => { target.focus() })
    press(target, 'Enter')
    expect(onEdit).toHaveBeenLastCalledWith(0, 1)
    press(target, 'F2')
    expect(onEdit).toHaveBeenLastCalledWith(0, 1)
  })

  it('scrolls a horizontally focused cell into view', () => {
    const scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView')
    rendered = renderElement(
      <ResultGrid columns={['a', 'b', 'c', 'd']} rows={[[1, 2, 3, 4]]} />,
    )
    const container = rendered.container
    act(() => { cell(container, 0, 0).focus() })
    press(document.activeElement as Element, 'ArrowRight')

    expect(document.activeElement).toBe(cell(container, 0, 1))
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' })
  })

  it('focuses a virtualized row after keyboard navigation without rendering every row', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(68)
    const rows = Array.from({ length: 100 }, (_, index) => [index, `row-${index}`])
    rendered = renderElement(<ResultGrid columns={COLUMNS} rows={rows} />)
    const container = rendered.container
    expect(container.querySelector('[role="grid"]')?.getAttribute('aria-rowcount')).toBe('101')
    expect(container.querySelectorAll('[data-cell]').length).toBeLessThan(rows.length * COLUMNS.length)

    act(() => { cell(container, 0, 0).focus() })
    press(document.activeElement as Element, 'End', { ctrlKey: true })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    expect(document.activeElement).toBe(cell(container, 99, 1))
    expect(container.querySelectorAll('[data-cell]').length).toBeLessThan(rows.length * COLUMNS.length)
  })

  it('resizes columns with a keyboard-operable separator while retaining pointer resizing', () => {
    rendered = renderElement(<ResultGrid columns={COLUMNS} rows={ROWS} />)
    const header = columnHeader(rendered.container, 'id')
    const separator = header.querySelector<HTMLElement>('[role="separator"]')
    expect(separator).not.toBeNull()
    expect(separator?.getAttribute('aria-orientation')).toBe('vertical')
    expect(separator?.getAttribute('aria-valuemin')).toBe('60')
    expect(separator?.getAttribute('aria-valuenow')).toBe('150')
    expect(separator?.getAttribute('tabindex')).toBe('0')

    act(() => separator?.focus())
    press(separator!, 'ArrowRight')
    expect(header.style.width).toBe('160px')
    press(separator!, 'Home')
    expect(header.style.width).toBe('60px')
    press(separator!, 'End')
    expect(Number.parseFloat(header.style.width)).toBeGreaterThan(60)
    const widthBeforePointer = Number.parseFloat(header.style.width)

    act(() => {
      separator?.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true,
        cancelable: true,
        button: 0,
        pointerId: 1,
        clientX: 100,
      }))
    })
    act(() => {
      document.dispatchEvent(new PointerEvent('pointermove', {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        clientX: 130,
      }))
    })
    act(() => {
      document.dispatchEvent(new PointerEvent('pointerup', {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        clientX: 130,
      }))
    })
    expect(Number.parseFloat(header.style.width)).toBeGreaterThan(widthBeforePointer)
  })

  it('announces the direction and rank of every sorted column', () => {
    rendered = renderElement(
      <ResultGrid
        columns={COLUMNS}
        rows={ROWS}
        sort={[{ column: 'id', dir: 'ASC' }, { column: 'name', dir: 'DESC' }]}
        onSort={vi.fn()}
      />,
    )
    const idHeader = columnHeader(rendered.container, 'id')
    const nameHeader = columnHeader(rendered.container, 'name')
    expect(idHeader.getAttribute('aria-sort')).toBe('ascending')
    expect(nameHeader.getAttribute('aria-sort')).toBe('descending')

    const nameSort = nameHeader.querySelector<HTMLButtonElement>('button')
    expect(nameSort?.getAttribute('aria-label')).toContain(t('development.database.grid.sort_desc'))
    expect(nameSort?.getAttribute('aria-label')).toContain('2')
    expect(nameHeader.querySelector('[aria-label="2"]')).not.toBeNull()
  })
})
