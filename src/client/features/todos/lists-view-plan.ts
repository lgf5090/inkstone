

import { type TaskListEntry } from './store'

export const LIST_POSITION_STRIDE = 1000

/** The band edges of a row. A pointer nearer either edge means the gap beside that row. */
export const BAND_BEFORE_MAX = 0.28
export const BAND_AFTER_MIN = 0.72

/**
 * What a dragged list carries.
 *
 * Deliberately not `TODO_DRAG_TYPE`: that one holds a task id and ends up in `api.todos.move`, so a
 * row that answered it would send a list id down a task's route. The note tree, the folder tree and
 * the tag rail each name their own format for the same reason.
 */
export const TODO_LIST_DRAG_TYPE = 'application/x-inkstone-todo-list'

/** Whether a drag over this surface is one of ours rather than a task, a file or a note. */
export function isTodoListDrag(event: React.DragEvent): boolean {
  return Array.from(event.dataTransfer.types).includes(TODO_LIST_DRAG_TYPE)
}

/** Where a drop lands against the row the pointer is over. */
export type ListDropPlacement = 'before' | 'inside' | 'after'

/** One row's write: the slot it now holds, and its container when the drop crossed one. */
export interface ListPositionWrite {
  id: string
  position: number
  parentId?: string | null
}

/**
 * The band a pointer sits in over one row.
 *
 * A row that can hold another list gets the middle band, which is the only way to say "into it"
 * without a second control; a nested row has nothing to hold, so its middle belongs to whichever
 * half the pointer is nearer.
 */
export function listDropPlacement(ratio: number, canHold: boolean): ListDropPlacement {
  if (ratio < BAND_BEFORE_MAX) return 'before'
  if (ratio > BAND_AFTER_MIN) return 'after'
  if (canHold) return 'inside'
  return ratio < 0.5 ? 'before' : 'after'
}

/** The page split the way it is drawn: roots in their stored order, and under each its children. */
export function splitLists(lists: readonly TaskListEntry[]) {
  const ids = new Set(lists.map((list) => list.id))
  const roots: TaskListEntry[] = []
  const children = new Map<string, TaskListEntry[]>()
  const parent = new Map<string, string | null>()
  for (const list of lists) {
    // A parent that is not on this page — archived, or gone — reads as top level, which is what the
    // tree draws.
    const held = list.parentId && ids.has(list.parentId) ? list.parentId : null
    parent.set(list.id, held)
    if (held === null) {
      roots.push(list)
      continue
    }
    const bucket = children.get(held)
    if (bucket) bucket.push(list)
    else children.set(held, [list])
  }
  return {
    roots,
    children,
    parentOf: (id: string): string | null => parent.get(id) ?? null,
    groupOf: (id: string | null): TaskListEntry[] => (id === null ? roots : children.get(id) ?? []),
  }
}

/** How the tree reads once each row holds the position the planner gave it. */
export function flatten(roots: readonly TaskListEntry[], children: ReadonlyMap<string, TaskListEntry[]>): TaskListEntry[] {
  const ordered: TaskListEntry[] = []
  for (const root of roots) {
    ordered.push(root)
    for (const child of children.get(root.id) ?? []) ordered.push(child)
  }
  return ordered
}

/**
 * The gap one drop opens, as the writes the route needs.
 *
 * Answers `null` for a drop the one-level grouping refuses, and `[]` for a legal drop that lands
 * where the row already sits — the caller writes nothing for either, and the row paints no line for
 * the first. Positions are re-derived from the order rather than folded between neighbours, because
 * the column is an integer; only the rows whose slot actually changed are returned, so a short move
 * costs two writes rather than one per list.
 */
export function planListDrop(
  lists: readonly TaskListEntry[],
  draggedId: string,
  targetId: string,
  placement: ListDropPlacement,
): ListPositionWrite[] | null {
  // The shelf is not part of the order: a put-away list is drawn in its own section and takes no
  // slot, so it is neither end of a drop.
  const live = lists.filter((list) => list.archivedAt === null)
  const dragged = live.find((list) => list.id === draggedId)
  const target = live.find((list) => list.id === targetId)
  if (!dragged || !target || dragged.id === target.id) return null

  const tree = splitLists(live)
  const from = tree.parentOf(dragged.id)
  const heldByDragged = tree.groupOf(dragged.id).length

  let to: string | null
  let slot: 'end' | ListDropPlacement
  if (placement === 'inside') {
    // Only a top-level row has a middle band to aim at.
    if (tree.parentOf(target.id) !== null) return null
    to = target.id
    slot = 'end'
  } else {
    to = tree.parentOf(target.id)
    slot = placement
  }
  // The route's own two refusals, so a drag never offers a drop that would answer 400: a container
  // cannot move under another list, and no list can move under its own child.
  if (to === dragged.id) return null
  if (to !== null && heldByDragged > 0) return null

  // Take the row out before measuring the gap, or a move down within its own group would land one
  // slot further than the reader pointed at.
  const source = tree.groupOf(from)
  const leaving = source.findIndex((entry) => entry.id === dragged.id)
  if (leaving >= 0) source.splice(leaving, 1)

  const destination = to === null ? tree.roots : (tree.children.get(to) ?? [])
  if (to !== null) tree.children.set(to, destination)
  if (slot === 'end') destination.push(dragged)
  else {
    const landing = destination.findIndex((entry) => entry.id === target.id)
    if (landing < 0) return null
    destination.splice(slot === 'before' ? landing : landing + 1, 0, dragged)
  }

  const changedParent = to !== from
  const writes: ListPositionWrite[] = []
  flatten(tree.roots, tree.children).forEach((entry, index) => {
    const position = (index + 1) * LIST_POSITION_STRIDE
    const parentId = entry.id === dragged.id && changedParent ? to : undefined
    if (entry.position !== position || parentId !== undefined) {
      writes.push({ id: entry.id, position, ...(parentId === undefined ? {} : { parentId }) })
    }
  })
  return writes
}

