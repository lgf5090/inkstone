import type { EditorLayout, Folder, NoteSummary } from '@shared/types'
import { exportNoteAsHtml, exportNoteAsMarkdown, exportNoteAsPdf } from '../../lib/export-note'
import type { Heading } from '../../lib/markdown/renderer'

/** Headings arrive in document order, so the cursor's heading is the last one at or above it. */
export function outlineActiveSlug(headings: readonly Heading[], cursorLine: number | null): string | null {
  if (cursorLine === null || headings.length === 0) return null
  let low = 0
  let high = headings.length - 1
  let found = -1
  while (low <= high) {
    const middle = (low + high) >> 1
    if (headings[middle]!.line <= cursorLine) { found = middle; low = middle + 1 }
    else { high = middle - 1 }
  }
  return found >= 0 ? headings[found]!.slug : headings[0]!.slug
}

export function folderChainFor(folderId: string | null | undefined, folders: readonly Folder[]): Folder[] {
  const chain: Folder[] = []
  const seen = new Set<string>()
  let cursor = folderId
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor)
    const folder = folders.find((entry) => entry.id === cursor)
    if (!folder) break
    chain.unshift(folder)
    cursor = folder.parentId ?? null
  }
  return chain
}

export async function exportWorkspaceNote({
  format,
  note,
  content,
  locale,
  toast,
}: {
  format: 'md' | 'html' | 'pdf'
  note: NoteSummary
  content: string
  locale: string
  toast: (input: { title: string; description?: string; tone?: 'danger' | 'warning' | 'success' }) => void
}): Promise<void> {
  const payload = { title: note.title, content }
  if (format === 'md') {
    exportNoteAsMarkdown(payload)
    return
  }
  try {
    if (format === 'html') await exportNoteAsHtml(payload, locale as Parameters<typeof exportNoteAsHtml>[1], note.isEncrypted ? note.id : undefined)
    else await exportNoteAsPdf(payload, locale as Parameters<typeof exportNoteAsPdf>[1], note.isEncrypted ? note.id : undefined)
  } catch (err) {
    toast({
      title: err instanceof Error ? err.message : String(err),
      tone: 'danger',
    })
  }
}
export type { EditorLayout }
