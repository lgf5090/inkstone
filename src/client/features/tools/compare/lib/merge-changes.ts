/**
 * Translating the comparison's character ranges into CodeMirror's document coordinates.
 *
 * CodeMirror normalises CRLF and lone CR line endings to `\n` when it builds a document, while the
 * comparison engine reports offsets in the original text. Passing those offsets straight to
 * `@codemirror/merge` makes the merge view throw on documents that contain CRLF; mapping them keeps
 * the override (and the line highlighting it drives) aligned with the statistics.
 */
import { Change } from '@codemirror/merge'
import type { CharChange } from '@shared/tools/compare/types'

/** The document text as CodeMirror stores it. */
export function editorText(text: string): string {
  return text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text
}

/** Maps original offsets to offsets in the normalised document, never past its end. */
export function mapEditorOffsets(text: string, offsets: readonly number[]): Map<number, number> {
  if (!text.includes('\r')) {
    const result = new Map<number, number>()
    for (const offset of offsets) result.set(offset, Math.max(0, Math.min(text.length, offset)))
    return result
  }
  const targets = [...new Set(offsets)].map((offset) => Math.max(0, Math.min(text.length, offset))).sort((a, b) => a - b)
  const mapped = new Map<number, number>()
  let target = 0
  let out = 0
  let index = 0
  const resolve = (through: number) => {
    while (target < targets.length && targets[target]! <= through) {
      mapped.set(targets[target]!, out)
      target++
    }
  }
  while (index < text.length) {
    resolve(index)
    if (text.charCodeAt(index) === 13) {
      if (text.charCodeAt(index + 1) === 10) {
        // A position between the CR and its LF names the line's content end, before the newline.
        resolve(index + 1)
        index += 2
      } else {
        index += 1
      }
    } else {
      index += 1
    }
    out += 1
  }
  resolve(text.length)
  const length = out
  return new Map(offsets.map((offset) => {
    const clamped = Math.max(0, Math.min(text.length, offset))
    return [offset, Math.min(length, mapped.get(clamped) ?? clamped)]
  }))
}

/** The engine's changes in the coordinates of the documents the merge view will build. */
export function editorChanges(left: string, right: string, changes: readonly CharChange[]): Change[] {
  if (!changes.length) return []
  const leftOffsets = changes.flatMap((change) => [change.fromA, change.toA])
  const rightOffsets = changes.flatMap((change) => [change.fromB, change.toB])
  const leftMap = mapEditorOffsets(left, leftOffsets)
  const rightMap = mapEditorOffsets(right, rightOffsets)
  return changes.map((change) => new Change(
    leftMap.get(change.fromA) ?? 0,
    leftMap.get(change.toA) ?? 0,
    rightMap.get(change.fromB) ?? 0,
    rightMap.get(change.toB) ?? 0,
  ))
}