/**
 * Records one settled comparison in the statistics ledger.
 *
 * The ledger is a convenience, never a gate: a failure to write it is swallowed. A run is only sent
 * once the inputs have been stable for a moment, so the brief mismatched pair while a second large
 * file decodes is not counted as a comparison the reader never saw.
 */
import { useEffect, useRef } from 'react'
import type { CompareKind } from '@shared/tools/compare/types'
import { compareApi } from '../api'

export interface RunRecord {
  kind: CompareKind
  mode: string
  leftName: string | null
  rightName: string | null
  leftBytes: number
  rightBytes: number
  identical: boolean
  addedLines?: number
  removedLines?: number
  changedBlocks?: number
  /** Options or view choices that change what is being compared; a change is a new run. */
  optionsKey?: string
}

const SETTLE_MS = 900

function extensionOf(name: string | null): string | null {
  if (!name) return null
  const match = /\.([A-Za-z0-9]{1,8})$/.exec(name.trim())
  return match ? match[1]!.toLowerCase() : null
}

export function useRecordRun(input: RunRecord, enabled = true): void {
  const inputRef = useRef(input)
  inputRef.current = input
  const startRef = useRef(performance.now())
  const recorded = useRef('')
  const upstream = [
    input.kind,
    input.mode,
    input.leftName ?? '',
    input.rightName ?? '',
    input.leftBytes,
    input.rightBytes,
    input.optionsKey ?? '',
  ].join('|')
  const previousUpstream = useRef(upstream)
  if (previousUpstream.current !== upstream) {
    previousUpstream.current = upstream
    startRef.current = performance.now()
  }
  const key = `${upstream}|${input.identical ? 1 : 0}|${input.addedLines ?? 0}|${input.removedLines ?? 0}|${input.changedBlocks ?? 0}`

  useEffect(() => {
    if (!enabled) return
    if (!key || recorded.current === key) return
    const handle = window.setTimeout(() => {
      if (recorded.current === key) return
      recorded.current = key
      const current = inputRef.current
      const duration = Math.min(3_600_000, Math.max(0, Math.round(performance.now() - startRef.current)))
      void compareApi.recordRun({
        kind: current.kind,
        mode: current.mode,
        left_name: current.leftName,
        right_name: current.rightName,
        left_ext: extensionOf(current.leftName),
        right_ext: extensionOf(current.rightName),
        added_lines: current.addedLines ?? 0,
        removed_lines: current.removedLines ?? 0,
        changed_blocks: current.changedBlocks ?? 0,
        identical: current.identical,
        left_bytes: current.leftBytes,
        right_bytes: current.rightBytes,
        duration_ms: duration,
      }).catch(() => {
        // The ledger is a convenience; a failed write must never block a comparison the reader can see.
      })
    }, SETTLE_MS)
    return () => window.clearTimeout(handle)
  }, [key, enabled])
}