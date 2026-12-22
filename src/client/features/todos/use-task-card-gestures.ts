import type * as React from 'react'
import { useEffect, useRef, useState } from 'react'
import type { TodoTask } from '@shared/todos/model'
import { LONG_PRESS_MS, pressTravelled } from './task-card-support'

export function useTaskCardGestures({ task, updateTask, toggleSelected }: {
  task: TodoTask
  updateTask: (id: string, patch: { title?: string }) => Promise<unknown>
  toggleSelected: (id: string) => void
}) {
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const suppressOpen = useRef(false)

  useEffect(() => () => {
    if (pressTimer.current) clearTimeout(pressTimer.current)
  }, [])

  const cancelLongPress = (): void => {
    if (!pressTimer.current) return
    clearTimeout(pressTimer.current)
    pressTimer.current = null
  }

  const startLongPress = (event: React.PointerEvent<HTMLButtonElement>): void => {
    // A mouse uses Command/Ctrl-click; its pointer-down must not arm a timer that a slow click would
    // turn into a selection.
    if (event.pointerType === 'mouse') return
    suppressOpen.current = false
    cancelLongPress()
    pressTimer.current = setTimeout(() => {
      pressTimer.current = null
      suppressOpen.current = true
      toggleSelected(task.id)
    }, LONG_PRESS_MS)
  }

  const [titleOpen, setTitleOpen] = useState(false)
  const [titleDraft, setTitleDraft] = useState('')
  const titleRef = useRef<HTMLButtonElement>(null)
  /** Where a press on the title landed, or null once the pointer has left it. */
  const titlePress = useRef<{ x: number; y: number } | null>(null)
  /** Whether that press had already travelled before the release was read. */
  const titleMoved = useRef(false)
  /** The box closed under the reader's hands, so the row's title takes the caret back. */
  const caretToTitle = useRef(false)

  useEffect(() => {
    if (titleOpen || !caretToTitle.current) return
    caretToTitle.current = false
    titleRef.current?.focus()
  }, [titleOpen])

  const openTitleBox = (): void => {
    caretToTitle.current = true
    setTitleDraft(task.title)
    setTitleOpen(true)
  }

  /**
   * The write the box leaves with: Enter, or walking away from it.
   *
   * Escape unmounts the field before it can blur, so the two exits cannot both answer one gesture.
   * A blank or unchanged title writes nothing — the row keeps the name it had rather than sending an
   * empty one the server would have to refuse.
   */
  const commitTitle = (): void => {
    if (!titleOpen) return
    caretToTitle.current = true
    setTitleOpen(false)
    const next = titleDraft.trim()
    if (next && next !== task.title) void updateTask(task.id, { title: next })
  }

  const closeTitleBox = (): void => {
    caretToTitle.current = true
    setTitleOpen(false)
  }

  const titlePointerDown = (event: React.PointerEvent<HTMLButtonElement>): void => {
    titlePress.current = { x: event.clientX, y: event.clientY }
    titleMoved.current = false
    startLongPress(event)
  }

  const titlePointerMove = (event: React.PointerEvent<HTMLButtonElement>): void => {
    // Once the pointer is past the threshold the gesture is decided, whatever the release reports.
    if (!pressTravelled(titlePress.current, event)) return
    titleMoved.current = true
    cancelLongPress()
  }

  const titlePointerOff = (): void => {
    cancelLongPress()
    titlePress.current = null
  }

  return {
    suppressOpen, cancelLongPress, startLongPress, titleOpen, titleDraft, setTitleDraft,
    titleRef, titlePress, titleMoved, openTitleBox, commitTitle, closeTitleBox,
    titlePointerDown, titlePointerMove, titlePointerOff, pressTimer,
  }
}
