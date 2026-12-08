import { useState, type DragEvent, type RefObject } from 'react'
import type { CollectionNode } from '@shared/development/api-tester/types'
import { canMove, childrenOf } from './tree'

/** The drag in flight, shared between rows so only the dragged row and its drop target react. */
export interface CollectionDragState {
  sourceId: string | null
  overId: string | null
  position: 'before' | 'after' | 'into'
}

/**
 * Row reordering by drag, within a parent and across folders.
 *
 * A folder row is a drop target in three zones: its edges order the folder among its siblings, the
 * middle moves the dragged node inside it. A request row only orders against its own siblings, so a
 * cross-folder drop always names the folder the row lives in. Every target is checked with the same
 * `canMove` the menu uses, which is what keeps a folder from being dropped inside itself.
 */
export function useCollectionDrag({
  node,
  allNodes,
  dragState,
  onReorder,
  onMove,
}: {
  node: CollectionNode
  allNodes: readonly CollectionNode[]
  dragState: RefObject<CollectionDragState>
  onReorder: (parentId: string | null, orderedIds: string[]) => void
  onMove: (id: string, parentId: string | null) => void
}) {
  const [dropPosition, setDropPosition] = useState<'before' | 'after' | 'into' | null>(null)

  const resetDrag = () => {
    dragState.current.sourceId = null
    dragState.current.overId = null
    dragState.current.position = 'after'
    setDropPosition(null)
  }

  /** Which zone of the hovered row the pointer is in. */
  const zoneOf = (event: DragEvent<HTMLDivElement>, target: CollectionNode): 'before' | 'after' | 'into' => {
    const rect = event.currentTarget.getBoundingClientRect()
    if (target.type !== 'folder') {
      return event.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
    }
    // A row with no measured height tells nothing about where inside it the pointer is; moving into
    // the folder is the only reading that still does what the reader asked.
    if (rect.height <= 0) return 'into'
    const edge = rect.height / 4
    if (event.clientY < rect.top + edge) return 'before'
    if (event.clientY > rect.bottom - edge) return 'after'
    return 'into'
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
    if (!source) return
    const position = zoneOf(event, node)
    const parentId = position === 'into' ? node.id : node.parentId
    // A drop that would put a folder inside itself, or below the depth ceiling, is not a target.
    if (!canMove(allNodes, source.id, parentId)) return
    event.preventDefault()
    drag.overId = node.id
    drag.position = position
    setDropPosition(position)
  }

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    const drag = dragState.current
    if (!drag.sourceId || !drag.overId) return
    event.preventDefault()
    const source = allNodes.find((entry) => entry.id === drag.sourceId)
    const target = allNodes.find((entry) => entry.id === drag.overId)
    if (!source || !target) {
      resetDrag()
      return
    }

    if (drag.position === 'into') {
      if (target.type !== 'folder' || !canMove(allNodes, source.id, target.id)) {
        resetDrag()
        return
      }
      onMove(source.id, target.id)
      resetDrag()
      return
    }

    const parentId = target.parentId
    if (!canMove(allNodes, source.id, parentId)) {
      resetDrag()
      return
    }
    if (source.parentId !== parentId) onMove(source.id, parentId)
    const ids = childrenOf(allNodes, parentId).map((entry) => entry.id).filter((id) => id !== source.id)
    const index = ids.indexOf(target.id)
    if (index === -1) {
      resetDrag()
      return
    }
    ids.splice(index + (drag.position === 'after' ? 1 : 0), 0, source.id)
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
