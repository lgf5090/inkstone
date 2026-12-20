import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const list = readFileSync('src/client/features/list/NoteList.tsx', 'utf8') + readFileSync('src/client/features/list/NoteListRows.tsx', 'utf8')

describe('note list semantics', () => {
  it('uses list and listitem roles so nested row buttons are not controls inside an option', () => {
    expect(list).toContain('data-note-list role="list"')
    expect(list).toContain('role="listitem"')
    expect(list).not.toContain('role="listbox"')
    expect(list).not.toContain('role="option"')
    expect(list).not.toContain('aria-activedescendant')
  })

  it('marks the open note with aria-current on its listitem', () => {
    expect(list).toContain("aria-current={active ? 'true' : undefined}")
  })
})