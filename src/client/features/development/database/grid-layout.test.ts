// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { loadGridLayout, saveGridLayout, loadHiddenColumns, saveHiddenColumns } from './grid-layout'

afterEach(() => {
  localStorage.clear()
})

describe('grid layout persistence', () => {
  it('stores widths and pinned columns by name so a reorder keeps them', () => {
    saveGridLayout('conn:users', ['id', 'email'], { 0: 220, 1: 90 }, new Set([1]))
    expect(loadGridLayout('conn:users', ['email', 'id'])).toEqual({
      widths: { 0: 90, 1: 220 },
      pinned: new Set([0]),
    })
  })

  it('drops columns that no longer exist and clamps invalid widths', () => {
    saveGridLayout('conn:users', ['id', 'email'], { 0: 5_000 }, new Set([0]))
    expect(loadGridLayout('conn:users', ['id', 'email'])).toEqual({
      widths: { 0: 600 },
      pinned: new Set([0]),
    })
    expect(loadGridLayout('conn:users', ['email'])).toEqual({ widths: {}, pinned: new Set() })
  })

  it('round-trips hidden columns by name', () => {
    saveHiddenColumns('conn:users', ['id', 'email', 'note'], new Set([1, 2]))
    expect(loadHiddenColumns('conn:users', ['note', 'id', 'email'])).toEqual(new Set([0, 2]))
    expect(loadHiddenColumns('missing', ['id'])).toEqual(new Set())
  })
})
