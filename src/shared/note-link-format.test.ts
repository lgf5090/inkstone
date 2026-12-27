import { describe, expect, it } from 'vitest'
import { formatNoteLink, type NoteLinkPrefs } from './note-link-format'

const current = { title: 'Current', path: 'Projects/Alpha/Current.md' }
const target = { title: 'Target', path: 'Projects/Beta/Target.md' }

function format(prefs: NoteLinkPrefs, options = {}) {
  return formatNoteLink(target, current, prefs, options)
}

describe('formatNoteLink', () => {
  it('writes shortest wiki links by default and omits an alias matching the file name', () => {
    expect(format({ pathFormat: 'shortest', shape: 'wiki' })).toBe('[[Target]]')
    expect(format({ pathFormat: 'shortest', shape: 'wiki' }, { alias: 'Target' })).toBe('[[Target]]')
    expect(format({ pathFormat: 'shortest', shape: 'wiki' }, { alias: 'Shown' })).toBe('[[Target|Shown]]')
  })

  it('writes full paths and relative paths according to the preference', () => {
    expect(format({ pathFormat: 'fullPath', shape: 'wiki' })).toBe('[[Projects/Beta/Target]]')
    expect(format({ pathFormat: 'relative', shape: 'wiki' })).toBe('[[../Beta/Target]]')
  })

  it('writes markdown destinations with an .md extension and escapes labels', () => {
    expect(format({ pathFormat: 'fullPath', shape: 'markdown' })).toBe('[Target](Projects/Beta/Target.md)')
    expect(format({ pathFormat: 'relative', shape: 'markdown' }, { alias: 'A [link]' })).toBe('[A \\[link\\]](../Beta/Target.md)')
  })

  it('falls back to markdown when the wiki target cannot hold brackets', () => {
    const unsafe = { title: 'A [draft]', path: 'Notes/A [draft].md' }
    expect(formatNoteLink(unsafe, null, { pathFormat: 'shortest', shape: 'wiki' })).toBe('[A \\[draft\\]](<A [draft].md>)')
  })

  it('keeps fragments and embeds in both shapes', () => {
    expect(format({ pathFormat: 'shortest', shape: 'wiki' }, { embed: true, fragment: 'Heading' })).toBe('![[Target#Heading]]')
    expect(format({ pathFormat: 'shortest', shape: 'markdown' }, { embed: true, fragment: 'Heading' })).toBe('![Target](Target.md#Heading)')
  })
})