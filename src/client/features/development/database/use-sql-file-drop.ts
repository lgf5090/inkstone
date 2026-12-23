import { useState, type DragEvent } from 'react'

export const MAX_SQL_DROP_BYTES = 5 * 1024 * 1024

export function isSqlFileName(name: string): boolean {
  return /\.sql$/i.test(name)
}

interface SqlDropOptions {
  onSql: (sql: string, fileName: string) => void
  onError: (message: string) => void
  tooLargeMessage: string
  unreadableMessage: string
}

export function useSqlFileDrop({ onSql, onError, tooLargeMessage, unreadableMessage }: SqlDropOptions) {
  const [dragging, setDragging] = useState(false)
  const hasFiles = (event: DragEvent) => Array.from(event.dataTransfer.types ?? []).includes('Files')

  const onDragOver = (event: DragEvent<HTMLElement>) => {
    if (!hasFiles(event)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    if (!dragging) setDragging(true)
  }

  const onDragLeave = (event: DragEvent<HTMLElement>) => {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
    setDragging(false)
  }

  const onDrop = (event: DragEvent<HTMLElement>) => {
    if (!hasFiles(event)) return
    event.preventDefault()
    setDragging(false)
    const file = Array.from(event.dataTransfer.files ?? []).find((item) => isSqlFileName(item.name))
    if (!file) return
    if (file.size > MAX_SQL_DROP_BYTES) {
      onError(tooLargeMessage)
      return
    }
    void file.text().then((text) => onSql(text, file.name)).catch(() => onError(unreadableMessage))
  }

  return { dragging, dropProps: { onDragOver, onDragLeave, onDrop } }
}