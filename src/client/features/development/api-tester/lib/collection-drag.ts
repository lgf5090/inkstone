import { useState, type DragEvent, type RefObject } from 'react'
import type { CollectionNode } from '@shared/development/api-tester/types'
import { childrenOf } from './tree'

/** The drag in flight, shared between rows so only the dragged row and its drop target react. */
export interface CollectionDragState {
  sourceId: string | null
  overId: string | null
  position: 'before' | 'after'
}

/**
 * Row reordering by drag: a row can only be dropped between its own siblings, so a drag never turns
 * into a move between folders (that is what the "Move to" submenu is for).
 */
export function useCollectionDrag({
  node,
  allNodes,
  dragState,
  onReorder,
}: {
  node: CollectionNode
  allNodes: readonly CollectionNode[]
  dragState: RefObject<CollectionDragState>
  onReorder: (parentId: string | null, orderedIds: string[]) => void
}) {
  const [dropPosition, setDropPosition] = useState<'before' | 'after' | null>(null)

  const resetDrag = () => {
    dragState.current.sourceId = null
    dragState.current.overId = null
    dragState.current.position = 'after'
    setDropPosition(null)
  }

  const onDragStart = (event: DragEvent<HTMLDivElement>) => {
    dragState.current.sourceId = node.id
    dragState.current.overId = null
    dragState.current.position = 'after'
    if (!event.dataTransfer) return
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', node.id)
  }

  const onDragOver = (event: DragEvent<HTMLDivElement>) => {
    const drag = dragState.current
    if (!drag.sourceId || drag.sourceId === node.id) return
    const source = allNodes.find((entry) => entry.id === drag.sourceId)
    if (!source || source.parentId !== node.parentId) return
    event.preventDefault()
    const rect = event.currentTarget.getBoundingClientRect()
    const position = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
    drag.overId = node.id
    drag.position = position
    setDropPosition(position)
  }

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    const drag = dragState.current
    if (!drag.sourceId || !drag.overId) return
    event.preventDefault()
    const source = allNodes.find((entry) => entry.id === drag.sourceId)
    const parentId = source?.parentId ?? null
    const target = allNodes.find((entry) => entry.id === drag.overId)
    if (!source || !target || target.parentId !== parentId) {
      resetDrag()
      return
    }
    const ids = childrenOf(allNodes, parentId).map((entry) => entry.id)
    const from = ids.indexOf(source.id)
    const to = ids.indexOf(target.id)
    if (from === -1 || to === -1) {
      resetDrag()
      return
    }
    ids.splice(from, 1)
    const insertAt = ids.indexOf(target.id) + (drag.position === 'after' ? 1 : 0)
    ids.splice(insertAt, 0, source.id)
    onReorder(parentId, ids)
    resetDrag()
  }

  return {
    dropPosition,
    dragHandlers: {
      onDragStart,
      onDragOver,
      onDragLeave: (event: DragEvent<HTMLDivElement>) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropPosition(null)
      },
      onDrop,
      onDragEnd: resetDrag,
    },
  }
}
