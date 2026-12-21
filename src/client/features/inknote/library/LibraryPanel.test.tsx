// @vitest-environment jsdom
/** Touch has no right-click: every note row needs a visible menu button beside the open action. */
import { act, createElement } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n, setLocaleAsync, t } from '../../../lib/i18n'
import { renderElement, type RenderedElement } from '../../../lib/test-render'
import { DEFAULT_INKNOTE_SETTINGS } from '@shared/inknote/constants'
import type { InknoteNoteMeta } from '@shared/inknote/types'
import { useInknoteStore } from '../store'
import { LibraryPanel } from './LibraryPanel'

let view: RenderedElement | null = null

function note(id: string): InknoteNoteMeta {
  return {
    id, notebookId: 'notebook', title: 'Note', pageCount: 1, contentBytes: 500,
    pageWidth: 816, pageHeight: 1056, contentWidth: 816, contentHeight: 1056,
    paper: { style: 'line', color: 'white', spacing: 'normal' }, colorTag: null, pinned: false,
    coverAssetId: null, coverUrl: null, rev: 1, createdAt: 1, updatedAt: 1, deletedAt: null,
  }
}

beforeAll(async () => {
  await initI18n()
})

beforeEach(async () => {
  await setLocaleAsync('zh-CN')
  useInknoteStore.setState({
    library: {
      subjects: [{ id: 'subject', name: '项目', position: 0 }],
      notebooks: [{ id: 'notebook', subjectId: 'subject', name: '笔记本', coverColor: '', emoji: '', position: 0 }],
      notes: [note('n1')],
      settings: { ...DEFAULT_INKNOTE_SETTINGS },
      templates: [],
    },
    note: null,
    pages: [],
    activePageId: null,
    tabs: [],
    drafts: {},
    conflicts: {},
  })
})

afterEach(() => {
  view?.unmount()
  view = null
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('LibraryPanel note actions', () => {
  it('opens the note menu from a visible button without opening the note', async () => {
    const openNote = vi.fn().mockResolvedValue(undefined)
    useInknoteStore.setState({ openNote })
    view = renderElement(createElement(LibraryPanel, { selectedNotebookId: 'notebook', onSelectNotebook() {} }))

    const more = view.container.querySelector<HTMLButtonElement>(`button[aria-label="${t('inknote.more_actions')}"]`)!
    expect(more).not.toBeNull()
    await act(async () => { more.click(); await Promise.resolve() })
    expect(openNote).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain(t('inknote.rename'))

    const row = view.container.querySelector<HTMLButtonElement>('[data-inknote-note-id="n1"]')!
    await act(async () => { row.click(); await Promise.resolve() })
    expect(openNote).toHaveBeenCalledWith('n1')
  })
})