/**
 * The same move without a pointer: one row past its own neighbour.
 *
 * `up` and `down` stay inside the group the row is drawn in, which is the group the reader sees: a
 * child's neighbour above it is its own container on screen, and swapping with that would be a
 * re-parent dressed up as a reorder. Moving out of a container is what its grouping submenu is for.
 */
export function planListMove(
  lists: readonly TaskListEntry[],
  id: string,
  direction: 'up' | 'down',
): ListPositionWrite[] | null {
  const live = lists.filter((list) => list.archivedAt === null)
  if (!live.some((list) => list.id === id)) return null
  const tree = splitLists(live)
  const group = tree.groupOf(tree.parentOf(id))
  const index = group.findIndex((entry) => entry.id === id)
  if (index < 0) return null
  const neighbour = direction === 'up' ? group[index - 1] : group[index + 1]
  if (!neighbour) return null
  return planListDrop(live, id, neighbour.id, direction === 'up' ? 'before' : 'after')
}

/**
 * The grouping submenu's move, in the drag's arithmetic.
 *
 * Picking a new parent has to land the list at the end of the group it joins: a bare `parentId`
 * write leaves the row's global position where the old group put it, and the flat re-sort then
 * reads as an arbitrary slot. `inside` is exactly "append to that container" and beside the last
 * root is "append to the top level", so this runs the planner a drop runs rather than a second one.
 * Answers null for a move that changes nothing — the row already sits under the picked list — and
 * for one the grouping refuses. The parent write is forced onto the row even when the display
 * order never shifted, because a pointer the page does not draw (an archived parent) still moves.
 */
export function planListReparent(
  lists: readonly TaskListEntry[],
  id: string,
  nextParentId: string | null,
): ListPositionWrite[] | null {
  const live = lists.filter((list) => list.archivedAt === null)
  const dragged = live.find((list) => list.id === id)
  if (!dragged) return null
  if ((dragged.parentId ?? null) === nextParentId) return null
  const tree = splitLists(live)
  let writes: ListPositionWrite[] | null
  if (nextParentId !== null) {
    writes = planListDrop(live, id, nextParentId, 'inside')
  } else {
    const lastRoot = tree.roots.filter((root) => root.id !== id).at(-1)
    writes = lastRoot ? planListDrop(live, id, lastRoot.id, 'after') : []
  }
  if (writes === null) return null
  const moved = writes.find((write) => write.id === id)
  if (!moved) return [...writes, { id, position: dragged.position, parentId: nextParentId }]
  if (moved.parentId === undefined) moved.parentId = nextParentId
  return writes
}

/** The pointer's place in the row, as the fraction the bands are cut from. */
export function pointerRatio(event: React.DragEvent<HTMLElement>): number {
  const rect = event.currentTarget.getBoundingClientRect()
  return rect.height ? (event.clientY - rect.top) / rect.height : 0.5
}

/** What one row needs to take part in a drag; absent on a row that is not a list of the page. */
export interface RowDrag {
  /** Whether this row's middle band means "into it" — true for a top-level row, false for a nested one. */
  canHold: boolean
  /** Whether this is the row in hand, which is painted through rather than hidden. */
  dragging: boolean
  onStart: (event: React.DragEvent<HTMLDivElement>) => void
  onEnd: () => void
  /** The writes a drop at that band would send, or null when the grouping refuses it. */
  plan: (band: ListDropPlacement) => ListPositionWrite[] | null
  onDrop: (band: ListDropPlacement) => void
}

/** The same two moves as the row menu, for a pointer that cannot drag. */
export interface RowMove {
  canUp: boolean
  canDown: boolean
  onUp: () => void
  onDown: () => void
}

