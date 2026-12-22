// @vitest-environment jsdom
import { act, createElement, useRef, useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderElement } from '../src/client/lib/test-render'
import { useSnippetDraftSync } from '../src/client/features/scriptshub/use-snippet-draft-sync'
import { draftFromDetail, type Draft } from '../src/client/features/scriptshub/snippet-editor-draft'
import type { ScriptSnippetDetail } from '../src/shared/scriptshub/types'

function detailAt(rev: number): ScriptSnippetDetail {
  return {
    id: 'snippet', title: 'Script', description: '', folderId: null, language: 'shell', sourceUrl: '', notes: '',
    tags: [], publications: [], isFavorite: false, isPinned: false, isDeprecated: false, copyCount: 0,
    downloadCount: 0, fileCount: 1, preview: '', charCount: 0, createdAt: 1, updatedAt: rev, lastUsedAt: null,
    deletedAt: null, rev, rowVersion: rev, revisionCount: rev,
    files: [{ id: 'file-1', name: 'main.sh', language: 'shell', content: 'echo ok', position: 0, updatedAt: rev }],
  }
}

function Harness({ detail, dirty, saving, onConflict, onSynced }: {
  detail: ScriptSnippetDetail
  dirty: boolean
  saving: boolean
  onConflict: (value: boolean) => void
  onSynced: (token: string) => void
}) {
  const [draft, setDraft] = useState<Draft>(() => draftFromDetail(detail))
  const [activeKey, setActiveKey] = useState('')
  const [conflict, setConflict] = useState(false)
  const syncedDetailRef = useRef(`${detail.id}:${detail.rev}:${detail.rowVersion}`)
  const draftBaseRef = useRef({ rev: detail.rev, rowVersion: detail.rowVersion })
  const skipDraftPersistRef = useRef(false)
  const reportConflict = (next: boolean) => {
    onConflict(next)
    setConflict(next)
  }
  useSnippetDraftSync({
    detail, draft, dirty, saving,
    setDraft, setActiveKey, setDirty: () => undefined, setConflict: reportConflict,
    syncedDetailRef, draftBaseRef, skipDraftPersistRef,
  })
  onSynced(syncedDetailRef.current)
  return createElement('div', null, conflict ? 'conflict' : 'clean')
}

describe('useSnippetDraftSync save window', () => {
  beforeEach(() => {
    window.sessionStorage.clear()
  })

  it('does not raise a conflict banner while our own save bump is in flight', () => {
    const onConflict = vi.fn()
    const onSynced = vi.fn()
    const view = renderElement(createElement(Harness, { detail: detailAt(1), dirty: true, saving: false, onConflict, onSynced }))
    // The store sets the saved detail (rev 2) before the editor clears dirty, while saving is true.
    view.rerender(createElement(Harness, { detail: detailAt(1), dirty: true, saving: true, onConflict, onSynced }))
    view.rerender(createElement(Harness, { detail: detailAt(2), dirty: true, saving: true, onConflict, onSynced }))
    expect(onConflict).not.toHaveBeenCalledWith(true)
    // The save handler then advances its synced marker and clears dirty before saving flips off.
    view.rerender(createElement(Harness, { detail: detailAt(2), dirty: false, saving: true, onConflict, onSynced }))
    view.rerender(createElement(Harness, { detail: detailAt(2), dirty: false, saving: false, onConflict, onSynced }))
    expect(onConflict).not.toHaveBeenCalledWith(true)
    expect(document.body.textContent).toBe('clean')
    view.unmount()
  })

  it('still flags a conflict when another revision arrives while idle and dirty', () => {
    const onConflict = vi.fn()
    const onSynced = vi.fn()
    const view = renderElement(createElement(Harness, { detail: detailAt(1), dirty: true, saving: false, onConflict, onSynced }))
    act(() => {
      view.rerender(createElement(Harness, { detail: detailAt(3), dirty: true, saving: false, onConflict, onSynced }))
    })
    expect(onConflict).toHaveBeenCalledWith(true)
    expect(document.body.textContent).toBe('conflict')
    view.unmount()
  })
})