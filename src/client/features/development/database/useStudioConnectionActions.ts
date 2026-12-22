/** Database studio connection favorite, pin, and sort actions. */
import { moveItem, sortConnections } from './studio-app-support'
import { saveConnectionOrder, updateConnectionFlags } from './api'
import type { DatabaseConnectionView } from '@shared/development/database/types'
import type { Dispatch, SetStateAction } from 'react'

interface StudioConnectionActionsParams {
  connections: DatabaseConnectionView[]
  setConnections: Dispatch<SetStateAction<DatabaseConnectionView[]>>
  notifyError: (message: string) => void
}

export function useStudioConnectionActions({
  connections,
  setConnections,
  notifyError,
}: StudioConnectionActionsParams) {
  const handleFlags = async (connection: DatabaseConnectionView, flags: { isFavorite?: boolean; isPinned?: boolean }) => {
    const next = { ...connection, ...flags }
    setConnections((current) => sortConnections(current.map((entry) => entry.id === connection.id ? next : entry)))
    try {
      const saved = await updateConnectionFlags(connection.id, flags)
      setConnections((current) => sortConnections(current.map((entry) => entry.id === saved.id ? saved : entry)))
    } catch (error) {
      setConnections((current) => sortConnections(current.map((entry) => entry.id === connection.id ? connection : entry)))
      notifyError(error instanceof Error ? error.message : String(error))
    }
  }

  const saveOrder = async (next: DatabaseConnectionView[]) => {
    const previous = connections
    setConnections(next)
    try {
      await saveConnectionOrder(next.map((connection) => connection.id))
    } catch (error) {
      setConnections(previous)
      notifyError(error instanceof Error ? error.message : String(error))
    }
  }

  const handleReorder = (sourceId: string, targetId: string) => {
    const from = connections.findIndex((connection) => connection.id === sourceId)
    const to = connections.findIndex((connection) => connection.id === targetId)
    if (from < 0 || to < 0) return
    void saveOrder(moveItem(connections, from, to))
  }

  const handleMove = (id: string, direction: 'up' | 'down') => {
    const index = connections.findIndex((connection) => connection.id === id)
    if (index < 0) return
    const target = direction === 'up' ? index - 1 : index + 1
    if (target < 0 || target >= connections.length) return
    void saveOrder(moveItem(connections, index, target))
  }

  return { handleFlags, handleReorder, handleMove }
}
