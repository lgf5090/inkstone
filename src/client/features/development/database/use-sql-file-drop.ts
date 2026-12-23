import { useState, type DragEvent } from 'react'

export const MAX_SQL_DROP_BYTES = 5 * 1024 * 1024

export function isSqlFileName(name: string): boolean {
  return /\.sql$/i.test(name)
}

export type SqlFileReadResult =
  | { ok: true; text: string; fileName: string }
  | { ok: false; reason: 'type' | 'too_large' | 'unreadable' }

export async function readSqlFile(file: Pick<File, 'name' | 'size' | 'text'>, maxBytes = MAX_SQL_DROP_BYTES): Promise<SqlFileReadResult> {
  if (!isSqlFileName(file.name)) return { ok: false, reason: 'type' }
  if (file.size > maxBytes) return { ok: false, reason: 'too_large' }
  try {
    const text = await file.text()
    return { ok: true, text, fileName: file.name }
  } catch {
    return { ok: false, reason: 'unreadable' }
  }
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
    void readSqlFile(file).then((result) => {
      if (result.ok) onSql(result.text, result.fileName)
      else if (result.reason === 'too_large') onError(tooLargeMessage)
      else if (result.reason === 'unreadable') onError(unreadableMessage)
    })
  }

  return { dragging, dropProps: { onDragOver, onDragLeave, onDrop } }
}