// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderElement, type RenderedElement } from '../../../lib/test-render'
import { createDiagramTable, diagramSignature, type DiagramDraft } from './diagram'
import { useErdDraftHistory, type UseErdDraftHistoryResult } from './use-erd-draft-history'

let current: UseErdDraftHistoryResult | null = null
let rendered: RenderedElement | null = null

function Probe() {
  current = useErdDraftHistory(diagramSignature)
  return null
}

function history(): UseErdDraftHistoryResult {
  if (!current) throw new Error('ERD history hook is not mounted')
  return current
}

function draft(name: string, x = 0, type = 'INTEGER'): DiagramDraft {
  return {
    tables: [createDiagramTable(name, [{ name: 'id', type, pk: true, notNull: false, unique: false, default: '' }], { x, y: 0 })],
    relationships: [],
  }
}

beforeEach(() => {
  rendered = renderElement(createElement(Probe))
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  current = null
  vi.useRealTimers()
})

describe('useErdDraftHistory', () => {
  it('starts without a draft and ignores history actions until reset', () => {
    expect(history().draft).toBeNull()
    expect(history().getDraft()).toBeNull()
    expect(history().dirty).toBe(false)
    expect(history().canUndo).toBe(false)
    expect(history().canRedo).toBe(false)

    act(() => {
      history().push(draft('ignored'))
      expect(history().undo()).toBe(false)
      expect(history().redo()).toBe(false)
    })
    expect(history().getDraft()).toBeNull()
  })

  it('resets a clean baseline and walks through pushed drafts', () => {
    const baseline = draft('items')
    const changed = draft('items', 40, 'TEXT')
    act(() => {
      history().reset(baseline)
    })
    expect(history().draft).toBe(baseline)
    expect(history().dirty).toBe(false)
    expect(history().canUndo).toBe(false)

    act(() => {
      history().push(changed)
    })
    expect(history().getDraft()).toBe(changed)
    expect(history().dirty).toBe(true)
    expect(history().canUndo).toBe(true)

    act(() => {
      expect(history().undo()).toBe(true)
    })
    expect(history().draft).toBe(baseline)
    expect(history().dirty).toBe(false)
    expect(history().canRedo).toBe(true)

    act(() => {
      expect(history().redo()).toBe(true)
    })
    expect(history().draft).toBe(changed)
    expect(history().dirty).toBe(true)
    expect(history().canRedo).toBe(false)
  })

  it('keeps a position-only change clean while still making it undoable', () => {
    const baseline = draft('items')
    const moved = draft('items', 40)
    act(() => {
      history().reset(baseline)
      history().push(moved)
    })

    expect(history().dirty).toBe(false)
    expect(history().canUndo).toBe(true)
    act(() => {
      expect(history().undo()).toBe(true)
    })
    expect(history().draft).toBe(baseline)
  })

  it('reuses diagram-history coalescing for a continuous drag', () => {
    vi.useFakeTimers({ now: 1_000 })
    const baseline = draft('items')
    const moved = draft('items', 20)
    const movedAgain = draft('items', 40)
    act(() => {
      history().reset(baseline)
      history().push(moved, { coalesceKey: 'drag:items' })
      vi.setSystemTime(1_200)
      history().push(movedAgain, { coalesceKey: 'drag:items' })
      expect(history().undo()).toBe(true)
    })

    expect(history().draft).toBe(baseline)
    expect(history().canUndo).toBe(false)
  })

  it('clears redo when a new edit follows undo', () => {
    const baseline = draft('items')
    const changed = draft('items', 20)
    const replacement = draft('items', 60, 'TEXT')
    act(() => {
      history().reset(baseline)
      history().push(changed)
      history().undo()
    })
    expect(history().canRedo).toBe(true)

    act(() => {
      history().push(replacement)
    })
    expect(history().canRedo).toBe(false)
    expect(history().redo()).toBe(false)
    expect(history().draft).toBe(replacement)
  })

  it('marks the latest draft saved without keeping undo or redo entries', () => {
    const baseline = draft('items')
    const changed = draft('items', 20, 'TEXT')
    act(() => {
      history().reset(baseline)
      history().push(changed)
      history().markSaved()
    })

    expect(history().draft).toBe(changed)
    expect(history().dirty).toBe(false)
    expect(history().canUndo).toBe(false)
    expect(history().canRedo).toBe(false)
  })

  it('exposes the latest present synchronously for post-await save logic', () => {
    const baseline = draft('items')
    const changed = draft('items', 20)
    act(() => {
      history().reset(baseline)
      history().push(changed)
    })

    expect(history().getDraft()).toBe(changed)
    act(() => {
      history().markSaved()
    })
    expect(history().getDraft()).toBe(changed)
  })
})
