// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { parseFlomoHtml, parseFlomoJson } from '../src/worker/memos/flomo-import'

describe('flomo import parser', () => {
  it('reads memo HTML with time, tags, line breaks, links, and image URLs', () => {
    const parsed = parseFlomoHtml(`
      <div class="memo">
        <div class="time">2026-01-02 03:04</div>
        <div class="content">first line<br>second line <a href="https://example.com">link</a><img src="https://example.com/photo.jpg" alt="photo"></div>
        <div class="tags">#work/old #idea</div>
        <div class="files"></div>
      </div>
    `)
    expect(parsed.memos).toHaveLength(1)
    expect(parsed.memos[0]).toMatchObject({
      content: 'first line\nsecond line [link](https://example.com)![photo](https://example.com/photo.jpg)\n\n#work/old #idea',
      tags: ['work/old', 'idea'],
      createdAt: Date.UTC(2026, 0, 2, 3, 4) / 1000,
    })
    expect(parsed.manifest.generator.name).toBe('flomo')
    expect(parsed.warnings[0]).toContain('not downloaded')
  })

  it('reads JSON arrays and wrapper objects with stable ids and timestamps', () => {
    const row = { id: 'flomo-1', content: 'body', tags: ['work'], created_at: 1_800_000_000_000 }
    const first = parseFlomoJson(JSON.stringify([row]))
    const second = parseFlomoJson(JSON.stringify({ memos: [row] }))
    expect(first.memos).toEqual(second.memos)
    expect(first.memos[0]).toMatchObject({
      uid: 'flomo-1',
      content: 'body\n\n#work',
      createdAt: 1_800_000_000,
      updatedAt: 1_800_000_000,
    })
    expect(parseFlomoJson(JSON.stringify({ data: [{ content: 'no id', time: '2026-01-02T03:04:05Z' }] })).memos[0]?.uid)
      .toMatch(/^[a-f0-9]{26}$/)
  })

  it('rejects payloads without memo content', () => {
    expect(() => parseFlomoJson('[]')).toThrow('No flomo memo records')
    expect(() => parseFlomoHtml('<div class="memo"><div class="time">2026-01-02</div></div>')).toThrow('No flomo memo records')
  })
})
