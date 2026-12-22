/** Drag, ordering and time helpers for the to-do card. */
import { useCallback, useMemo } from 'react'
import { t } from '../../lib/i18n'
import { api } from '../../lib/api'
import { useMediaQuery, useNow } from '../../lib/hooks'
import { useUi } from '../../store/ui'
import { useTodos } from './store'
import { toPlainText } from '@shared/markdown-utils'
import { isTaskOpen } from '@shared/todos/status'
import type { TodoTask } from '@shared/todos/model'
/** How long a finger has to stay down before the row joins a selection instead of opening. */
export const LONG_PRESS_MS = 500

/**
 * The whole of the consumption bar, as the share a reader reads.
 *
 * A percentage rather than a fraction because the value is handed to the layout as the width of a
 * strip: `100` is "the plan is spent", and a running row past its plan is clamped to it rather than
 * being allowed to overflow the row it belongs to.
 */
export const ESTIMATE_BAR_FULL = 100

/**
 * How far a press on the title may travel before it is the drag the row is draggable for.
 *
 * Without it the two gestures are the same gesture: a browser reports a drag as a release, and a
 * pointer that moved 30px to reach the next row would otherwise leave a title box open on the way.
 * Five pixels is the width that reads as a slip rather than a shake of the finger, and the reference
 * app draws its line at the same place.
 */
export const TITLE_DRAG_THRESHOLD_PX = 5

/**
 * Whether a release happened far enough from where the press landed to have been a drag.
 *
 * An event with no pointer at all — a keypress reaching the control as a click — has no place to have
 * travelled from, and so has moved none.
 */
export function pressTravelled(origin: { x: number; y: number } | null, event: { clientX: number; clientY: number }): boolean {
  if (!origin) return false
  if (!Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return false
  return Math.abs(event.clientX - origin.x) > TITLE_DRAG_THRESHOLD_PX
    || Math.abs(event.clientY - origin.y) > TITLE_DRAG_THRESHOLD_PX
}

/** What a dragged task carries. The note tree uses the same shape for the same reason. */
export const TODO_DRAG_TYPE = 'application/x-inkstone-todo'

/**
 * The pointer a drag is worth drawing for.
 *
 * One spelling, shared by every surface in this feature that asks the question — a card deciding whether
 * to make itself draggable, the board deciding whether to draw a column's drop bands, the organizer
 * deciding which rows may be picked up. A phone gets the menus instead, so a second copy of the string
 * is a second answer to the same question the first time a device reports the two halves differently.
 */
export const FINE_POINTER_QUERY = '(hover: hover) and (pointer: fine)'

/**
 * What a dragged *group* of them carries, beside the row under the pointer.
 *
 * Its own format rather than a second id in the first, because every surface that answers a drop today
 * reads one task id and would take a list for a name. A drag that started on an unpicked row writes
 * nothing here at all.
 */
export const TODO_DRAG_GROUP_TYPE = 'application/x-inkstone-todo-group'

/** Whether a drag over this surface is one of ours rather than a file from the desktop. */
export function isTodoTaskDrag(event: React.DragEvent): boolean {
  return Array.from(event.dataTransfer.types).includes(TODO_DRAG_TYPE)
}

/** Whether a drag is carrying files from outside the page — the other half of the same drop event. */
export function isFileDrag(event: React.DragEvent): boolean {
  return Array.from(event.dataTransfer.types).includes('Files')
}

/** The files a drop is carrying, or nothing for a drag this page wrote itself. */
export function droppedFiles(event: React.DragEvent): File[] {
  return Array.from(event.dataTransfer.files ?? [])
}

/** The task a drop is carrying, or an empty string for a drag that is not ours. */
export function readTodoTaskDrag(event: React.DragEvent): string {
  return event.dataTransfer.getData(TODO_DRAG_TYPE)
}

/**
 * The group a drag wrote, or nothing for a bag that is not ours.
 *
 * A payload that will not parse is not a group: the caller falls back to the single id every task drag
 * carries, so a hand-edited or third-party bag moves the one row it names rather than none of them, and
 * says nothing about it.
 */
export function parseCarriedGroup(carried: string): string[] {
  try {
    const parsed: unknown = JSON.parse(carried)
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is string => typeof entry === 'string')
      : []
  } catch {
    return []
  }
}

/**
 * Every task id a drop is carrying, in the order the drag wrote them.
 *
 * The picked group when the drag started on a row that was picked, and the one row underneath when it
 * did not — which is why a destination never has to ask which kind of drag it was handed.
 */
export function readTodoTaskDropIds(event: React.DragEvent): string[] {
  const single = event.dataTransfer.getData(TODO_DRAG_TYPE)
  const carried = event.dataTransfer.getData(TODO_DRAG_GROUP_TYPE)
  if (carried) {
    const group = parseCarriedGroup(carried)
    if (group.length > 0) return group
  }
  return single ? [single] : []
}

