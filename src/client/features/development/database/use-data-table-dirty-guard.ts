import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

export type DataTableDirtyCells = Map<number, Map<number, unknown>>

export interface UseDataTableDirtyGuardOptions {
  confirmDiscard: () => Promise<boolean>
  onDirtyChange?: (dirty: boolean) => void
}

export interface UseDataTableDirtyGuardResult {
  dirty: DataTableDirtyCells
  dirtyCount: number
  isDirty: boolean
  setCellDirty(row: number, column: number, value: unknown): void
  setCellsDirty(cells: ReadonlyArray<{ row: number; column: number; value: unknown }>): void
  clearCellDirty(row: number, column: number): void
  clearDirty(): void
  guardAction(action: () => void | Promise<void>): Promise<boolean>
}

export function useDataTableDirtyGuard({
  confirmDiscard,
  onDirtyChange,
}: UseDataTableDirtyGuardOptions): UseDataTableDirtyGuardResult {
  const [dirty, setDirty] = useState<DataTableDirtyCells>(() => new Map())
  const dirtyRef = useRef(dirty)
  const confirmDiscardRef = useRef(confirmDiscard)
  const confirmationPendingRef = useRef(false)
  const onDirtyChangeRef = useRef(onDirtyChange)
  confirmDiscardRef.current = confirmDiscard
  onDirtyChangeRef.current = onDirtyChange

  const updateDirty = useCallback((update: (current: DataTableDirtyCells) => DataTableDirtyCells) => {
    const current = dirtyRef.current
    const next = update(current)
    if (next === current) return
    dirtyRef.current = next
    setDirty(next)
  }, [])

  const setCellDirty = useCallback((row: number, column: number, value: unknown) => {
    updateDirty((current) => {
      const next = new Map(current)
      const cells = new Map(next.get(row) ?? [])
      cells.set(column, value)
      next.set(row, cells)
      return next
    })
  }, [updateDirty])

  const setCellsDirty = useCallback((cells: ReadonlyArray<{ row: number; column: number; value: unknown }>) => {
    if (cells.length === 0) return
    updateDirty((current) => {
      const next = new Map(current)
      for (const cell of cells) {
        const rowCells = new Map(next.get(cell.row) ?? [])
        rowCells.set(cell.column, cell.value)
        next.set(cell.row, rowCells)
      }
      return next
    })
  }, [updateDirty])

  const clearCellDirty = useCallback((row: number, column: number) => {
    updateDirty((current) => {
      const cells = current.get(row)
      if (!cells) return current
      const next = new Map(current)
      const copy = new Map(cells)
      copy.delete(column)
      if (copy.size === 0) next.delete(row)
      else next.set(row, copy)
      return next
    })
  }, [updateDirty])

  const clearDirty = useCallback(() => {
    updateDirty((current) => current.size === 0 ? current : new Map())
  }, [updateDirty])

  const dirtyCount = useMemo(() => {
    let count = 0
    for (const cells of dirty.values()) count += cells.size
    return count
  }, [dirty])
  const isDirty = dirtyCount > 0

  useEffect(() => {
    onDirtyChange?.(isDirty)
  }, [isDirty, onDirtyChange])

  useEffect(() => () => {
    onDirtyChangeRef.current?.(false)
  }, [])

  const guardAction = useCallback(async (action: () => void | Promise<void>): Promise<boolean> => {
    if (dirtyRef.current.size === 0) {
      await action()
      return true
    }
    if (confirmationPendingRef.current) return false
    confirmationPendingRef.current = true
    let confirmed = false
    try {
      confirmed = await confirmDiscardRef.current()
    } finally {
      confirmationPendingRef.current = false
    }
    if (!confirmed) return false
    await action()
    return true
  }, [])

  return {
    dirty,
    dirtyCount,
    isDirty,
    setCellDirty,
    setCellsDirty,
    clearCellDirty,
    clearDirty,
    guardAction,
  }
}
