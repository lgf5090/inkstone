/**
 * Copying one side of a change over the other.
 *
 * A hunk names the changed line interval on each side; applying it swaps the target interval for
 * the source interval's lines and hands back the whole target document, which the caller stores so
 * the comparison re-runs. Pure text in, text out, so it can be tested without an editor.
 */
import { splitLines } from '@shared/tools/compare/engine'
import type { DiffHunk, TextDiffResult } from '@shared/tools/compare/types'

/** 1-based inclusive interval to 0-based splice arguments; an empty interval is a pure insertion. */
function spliceArgs(hunk: DiffHunk, side: 'left' | 'right'): { start: number; count: number } {
  const from = side === 'left' ? hunk.leftStart : hunk.rightStart
  const to = side === 'left' ? hunk.leftEnd : hunk.rightEnd
  return { start: Math.max(0, from - 1), count: Math.max(0, to - from + 1) }
}

/** The target side's text after replacing its lines in this hunk with the source side's lines. */
export function applyHunkToSide(
  diff: Pick<TextDiffResult, 'hunks'>,
  hunkIndex: number,
  targetText: string,
  direction: 'left-to-right' | 'right-to-left',
  ignoreLineEndings: boolean,
): string | null {
  const hunk = diff.hunks[hunkIndex]
  if (!hunk) return null
  const sourceSide = direction === 'left-to-right' ? 'left' : 'right'
  const targetSide = direction === 'left-to-right' ? 'right' : 'left'
  // The diff's lines are the comparison's own lines; to copy source lines faithfully we read them
  // from the hunk rows, which carry the original text of each side.
  const incoming = hunk.rows
    .filter((row) => row.kind !== 'same' && (sourceSide === 'left' ? row.leftNo !== null : row.rightNo !== null))
    .map((row) => (sourceSide === 'left' ? row.leftText : row.rightText))
  return replaceLines(targetText, targetSide, hunk, incoming, ignoreLineEndings)
}

function replaceLines(
  targetText: string,
  targetSide: 'left' | 'right',
  hunk: DiffHunk,
  incoming: readonly string[],
  ignoreLineEndings: boolean,
): string {
  const lines = splitLines(targetText, ignoreLineEndings)
  const { start, count } = spliceArgs(hunk, targetSide)
  const at = Math.min(lines.length, start)
  // For a pure insertion on this side the anchor sits before a line; clamp count to what exists.
  const remove = Math.min(count, Math.max(0, lines.length - at))
  lines.splice(at, remove, ...incoming)
  return lines.join('\n')
}