// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import {
  exportYouTubeOpml,
  parseYouTubeOpml,
  parseYouTubeTakeoutCsv,
  previewYouTubeSubscriptionTransfer,
  MAX_TRANSFER_CHANNELS,
  summarizeYouTubeSubscriptionTransferImport,
  validateYouTubeSubscriptionTransferFile,
  youtubeChannelFeedUrl,
  YOUTUBE_SUBSCRIPTION_TRANSFER_MAX_BYTES,
} from './subscription-transfer'

const A = `UC${'a'.repeat(22)}`
const B = `UC${'b'.repeat(22)}`
const C = `UC${'c'.repeat(22)}`

describe('YouTube subscription transfer', () => {
  it('exports and parses channel feeds as OPML', () => {
    const xml = exportYouTubeOpml([
      { id: A, title: 'Alpha', url: `https://www.youtube.com/channel/${A}` },
      { id: B, title: 'Beta', url: `https://www.youtube.com/channel/${B}` },
    ])
    expect(xml).toContain('<?xml')
    expect(parseYouTubeOpml(xml)).toEqual([
      { id: A, title: 'Alpha', url: youtubeChannelFeedUrl(A) },
      { id: B, title: 'Beta', url: youtubeChannelFeedUrl(B) },
    ])
  })

  it('ignores non-YouTube feeds and duplicate channel ids', () => {
    const xml = `<opml version="2.0"><body>
      <outline text="Other" xmlUrl="https://example.com/feed.xml" />
      <outline text="Alpha" xmlUrl="${youtubeChannelFeedUrl(A)}" />
      <outline text="Duplicate" xmlUrl="${youtubeChannelFeedUrl(A)}" />
    </body></opml>`
    expect(parseYouTubeOpml(xml).map((channel) => channel.id)).toEqual([A])
  })

  it('parses Takeout CSV with quoted titles, BOM and duplicates', () => {
    const csv = `\uFEFFChannel Id,Channel Title,Channel Url\r\n${A},"Alpha, ""One""",https://www.youtube.com/channel/${A}\r\n${A},Duplicate,https://www.youtube.com/channel/${A}\r\n`
    expect(parseYouTubeTakeoutCsv(csv)).toEqual([
      { id: A, title: 'Alpha, "One"', url: `https://www.youtube.com/channel/${A}` },
    ])
  })

  it('rejects invalid channel ids', () => {
    expect(() => youtubeChannelFeedUrl('nope')).toThrow('Invalid YouTube channel id')
    expect(parseYouTubeTakeoutCsv('Channel Id,Channel Title\nnope,Nope')).toEqual([])
  })

  it('validates file extensions and size before reading', () => {
    expect(validateYouTubeSubscriptionTransferFile({ name: 'feeds.OPML', size: 1 })).toEqual({ ok: true, format: 'opml' })
    expect(validateYouTubeSubscriptionTransferFile({ name: 'feeds.xml', size: 1 })).toEqual({ ok: true, format: 'opml' })
    expect(validateYouTubeSubscriptionTransferFile({ name: 'takeout.csv', size: 1 })).toEqual({ ok: true, format: 'csv' })
    expect(validateYouTubeSubscriptionTransferFile({ name: 'takeout.csv', size: YOUTUBE_SUBSCRIPTION_TRANSFER_MAX_BYTES })).toEqual({ ok: true, format: 'csv' })
    expect(validateYouTubeSubscriptionTransferFile({ name: 'takeout.csv', size: YOUTUBE_SUBSCRIPTION_TRANSFER_MAX_BYTES + 1 })).toEqual({ ok: false, reason: 'too_large' })
    expect(validateYouTubeSubscriptionTransferFile({ name: 'empty.csv', size: 0 })).toEqual({ ok: false, reason: 'empty_file' })
    expect(validateYouTubeSubscriptionTransferFile({ name: 'takeout.json', size: 1 })).toEqual({ ok: false, reason: 'unsupported_type' })
  })

  it('builds an OPML preview with per-entry errors, duplicates and existing channels', () => {
    const xml = `<opml version="2.0"><body>
      <outline text="Folder">
        <outline text="Alpha" xmlUrl="${youtubeChannelFeedUrl(A)}" />
        <outline text="Duplicate" xmlUrl="${youtubeChannelFeedUrl(A)}" />
        <outline text="Existing" xmlUrl="${youtubeChannelFeedUrl(B)}" />
        <outline text="Gamma" xmlUrl="https://www.youtube.com/feeds/videos.xml?channel_id=${C}" />
      </outline>
      <outline text="Broken" xmlUrl="not a url" />
      <outline text="Other" xmlUrl="https://example.com/feed.xml" />
      <outline text="Bad ID" xmlUrl="https://www.youtube.com/feeds/videos.xml?channel_id=nope" />
    </body></opml>`
    const preview = previewYouTubeSubscriptionTransfer('opml', xml, new Set([B]))
    expect(preview.total).toBe(7)
    expect(preview.channels.map((channel) => channel.id)).toEqual([A, C])
    expect(preview.issues.map((issue) => [issue.row, issue.reason, issue.severity])).toEqual([
      [2, 'duplicate', 'ignored'],
      [3, 'already_subscribed', 'ignored'],
      [5, 'invalid_feed_url', 'error'],
      [6, 'not_youtube_feed', 'ignored'],
      [7, 'invalid_channel_id', 'error'],
    ])
  })

  it('reports invalid Takeout rows and keeps valid channels with a URL warning', () => {
    const csv = `Channel Id,Channel Title,Channel Url\n${A},Alpha,https://example.com/not-youtube\n${A},Duplicate,https://www.youtube.com/channel/${A}\nnope,Bad,https://www.youtube.com/channel/nope\n${B},Existing,https://www.youtube.com/channel/${B}\n,,`
    const preview = previewYouTubeSubscriptionTransfer('csv', csv, new Set([B]))
    expect(preview.channels).toEqual([{
      id: A,
      title: 'Alpha',
      url: `https://www.youtube.com/channel/${A}`,
    }])
    expect(preview.issues.map((issue) => [issue.row, issue.reason, issue.severity])).toEqual([
      [2, 'invalid_channel_url', 'warning'],
      [3, 'duplicate', 'ignored'],
      [4, 'invalid_channel_id', 'error'],
      [5, 'already_subscribed', 'ignored'],
      [6, 'empty_row', 'ignored'],
    ])
  })

  it('distinguishes empty, malformed and missing-column documents', () => {
    expect(previewYouTubeSubscriptionTransfer('opml', '  ').issues[0]?.reason).toBe('empty_file')
    expect(previewYouTubeSubscriptionTransfer('opml', '<rss />').issues[0]?.reason).toBe('invalid_document')
    expect(previewYouTubeSubscriptionTransfer('csv', 'Channel Title\nAlpha').issues[0]?.reason).toBe('missing_channel_id_column')
    expect(previewYouTubeSubscriptionTransfer('csv', `Channel Id,Channel Title\n${A},"Unclosed`).issues[0]?.reason).toBe('invalid_document')
  })

  it('caps importable channels and reports a single warning for extra entries', () => {
    const channelId = (index: number) => `UC${String(index).padStart(22, '0')}`
    const csv = [
      'Channel Id,Channel Title',
      ...Array.from({ length: MAX_TRANSFER_CHANNELS + 3 }, (_, index) => `${channelId(index)},Channel ${index}`),
    ].join('\n')
    const preview = previewYouTubeSubscriptionTransfer('csv', csv)
    expect(preview.channels).toHaveLength(MAX_TRANSFER_CHANNELS)
    const warnings = preview.issues.filter((issue) => issue.reason === 'too_many_channels')
    expect(warnings).toHaveLength(1)
    expect(warnings[0]?.severity).toBe('warning')

    const xml = `<opml version="2.0"><body>${Array.from(
      { length: MAX_TRANSFER_CHANNELS + 1 },
      (_, index) => `<outline text="Channel ${index}" xmlUrl="${youtubeChannelFeedUrl(channelId(index))}" />`,
    ).join('')}</body></opml>`
    const opmlPreview = previewYouTubeSubscriptionTransfer('opml', xml)
    expect(opmlPreview.channels).toHaveLength(MAX_TRANSFER_CHANNELS)
    expect(opmlPreview.issues.some((issue) => issue.reason === 'too_many_channels')).toBe(true)
  })

  it('stops parsing huge CSV files after the capped prefix', () => {
    const rows = Array.from({ length: 510_000 }, (_, index) =>
      `UC${index.toString(36).padStart(22, '0')},Channel ${index}`,
    )
    const preview = previewYouTubeSubscriptionTransfer('csv', `Channel Id,Channel Title\n${rows.join('\n')}`)
    expect(preview.channels).toHaveLength(MAX_TRANSFER_CHANNELS)
    expect(preview.issues.some((issue) => issue.reason === 'too_many_channels')).toBe(true)
    expect(preview.total).toBeLessThan(1_000)
  }, 15_000)

  it('summarizes every import outcome and treats a missing result as a failure', () => {
    const preview = previewYouTubeSubscriptionTransfer('csv', `Channel Id,Channel Title\n${A},Alpha\n${B},Beta`)
    const result = summarizeYouTubeSubscriptionTransferImport(preview, [
      { id: A, status: 'imported' },
      { id: B, status: 'failed', error: 'quota exceeded' },
    ])
    expect(result.imported.map((channel) => channel.id)).toEqual([A])
    expect(result.failed).toEqual([{ channel: expect.objectContaining({ id: B }), error: 'quota exceeded' }])

    const missing = summarizeYouTubeSubscriptionTransferImport(preview, [{ id: A, status: 'imported' }])
    expect(missing.failed[0]).toEqual({ channel: expect.objectContaining({ id: B }), error: 'missing_result' })
    expect(() => summarizeYouTubeSubscriptionTransferImport(preview, [{ id: C, status: 'imported' }])).toThrow('Unknown YouTube import result')
  })
})
