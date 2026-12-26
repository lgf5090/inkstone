import { describe, expect, it } from 'vitest'
import { FRONT_MATTER_LIMIT, frontMatterHead, parseFrontMatter } from './markdown-frontmatter'

describe('parseFrontMatter front matter scan', () => {
  it('reads front matter and leaves the body intact for a multi-megabyte note', () => {
    const body = 'a'.repeat(1_900_000)
    const content = `---\ntitle: Large\ntags: [big]\n---\n${body}`
    const parsed = parseFrontMatter(content)

    expect(parsed.data).toEqual({ title: 'Large', tags: ['big'] })
    expect(parsed.raw).toBe('title: Large\ntags: [big]')
    expect(parsed.lineOffset).toBe(4)
    expect(parsed.errors).toEqual([])
    expect(parsed.body).toBe(body)
  })

  it('normalizes CRLF bodies the same way the line split did', () => {
    const parsed = parseFrontMatter('---\r\ntitle: Win\r\n---\r\nline1\r\nline2')

    expect(parsed.data).toEqual({ title: 'Win' })
    expect(parsed.lineOffset).toBe(3)
    expect(parsed.body).toBe('line1\nline2')
  })

  it('strips a BOM before reading the opening delimiter', () => {
    const parsed = parseFrontMatter('\uFEFF---\ntitle: Bom\n---\nbody')

    expect(parsed.data).toEqual({ title: 'Bom' })
    expect(parsed.body).toBe('body')
  })

  it('still enforces the 64 KiB ceiling and treats an unclosed block as plain text', () => {
    const oversized = `---\nnote: ${'x'.repeat(FRONT_MATTER_LIMIT)}\n---\nbody`
    const tooBig = parseFrontMatter(oversized)
    expect(tooBig.errors).toEqual(['Front Matter exceeds the 64 KiB safety limit'])
    expect(tooBig.body).toBe(oversized)

    const unclosed = parseFrontMatter('---\nnote: draft')
    expect(unclosed.data).toEqual({})
    expect(unclosed.lineOffset).toBe(0)
    expect(unclosed.body).toBe('---\nnote: draft')
  })
})

describe('frontMatterHead', () => {
  it('keeps only a bounded prefix for notes that can carry front matter', () => {
    const content = `---\ntitle: Note\n---\n${'x'.repeat(1_900_000)}`
    const head = frontMatterHead(content)

    expect(head.length).toBe(FRONT_MATTER_LIMIT + 64)
    expect(parseFrontMatter(head).data).toEqual(parseFrontMatter(content).data)
  })

  it('hands back nothing for a plain body so the properties panel skips parsing', () => {
    expect(frontMatterHead('# Heading\n\nbody')).toBe('')
    expect(frontMatterHead('')).toBe('')
    expect(parseFrontMatter(frontMatterHead('plain body')).data).toEqual({})
  })

  it('keeps the opening delimiter when the note starts with a byte order mark', () => {
    const head = frontMatterHead('\uFEFF---\ntitle: Bom\n---\nbody')
    expect(parseFrontMatter(head).data).toEqual({ title: 'Bom' })
  })
})