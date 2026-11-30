// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { deleteInknoteDraft, readInknoteDraft, writeInknoteDraft } from './drafts'

const session = vi.hoisted(() => ({ userId: 'user-a' }))
vi.mock('../../store/session', () => ({
  useSession: { getState: () => ({ user: { id: session.userId } }) },
}))

describe('Inknote drafts', () => {
  beforeEach(() => {
    localStorage.clear()
    session.userId = 'user-a'
  })

  it('keeps drafts isolated by account', async () => {
    await writeInknoteDraft('inknote-draft:n1:p1', { content: 'a', baseRev: 1, savedAt: 1, offline: true })
    session.userId = 'user-b'
    expect(await readInknoteDraft('inknote-draft:n1:p1')).toBeNull()
    await writeInknoteDraft('inknote-draft:n1:p1', { content: 'b', baseRev: 1, savedAt: 2, offline: true })
    session.userId = 'user-a'
    expect(await readInknoteDraft('inknote-draft:n1:p1')).toMatchObject({ content: 'a' })
  })

  it('deletes only the active account draft', async () => {
    await writeInknoteDraft('inknote-draft:n1:p1', { content: 'a', baseRev: 1, savedAt: 1, offline: true })
    session.userId = 'user-b'
    await writeInknoteDraft('inknote-draft:n1:p1', { content: 'b', baseRev: 1, savedAt: 2, offline: true })
    await deleteInknoteDraft('inknote-draft:n1:p1')
    session.userId = 'user-a'
    expect(await readInknoteDraft('inknote-draft:n1:p1')).toMatchObject({ content: 'a' })
  })
})
