// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { NoteLockSession } from '@shared/crypto'
import { emptyPageContent } from '@shared/inknote/parse'
import type { InknoteNoteMeta, InknotePage } from '@shared/inknote/types'
import { inknoteAssetIds, openInknotePayload, sealInknotePayload } from './note-lock'

const note: InknoteNoteMeta = {
  id: '00000000000000000000000001', notebookId: 'book', title: 'Secret', pageCount: 1, contentBytes: 10,
  pageWidth: 816, pageHeight: 1056, contentWidth: 816, contentHeight: 1056,
  paper: { style: 'line', color: 'white', spacing: 'normal' }, colorTag: null, pinned: false,
  coverAssetId: '00000000000000000000000002', coverUrl: null, rev: 1, createdAt: 1, updatedAt: 1, deletedAt: null,
}
const page: InknotePage = { id: '00000000000000000000000003', position: 0, rev: 1, updatedAt: 1, content: emptyPageContent() }

describe('Inknote encrypted payload', () => {
  it('round-trips title and pages without putting plaintext in the envelope', async () => {
    const session = await NoteLockSession.create('correct password')
    const payload = await sealInknotePayload(session, note.id, note.title, [page])
    expect(payload).not.toContain('Secret')
    const opened = await openInknotePayload(session, note.id, payload)
    expect(opened.title).toBe('Secret')
    expect(opened.pages[0]?.id).toBe(page.id)
    expect(opened.pages[0]?.content).toEqual(page.content)
    expect(inknoteAssetIds(note, [page])).toEqual([note.coverAssetId])
  })

  it('fails closed for a wrong password or another note id', async () => {
    const session = await NoteLockSession.create('correct password')
    const payload = await sealInknotePayload(session, note.id, note.title, [page])
    const wrong = await NoteLockSession.fromEnvelope('wrong password', payload)
    await expect(openInknotePayload(wrong, note.id, payload)).rejects.toThrow()
    await expect(openInknotePayload(session, '00000000000000000000000009', payload)).rejects.toThrow()
  })
})
