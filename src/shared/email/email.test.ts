import { describe, expect, it } from 'vitest'
import {
  emailAttachmentCategory,
  EMAIL_ATTACHMENT_CATEGORIES,
  EMAIL_INBOX_DEFAULTS,
  EMAIL_TRASH_RETENTION_MAX_DAYS,
  EMAIL_TRASH_RETENTION_MIN_DAYS,
  EMAIL_UNDO_SECONDS_MAX,
  normalizeEmailInbox,
} from './model'
import { emailDayBounds, emailLocalYear, emailSearchParams, parseEmailSearchQuery, parseEmailSearchTerms } from './search'
import { isValidResendFrom } from './deployment'
import {
  buildEmailQuoteMarkdown,
  emailSnippet,
  formatEmailAddress,
  formatEmailAddressList,
  formatEmailQuotedDate,
  isValidEmailAddress,
  isValidEmailDisplayName,
  isValidEmailHeaderText,
  parseEmailAddressList,
  parseEmailAddresses,
  splitEmailList,
  stripEmailHtmlToText,
} from './format'

describe('email search parser', () => {
  it('parses quoted and unquoted operators with free text', () => {
    const parsed = parseEmailSearchQuery('from:"John Doe" subject:invoice is:unread has:attachment quarterly')
    expect(parsed.from).toBe('John Doe')
    expect(parsed.subject).toBe('invoice')
    expect(parsed.isRead).toBe(false)
    expect(parsed.hasAttachment).toBe(true)
    expect(parsed.query).toBe('quarterly')
  })

  it('parses folder and date bounds', () => {
    const parsed = parseEmailSearchQuery('in:Archive after:2026-01-01 before:2026-02-01')
    expect(parsed.folder).toBe('archive')
    expect(parsed.dateStart).toBe('2026-01-01T00:00:00.000Z')
    expect(parsed.dateEnd).toBe('2026-02-01T00:00:00.000Z')
  })

  it('interprets day bounds in the account time zone instead of UTC midnight', () => {
    const parsed = parseEmailSearchQuery('after:2026-12-22 before:2026-12-23', 'Asia/Shanghai')
    expect(parsed.dateStart).toBe('2026-12-21T16:00:00.000Z')
    expect(parsed.dateEnd).toBe('2026-12-22T16:00:00.000Z')
    expect(parseEmailSearchQuery('after:2026-02-30', 'Asia/Shanghai').dateStart).toBeUndefined()
    expect(parseEmailSearchQuery('after:2026-01-01T00:00:00Z', 'Asia/Shanghai').dateStart)
      .toBe('2026-01-01T00:00:00.000Z')
    expect(emailDayBounds('2026-12-22', 'Asia/Shanghai')).toEqual({
      start: Date.parse('2026-12-21T16:00:00Z'),
      end: Date.parse('2026-12-22T16:00:00Z'),
    })
    const newYearEve = Date.parse('2025-12-31T16:30:00Z')
    expect(emailLocalYear(newYearEve, 'Asia/Shanghai')).toBe(2026)
    expect(emailLocalYear(newYearEve, 'UTC')).toBe(2025)
  })

  it('treats unknown operators as text', () => {
    expect(parseEmailSearchQuery('near:here hello').query).toBe('near:here hello')
  })

  it('reads the snoozed flag and sends it as is_snoozed', () => {
    const parsed = parseEmailSearchQuery('is:snoozed')
    expect(parsed.snoozed).toBe(true)
    expect(parsed.query).toBe('')
    expect(emailSearchParams(parsed)).toEqual({ is_snoozed: 'true' })
  })

  it('parses the cc operator and forwards it as cc', () => {
    const parsed = parseEmailSearchQuery('cc:carol@example.com invoice')
    expect(parsed.cc).toBe('carol@example.com')
    expect(parsed.query).toBe('invoice')
    expect(emailSearchParams(parsed)).toEqual({ cc: 'carol@example.com', query: 'invoice' })
  })

  it('parses negated operators into exclusions while keeping negative free terms', () => {
    const parsed = parseEmailSearchQuery(
      'from:alice -from:bob -subject:"weekly report" -is:unread -has:attachment -in:Trash -tag:work -before:2026-01-10 -after:2026-01-01 hello -newsletter',
    )
    expect(parsed.from).toBe('alice')
    expect(parsed.isRead).toBeUndefined()
    expect(parsed.hasAttachment).toBeUndefined()
    expect(parsed.query).toBe('hello -newsletter')
    expect(parsed.exclude).toEqual([
      { field: 'from', value: 'bob' },
      { field: 'subject', value: 'weekly report' },
      { field: 'isRead', value: true },
      { field: 'hasAttachment', value: false },
      { field: 'folder', value: 'trash' },
      { field: 'tag', value: 'work' },
      { field: 'dateStart', value: '2026-01-10T00:00:00.000Z' },
      { field: 'dateEnd', value: '2026-01-01T00:00:00.000Z' },
    ])
    expect(emailSearchParams(parsed)).toMatchObject({
      from: 'alice',
      query: 'hello -newsletter',
      exclude: JSON.stringify(parsed.exclude),
    })
  })

  it('does not treat quoted phrases or hyphenated free words as negative operators', () => {
    const parsed = parseEmailSearchQuery('"from:alice" -"subject:invoice" -important -FROM:')
    expect(parsed.from).toBeUndefined()
    expect(parsed.exclude).toBeUndefined()
    expect(parsed.query).toBe('"from:alice" -"subject:invoice" -important -FROM:')
    expect(parseEmailSearchQuery('-is:starred -is:unstarred').exclude).toEqual([
      { field: 'isStarred', value: false },
      { field: 'isStarred', value: true },
    ])
  })
})

