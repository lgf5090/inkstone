// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderElement, type RenderedElement } from '../../../lib/test-render'
import {
  useDataTableDirtyGuard,
  type UseDataTableDirtyGuardOptions,
  type UseDataTableDirtyGuardResult,
} from './use-data-table-dirty-guard'

let current: UseDataTableDirtyGuardResult | null = null
let rendered: RenderedElement | null = null

function Probe(options: UseDataTableDirtyGuardOptions) {
  current = useDataTableDirtyGuard(options)
  return null
}

function guard(): UseDataTableDirtyGuardResult {
  if (!current) throw new Error('dirty guard is not mounted')
  return current
}

function mount(confirmDiscard = vi.fn(async () => true), onDirtyChange?: (dirty: boolean) => void): void {
  rendered = renderElement(createElement(Probe, { confirmDiscard, onDirtyChange }))
}

beforeEach(() => {
  current = null
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  current = null
})

describe('useDataTableDirtyGuard', () => {
  it('starts clean and reports the initial state to its parent', () => {
    const onDirtyChange = vi.fn()
    mount(vi.fn(async () => true), onDirtyChange)

    expect(guard().dirtyCount).toBe(0)
    expect(guard().isDirty).toBe(false)
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)
  })

  it('updates cells immutably and preserves an explicit empty string', () => {
    mount()
    const initial = guard().dirty
    act(() => {
      guard().setCellDirty(0, 1, 'first')
    })
    const first = guard().dirty
    act(() => {
      guard().setCellDirty(0, 1, 'second')
      guard().setCellDirty(0, 2, '')
    })

    expect(initial.size).toBe(0)
    expect(first.get(0)?.get(1)).toBe('first')
    expect(guard().dirty.get(0)?.get(1)).toBe('second')
    expect(guard().dirty.get(0)?.get(2)).toBe('')
    expect(guard().dirtyCount).toBe(2)
    expect(guard().isDirty).toBe(true)
  })

  it('removes empty rows and reports clean after the last cell is cleared', () => {
    const onDirtyChange = vi.fn()
    mount(vi.fn(async () => true), onDirtyChange)
    act(() => {
      guard().setCellDirty(0, 1, 'value')
      guard().setCellDirty(0, 2, 'other')
      guard().clearCellDirty(0, 1)
    })
    expect(guard().dirtyCount).toBe(1)
    expect(guard().dirty.get(0)?.has(1)).toBe(false)

    act(() => {
      guard().clearCellDirty(0, 2)
    })
    expect(guard().dirty.size).toBe(0)
    expect(guard().dirtyCount).toBe(0)
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)
  })

  it('clears all edits explicitly', () => {
    mount()
    act(() => {
      guard().setCellDirty(0, 1, 'value')
      guard().setCellDirty(1, 0, 'other')
      guard().clearDirty()
    })
    expect(guard().dirtyCount).toBe(0)
    expect(guard().isDirty).toBe(false)
  })

  it('runs a clean action without asking and returns true', async () => {
    const confirmDiscard = vi.fn(async () => false)
    const action = vi.fn()
    mount(confirmDiscard)
    let allowed = false
    await act(async () => {
      allowed = await guard().guardAction(action)
    })

    expect(allowed).toBe(true)
    expect(confirmDiscard).not.toHaveBeenCalled()
    expect(action).toHaveBeenCalledTimes(1)
  })

  it('preserves pending edits and skips the action when discard is cancelled', async () => {
    const confirmDiscard = vi.fn(async () => false)
    const action = vi.fn()
    mount(confirmDiscard)
    act(() => {
      guard().setCellDirty(0, 1, 'pending')
    })
    let allowed = true
    await act(async () => {
      allowed = await guard().guardAction(action)
    })

    expect(allowed).toBe(false)
    expect(confirmDiscard).toHaveBeenCalledTimes(1)
    expect(action).not.toHaveBeenCalled()
    expect(guard().dirtyCount).toBe(1)
  })

  it('runs the action after confirmation but leaves clearing to that action', async () => {
    const confirmDiscard = vi.fn(async () => true)
    const action = vi.fn()
    mount(confirmDiscard)
    act(() => {
      guard().setCellDirty(0, 1, 'pending')
    })
    let allowed = false
    await act(async () => {
      allowed = await guard().guardAction(action)
    })

    expect(allowed).toBe(true)
    expect(action).toHaveBeenCalledTimes(1)
    expect(guard().dirtyCount).toBe(1)

    await act(async () => {
      await guard().guardAction(() => guard().clearDirty())
    })
    expect(guard().dirtyCount).toBe(0)
  })

  it('uses the latest confirmation callback after a rerender', async () => {
    const firstConfirm = vi.fn(async () => false)
    const nextConfirm = vi.fn(async () => true)
    const action = vi.fn()
    mount(firstConfirm)
    act(() => {
      guard().setCellDirty(0, 1, 'pending')
    })
    rendered!.rerender(createElement(Probe, { confirmDiscard: nextConfirm }))
    let allowed = false
    await act(async () => {
      allowed = await guard().guardAction(action)
    })

    expect(allowed).toBe(true)
    expect(firstConfirm).not.toHaveBeenCalled()
    expect(nextConfirm).toHaveBeenCalledTimes(1)
    expect(action).toHaveBeenCalledTimes(1)
  })

  it('allows only one pending discard confirmation for concurrent navigation', async () => {
    let resolveConfirmation!: (confirmed: boolean) => void
    const confirmation = new Promise<boolean>((resolve) => { resolveConfirmation = resolve })
    const confirmDiscard = vi.fn(() => confirmation)
    const firstAction = vi.fn()
    const secondAction = vi.fn()
    mount(confirmDiscard)
    act(() => {
      guard().setCellDirty(0, 1, 'pending')
    })
    let firstAllowed = false
    let secondAllowed = true
    await act(async () => {
      const first = guard().guardAction(firstAction)
      secondAllowed = await guard().guardAction(secondAction)
      resolveConfirmation(true)
      firstAllowed = await first
    })

    expect(confirmDiscard).toHaveBeenCalledTimes(1)
    expect(secondAllowed).toBe(false)
    expect(firstAllowed).toBe(true)
    expect(firstAction).toHaveBeenCalledTimes(1)
    expect(secondAction).not.toHaveBeenCalled()
  })

  it('reports the current dirty state to a replacement parent callback', () => {
    const firstCallback = vi.fn()
    const nextCallback = vi.fn()
    mount(vi.fn(async () => true), firstCallback)
    act(() => {
      guard().setCellDirty(0, 1, 'pending')
    })
    rendered!.rerender(createElement(Probe, { confirmDiscard: vi.fn(async () => true), onDirtyChange: nextCallback }))

    expect(nextCallback).toHaveBeenLastCalledWith(true)
  })

  it('releases the confirmation lock when confirmation itself fails', async () => {
    const failure = new Error('confirmation failed')
    const confirmDiscard = vi.fn()
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce(true)
    const action = vi.fn()
    mount(confirmDiscard)
    act(() => {
      guard().setCellDirty(0, 1, 'pending')
    })

    await act(async () => {
      await expect(guard().guardAction(action)).rejects.toBe(failure)
    })
    let allowed = false
    await act(async () => {
      allowed = await guard().guardAction(action)
    })
    expect(allowed).toBe(true)
    expect(action).toHaveBeenCalledTimes(1)
  })

  it('propagates action failures instead of silently swallowing them', async () => {
    const failure = new Error('reload failed')
    mount()
    await act(async () => {
      await expect(guard().guardAction(() => Promise.reject(failure))).rejects.toBe(failure)
    })
  })

  it('reports clean when unmounted with pending edits', () => {
    const onDirtyChange = vi.fn()
    mount(vi.fn(async () => true), onDirtyChange)
    act(() => {
      guard().setCellDirty(0, 1, 'pending')
    })
    rendered!.unmount()
    rendered = null

    expect(onDirtyChange).toHaveBeenLastCalledWith(false)
  })
})
