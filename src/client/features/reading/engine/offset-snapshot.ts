/**
 * Where each text node sits along the reading axis, captured once per layout.
 *
 * Reading the offset of every text node on every scroll frame is what made long chapters scroll
 * badly: a layout read per node, per frame. Layout only changes on a relayout, so the positions are
 * snapshotted then — and because document order and axis position agree in a laid-out chapter, the
 * lookup for a pixel limit becomes a binary search instead of a walk over every node.
 */
import type { TextIndex } from './text-index'

export interface NodeAxis {
  /** Character offset where the node's text begins. */
  start: number
  /** Pixel position along the reading axis: `offsetLeft` when paged, `offsetTop - doc.offsetTop` when scrolling. */
  axis: number
}

export interface OffsetSnapshot {
  mode: 'x' | 'y'
  points: NodeAxis[]
  /** Length of the chapter's whole text, returned when no node has moved past the limit. */
  textLength: number
}

/**
 * Snapshot each text node's axis position.
 *
 * `offsetTop` is relative to the node's offset parent, so in scroll mode the document's own top is
 * taken off to put every position in the stage's scroll coordinates.
 */
export function buildOffsetSnapshot(index: TextIndex, mode: 'x' | 'y', doc: HTMLElement): OffsetSnapshot {
  const points: NodeAxis[] = []
  const docTop = doc.offsetTop
  for (let at = 0; at < index.nodes.length; at++) {
    const element = index.nodes[at]?.parentElement
    if (!element) continue
    const axis = mode === 'y' ? element.offsetTop - docTop : element.offsetLeft
    points.push({ start: index.starts[at] ?? 0, axis })
  }
  return { mode, points, textLength: index.text.length }
}

/**
 * The offset of the first character that has not moved past `limit` — the linear scan over every node,
 * with the walk replaced by a binary search. Returns the end of the text when no node qualifies.
 */
export function offsetAtLimit(snapshot: OffsetSnapshot, limit: number): number {
  const points = snapshot.points
  let low = 0
  let high = points.length - 1
  let found = -1
  while (low <= high) {
    const middle = (low + high) >> 1
    if ((points[middle]?.axis ?? 0) + 1 >= limit) {
      found = middle
      high = middle - 1
    } else {
      low = middle + 1
    }
  }
  return found >= 0 ? points[found]?.start ?? 0 : snapshot.textLength
}