describe('email search terms', () => {
  it('splits words, keeps quoted phrases whole and reads - as exclusion', () => {
    expect(parseEmailSearchTerms('发票 三月 -newsletter')).toEqual([
      { text: '发票', negated: false },
      { text: '三月', negated: false },
      { text: 'newsletter', negated: true },
    ])
    expect(parseEmailSearchTerms('"private window" -"ad slot"')).toEqual([
      { text: 'private window', negated: false },
      { text: 'ad slot', negated: true },
    ])
  })

  it('ignores stray quotes and whitespace and caps the term count', () => {
    expect(parseEmailSearchTerms('  a  "b"  ')).toEqual([
      { text: 'a', negated: false },
      { text: 'b', negated: false },
    ])
    expect(parseEmailSearchTerms('"unclosed phrase')).toEqual([{ text: 'unclosed phrase', negated: false }])
    expect(parseEmailSearchTerms('one two three', 2)).toHaveLength(2)
  })
})

describe('email inbox settings', () => {
  it('falls back to the defaults and clamps the numeric ranges', () => {
    expect(normalizeEmailInbox(undefined)).toEqual(EMAIL_INBOX_DEFAULTS)
    expect(normalizeEmailInbox({
      inbox: { ...EMAIL_INBOX_DEFAULTS, undoSeconds: 99, trashRetentionDays: 3 },
    })).toMatchObject({
      undoSeconds: EMAIL_UNDO_SECONDS_MAX,
      trashRetentionDays: EMAIL_TRASH_RETENTION_MIN_DAYS,
    })
    expect(normalizeEmailInbox({
      inbox: { ...EMAIL_INBOX_DEFAULTS, undoSeconds: -1, trashRetentionDays: 365 },
    })).toMatchObject({
      undoSeconds: 0,
      trashRetentionDays: EMAIL_TRASH_RETENTION_MAX_DAYS,
    })
  })

  it('keeps a valid read-on-open choice and rejects an unknown one', () => {
    expect(normalizeEmailInbox({ inbox: { ...EMAIL_INBOX_DEFAULTS, readOnOpen: 'never' } }).readOnOpen).toBe('never')
    expect(normalizeEmailInbox({
      inbox: { ...EMAIL_INBOX_DEFAULTS, readOnOpen: 'sometimes' as never },
    }).readOnOpen).toBe(EMAIL_INBOX_DEFAULTS.readOnOpen)
  })
})