export function pickedTodoGroup(taskId: string, rows: readonly TodoTask[] = useTodos.getState().tasks): string[] {
  const state = useTodos.getState()
  if (!state.selectedIds.has(taskId)) return []
  const group = rows.filter((entry) => state.selectedIds.has(entry.id)).map((entry) => entry.id)
  // A group of one is the single row it always was, and "Move 1 items" is not a promise worth painting.
  return group.length > 1 ? group : []
}

/** Where the pointer holds the group's label, so it does not sit under the finger and vanish. */
export const DRAG_GHOST_ANCHOR_PX = 12

/**
 * How wide one level of the tree's gutter is, in pixels.
 *
 * Four levels is what the store allows a row to sit at (`MAX_TASK_TREE_DEPTH`), and at the narrowest
 * supported width 14px times three indents still leaves the title the room to wrap in. It is a runtime
 * value on one element rather than a class because the depth is per row and the alternative is four
 * padding utilities competing with the row's own `px-2`.
 */
export const TREE_INDENT_PX = 14

/**
 * The count a picked group wears while it is in the air.
 *
 * A browser paints a drag's ghost from a node the page holds, not from the row it photographed, so the
 * node is made for the gesture and taken away when the gesture ends: left in the document it is a
 * fragment of a finished drag nobody finished. It is parked outside the window rather than hidden,
 * because a node nothing lays out gives the browser nothing to draw.
 */
export function appendGroupDragImage(count: number): HTMLElement {
  const node = document.createElement('div')
  node.setAttribute('data-todo-drag-ghost', '')
  node.setAttribute('aria-hidden', 'true')
  node.className = [
    'fixed top-0 -left-[10000px]',
    'flex items-center gap-1.5 rounded-[var(--r-md)] border border-[var(--border-default)]',
    'bg-[var(--bg-overlay)] px-2 py-1 shadow-[var(--shadow-pop)]',
    'text-[length:var(--text-12)] font-medium text-[var(--text-primary)]',
  ].join(' ')
  node.textContent = t('todo.drag.move_count', { count })
  document.body.appendChild(node)
  return node
}

/**
 * One write behind both the drag and the menu.
 *
 * The listing is read again rather than patched in place: a move changes the row's list and its
 * place relative to rows this page may not have read, and the server's order is the only one that
 * can say where it landed. The API layer is the only thing touched here; no view sorts locally.
 */
export async function moveTodoTask(
  id: string,
  placement: { beforeId: string | null; listId?: string | null },
): Promise<void> {
  try {
    await api.todos.move(id, placement)
    await useTodos.getState().load()
  } catch (error) {
    useUi.getState().toast({
      title: t('todo.toast.failed'),
      description: error instanceof Error ? error.message : String(error),
      tone: 'danger',
    })
  }
}

export async function moveTodoTaskGroup(
  ids: readonly string[],
  placement: { beforeId: string | null; listId?: string | null },
): Promise<void> {
  for (const id of ids) await moveTodoTask(id, placement)
}

/**
 * The rows a manual order may move this one between, in the order the page read them.
 *
 * One function answers this because two questions depend on the same answer: the card's up and down
 * name a visible neighbour, and a keyboard jump to the top or the bottom has to land on the very same
 * row. The order is walked over the work the reader still owes — which is why a finished task answers
 * with nothing rather than with the open rows it sits above, and why the question is asked of the open
 * set twice rather than as one negation of `done`: a status that belongs to neither set has no place
 * in a manual order either, and that has to be the reading rather than the leftover.
 */
export function openTaskSiblings(tasks: readonly TodoTask[], task: TodoTask): TodoTask[] {
  if (!isTaskOpen(task.status)) return []
  return tasks.filter((entry) => isTaskOpen(entry.status) && entry.listId === task.listId)
}

/**
 * The order a manual arrangement is read from, as one value: which rows are open, in which collection,
 * in which place.
 *
 * It is asked once per page rather than once per row, and kept against the array it was read from,
 * because an edit to a single row is otherwise a reason to redraw every row on the screen: a memoised
 * row has nothing else to answer from, and this is the only part of it that can move under a write the
 * row itself did not take.
 */
export let openOrderCache: { rows: readonly TodoTask[], order: string } | null = null

export function openOrderOf(rows: readonly TodoTask[]): string {
  if (openOrderCache?.rows === rows) return openOrderCache.order
  const order = rows
    .filter((row) => isTaskOpen(row.status))
    .map((row) => `${row.listId ?? ''}/${row.id}`)
    .join()
  openOrderCache = { rows, order }
  return order
}

/**
 * What a card's move menu may do, and whether it may be dragged.
 *
 * The siblings are the open rows of the card's own list in the order the page read them, which is the
 * order the server read. Up and down therefore name the visible neighbour, and "move down" anchors the
 * row before the sibling *after* that neighbour — the same "before this row" grammar a drop uses.
 *
 * Picking a row up is one question and being a place another row can land beside is another, and a board
 * does not always ask them together: columns cut by status or list ask both, while a column cut by
 * priority wants its rows picked up and refuses to be an order — a hand-written place belongs to a list
 * and not to a priority. So the second ability is not a flag beside the first: it is the *presence* of
 * `onDrop` and `order`, and a surface that has neither is a row that files a field instead of a place.
 * A card that offered a gap it could not fill would be drawing a line to nowhere, and a menu that offered
 * a move that answers with the column the row is already in would be a row of grey type.
 *
 * Dragging needs a fine pointer either way: a phone gets the menu instead, which is why the controls are
 * built whether or not the pointer can drag.
 *
 * A drop may carry more than one row, and the row it lands beside is the anchor for every one of them.
 * `onDrop` is therefore called once per carried row, and one is waited for before the next is sent: sent
 * together they would reach the server in whatever order the network chose and the group would land
 * shuffled, while sent one after the other they take the same anchor in the order they left.
 * A control that answers at once — a column that only re-files a field — has no `onDrop` at all, and the
 * row's own drop then stands down so the surface behind it hears the drag instead.
 */
