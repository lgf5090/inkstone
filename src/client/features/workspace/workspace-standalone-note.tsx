import { lazy, Suspense } from 'react'
import type { NoteSummary } from '@shared/types'
import type { WorkspacePane } from '../../store/ui'

import { ExcalidrawStandaloneEditor } from "@/features/excalidraw/ExcalidrawStandaloneEditor"
import { MindmapStandaloneEditor } from "@/features/mindmap/MindmapStandaloneEditor"
import { isMindmapDocumentTitle } from '../../lib/markdown/mindmap/document'
import { isInkNoteTitle } from '../../lib/inkpad/document'

const InkNoteEditor = lazy(() => import("@/features/inkpad/InkNoteEditor").then((m) => ({ default: m.InkNoteEditor })))

export type StandaloneNoteKind = 'excalidraw' | 'inknote' | 'mindmap'

export function standaloneNoteKind(title: string): StandaloneNoteKind | null {
  if (title.endsWith('.excalidraw')) return 'excalidraw'
  if (isInkNoteTitle(title)) return 'inknote'
  if (isMindmapDocumentTitle(title)) return 'mindmap'
  return null
}

export function WorkspaceStandaloneNote({
  kind,
  note,
  content,
  onChange,
  onTitleChange,
  onMobileBack,
  pane,
  grouped,
}: {
  kind: StandaloneNoteKind
  note: NoteSummary
  content: string
  onChange: (next: string) => void
  onTitleChange: (nextTitle: string) => void
  onMobileBack?: () => void
  pane: 'active' | WorkspacePane
  grouped: boolean
}) {
  if (kind === 'excalidraw') {
    return (
      <ExcalidrawStandaloneEditor
        key={note.id}
        note={note}
        content={content}
        onChange={onChange}
        onTitleChange={onTitleChange}
        onMobileBack={onMobileBack}
        pane={pane}
        grouped={grouped}
      />
    )
  }
  if (kind === 'inknote') {
    return (
      <Suspense fallback={null}>
        <InkNoteEditor
          key={note.id}
          note={note}
          content={content}
          onChange={onChange}
          onTitleChange={onTitleChange}
          onMobileBack={onMobileBack}
          pane={pane}
          grouped={grouped}
        />
      </Suspense>
    )
  }
  return (
    <MindmapStandaloneEditor
      key={note.id}
      note={note}
      content={content}
      onChange={onChange}
      onTitleChange={onTitleChange}
      onMobileBack={onMobileBack}
      pane={pane}
    />
  )
}