describe('email formatting', () => {
  it('strips tags and decodes entities for snippets', () => {
    expect(stripEmailHtmlToText('<p>Hello&nbsp;<b>world</b></p>')).toBe('Hello world')
    expect(emailSnippet('<style>x</style><p>a &amp; b</p>', 4)).toBe('a & ...')
  })

  it('builds a markdown quote instead of injecting html', () => {
    const quote = buildEmailQuoteMarkdown('2026-10-22T10:00:00.000Z', 'a@example.com', '<p>first</p><p>second</p>')
    expect(quote).toContain('a@example.com wrote:')
    expect(quote).toContain('> first\n> second')
    expect(quote).not.toContain('<p>')
  })

  it('formats a quoted date and validates addresses', () => {
    expect(formatEmailQuotedDate('2026-10-22T10:00:00.000Z')).toContain('2026')
    expect(isValidEmailAddress('a@example.com')).toBe(true)
    expect(isValidEmailAddress('not-an-address')).toBe(false)
    expect(splitEmailList('a@x.com, b@y.com; c@z.com')).toEqual(['a@x.com', 'b@y.com', 'c@z.com'])
  })

  it('quotes and escapes display names and parses address lists without splitting inside quotes', () => {
    expect(formatEmailAddress('Doe, John', 'john@example.com')).toBe('"Doe, John" <john@example.com>')
    expect(formatEmailAddress('Semi; Colon', 'a@b.com')).toBe('"Semi; Colon" <a@b.com>')
    expect(formatEmailAddress('He said "Hi" \\ ok', 'a@b.com')).toBe('"He said \\"Hi\\" \\\\ ok" <a@b.com>')
    expect(formatEmailAddress('张三', 'z@example.com')).toBe('张三 <z@example.com>')
    expect(formatEmailAddressList([
      { name: 'Doe, John', address: 'john@example.com' },
      { name: 'Group', group: [{ name: 'Semi; Colon', address: 'semi@example.com' }] },
    ])).toBe('"Doe, John" <john@example.com>, "Semi; Colon" <semi@example.com>')

    const list = '"Doe, John" <john@example.com>, "Semi; Colon" <semi@example.com>; 张三 <z@example.com>'
    expect(parseEmailAddresses(list)).toEqual(['john@example.com', 'semi@example.com', 'z@example.com'])
    expect(splitEmailList(list)).toEqual([
      '"Doe, John" <john@example.com>',
      '"Semi; Colon" <semi@example.com>',
      '张三 <z@example.com>',
    ])
    expect(parseEmailAddresses('Doe, John <john@example.com>')).toEqual(['john@example.com'])
  })

  it('validates display names and single-line headers before they reach outbound headers', () => {
    expect(isValidEmailHeaderText('Quarterly report')).toBe(true)
    expect(isValidEmailHeaderText('Hello\r\nBcc: evil@example.com')).toBe(false)
    expect(isValidEmailDisplayName('Doe, John')).toBe(true)
    expect(isValidEmailDisplayName('张三')).toBe(true)
    expect(isValidEmailDisplayName('Doe\r\nBcc: evil@example.com')).toBe(false)
    expect(isValidEmailDisplayName('Bad <name>')).toBe(false)
    expect(isValidEmailDisplayName('"Unclosed')).toBe(false)
    expect(isValidEmailDisplayName('Trailing\\')).toBe(false)
    expect(isValidEmailDisplayName('x'.repeat(121))).toBe(false)
    expect(formatEmailAddress('Doe,\r\n"John"', 'john@example.com')).toBe('"Doe, \\"John\\"" <john@example.com>')
    expect(parseEmailAddressList('"Doe, John" <john@example.com>, 张三 <z@example.com>')).toEqual([
      { name: 'Doe, John', address: 'john@example.com' },
      { name: '张三', address: 'z@example.com' },
    ])
  })

  it('accepts only one valid sender in the Resend From setting', () => {
    expect(isValidResendFrom('Inkstone <mail@example.com>')).toBe(true)
    expect(isValidResendFrom('"Doe, John" <john@example.com>')).toBe(true)
    expect(isValidResendFrom('张三 <z@example.com>')).toBe(true)
    expect(isValidResendFrom('mail@example.com')).toBe(true)
    expect(isValidResendFrom('a@example.com, b@example.com')).toBe(false)
    expect(isValidResendFrom('Inkstone\r\nBcc: evil@example.com <mail@example.com>')).toBe(false)
    expect(isValidResendFrom('Bad <name> <mail@example.com>')).toBe(false)
    expect(isValidResendFrom('Inkstone <not-an-address>')).toBe(false)
  })
})

describe('email attachment categories', () => {
  it('maps mime and extension to a bucket', () => {
    expect(emailAttachmentCategory('image/png', 'a.png')).toBe('images')
    expect(emailAttachmentCategory('application/pdf', 'a.pdf')).toBe('docs')
    expect(emailAttachmentCategory('audio/mpeg', 'a.mp3')).toBe('audio')
    expect(emailAttachmentCategory('video/mp4', 'a.mp4')).toBe('video')
    expect(emailAttachmentCategory('application/zip', 'a.zip')).toBe('archives')
    expect(emailAttachmentCategory('text/plain', 'a.ts')).toBe('code')
    expect(emailAttachmentCategory('application/octet-stream', 'a.bin')).toBe('other')
    expect(EMAIL_ATTACHMENT_CATEGORIES).toContain('docs')
  })
})