export interface TaskMoveControls {
  dragEnabled: boolean
  /** Place one carried row before this one (`after` false) or after it. Absent where order is not the reader's. */
  onDrop?: (draggedId: string, after: boolean) => void | Promise<void>
  /** The two manual moves and the neighbours they swap with. Absent for the same reason `onDrop` is. */
  order?: { up: boolean, down: boolean, moveUp: () => void, moveDown: () => void }
  onMoveToList: (listId: string | null) => void
}

export function useTaskMoves(enabled: boolean): (task: TodoTask) => TaskMoveControls | null {
  const finePointer = useMediaQuery(FINE_POINTER_QUERY)
  /**
   * The order these controls write against, as one string: which rows are open, in which collection,
   * in which place.
   *
   * A row's neighbours are all the controls answer from, so the listing is not subscribed to as an array:
   * a write that moved none of the three — a rename, a star, a due date — leaves this value equal, which
   * is what a subscription compares, and every memoised row on the page then stands down instead of
   * rebuilding a menu it did not change.
   */
  const openOrder = useTodos((state) => openOrderOf(state.tasks))
  return useCallback((task: TodoTask): TaskMoveControls | null => {
    if (!enabled) return null
    const tasks = useTodos.getState().tasks
    const siblings = openTaskSiblings(tasks, task)
    const index = siblings.findIndex((entry) => entry.id === task.id)
    if (index < 0) return null
    // A row is never placed beside itself, and a row crossing into this one's list names that list
    // beside the anchor — which is what keeps a move from carrying the number it had where it came from
    // into the middle of where it is going.
    const placeBefore = (draggedId: string, beforeId: string | null): Promise<void> | void => {
      if (draggedId === task.id) return
      const dragged = tasks.find((entry) => entry.id === draggedId)
      if (!dragged) return
      return moveTodoTask(draggedId, {
        beforeId,
        ...(dragged.listId === task.listId ? {} : { listId: task.listId }),
      })
    }
    return {
      dragEnabled: finePointer,
      // A coarse pointer gets the menu rather than the gap line, so the ability to be landed on is
      // handed over with the pointer that can aim at it.
      ...(finePointer
        ? {
          onDrop: (draggedId: string, after: boolean) =>
            placeBefore(draggedId, after ? siblings[index + 1]?.id ?? null : task.id),
        }
        : {}),
      order: {
        up: index > 0,
        down: index < siblings.length - 1,
        moveUp: () => {
          if (index > 0) void moveTodoTask(task.id, { beforeId: siblings[index - 1]!.id })
        },
        moveDown: () => {
          if (index < siblings.length - 1) {
            void moveTodoTask(task.id, { beforeId: siblings[index + 2]?.id ?? null })
          }
        },
      },
      onMoveToList: (listId) => { void moveTodoTask(task.id, { beforeId: null, listId }) },
    }
    // The sibling walk answers from `openOrder`, which is what the row's neighbours are made of, and the
    // array is read again on every call — so the closures below are built from the order on screen.
  }, [enabled, finePointer, openOrder])
}

/** How long the row clock is held still: one minute, the smallest thing a row prints. */
export const MINUTE_MS = 60_000

/**
 * The bounds a page of rows reads against, as one object that outlives the renders inside a minute.
 *
 * The rows are memoised, and `Date.now()` taken at every render would hand every one of them a new
 * object every time, which is the leak that makes the memo never answer. A minute is the shortest
 * reading a row shows — the due date prints to the minute, and so does the plan the bar under a running
 * row pictures — so the object moves only when something a reader can see has moved, and the day end
 * moving is what redraws the page as a whole.
 */
export function useListingBounds(dayEnd: number): { dayEnd: number; now: number } {
  const now = useNow(MINUTE_MS)
  return useMemo(() => ({ dayEnd, now }), [dayEnd, now])
}

/**
 * The note as one line of plain words.
 *
 * A description is Markdown — the editor writes it and the preview renders it — so the raw text on a row
 * prints the author's syntax rather than the note: the hashes of a heading, the dash of a bullet.
 * `toPlainText()` is the reading the search index and the assistant already give the same note, so the
 * row and a search result cannot disagree about what it says. The result is handed to React as a text
 * node, which is why none of it can ever be markup.
 */
export function descriptionPreview(description: string): string {
  return toPlainText(description).replace(/\s+/g, ' ').trim()
}
