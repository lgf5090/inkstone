import { describe, expect, it } from 'vitest'
import { parseDescription } from './description-parser'

describe('YouTube description parsing', () => {
  it('links public URLs and hashtags while keeping surrounding punctuation', () => {
    expect(parseDescription('See (https://example.com/a), then #\u672c\u5730\u3002')).toEqual([
      { type: 'text', value: 'See (' },
      { type: 'link', value: 'https://example.com/a', href: 'https://example.com/a' },
      { type: 'text', value: '), then ' },
      { type: 'hashtag', value: '#\u672c\u5730', href: 'https://www.youtube.com/hashtag/%E6%9C%AC%E5%9C%B0' },
      { type: 'text', value: '\u3002' },
    ])
  })

  it('leaves unsafe protocols and credential URLs as plain text', () => {
    expect(parseDescription('javascript:alert(1) https://user:pass@example.com')).toEqual([
      { type: 'text', value: 'javascript:alert(1) https://user:pass@example.com' },
    ])
  })

  it('turns minute and hour timestamps into seek targets', () => {
    expect(parseDescription('At 1:02 and 1:02:03')).toEqual([
      { type: 'text', value: 'At ' },
      { type: 'timestamp', value: '1:02', seconds: 62 },
      { type: 'text', value: ' and ' },
      { type: 'timestamp', value: '1:02:03', seconds: 3723 },
    ])
  })

  it('keeps balanced brackets inside links and strips unmatched trailing punctuation', () => {
    expect(parseDescription('Read https://example.com/wiki/Foo_(bar).')).toEqual([
      { type: 'text', value: 'Read ' },
      { type: 'link', value: 'https://example.com/wiki/Foo_(bar)', href: 'https://example.com/wiki/Foo_(bar)' },
      { type: 'text', value: '.' },
    ])
    expect(parseDescription('(https://example.com/a).')).toEqual([
      { type: 'text', value: '(' },
      { type: 'link', value: 'https://example.com/a', href: 'https://example.com/a' },
      { type: 'text', value: ').' },
    ])
  })
})
