import { exportOpml } from '../../../lib/rss/feed'

export interface YouTubeSubscriptionTransferChannel {
  id: string
  title: string
  url: string
}

export type YouTubeSubscriptionTransferFormat = 'opml' | 'csv'

export type YouTubeSubscriptionTransferIssueReason =
  | 'empty_file'
  | 'invalid_document'
  | 'missing_channel_id_column'
  | 'invalid_feed_url'
  | 'not_youtube_feed'
  | 'invalid_channel_id'
  | 'invalid_channel_url'
  | 'duplicate'
  | 'already_subscribed'
  | 'empty_row'
  | 'too_many_channels'

export interface YouTubeSubscriptionTransferIssue {
  row: number | null
  label: string
  reference: string
  reason: YouTubeSubscriptionTransferIssueReason
  severity: 'error' | 'ignored' | 'warning'
}

export interface YouTubeSubscriptionTransferPreview {
  format: YouTubeSubscriptionTransferFormat
  channels: YouTubeSubscriptionTransferChannel[]
  issues: YouTubeSubscriptionTransferIssue[]
  total: number
}

export type YouTubeSubscriptionTransferImportOutcome =
  | { id: string, status: 'imported' }
  | { id: string, status: 'failed', error: string }

export interface YouTubeSubscriptionTransferImportResult {
  imported: YouTubeSubscriptionTransferChannel[]
  failed: Array<{
    channel: YouTubeSubscriptionTransferChannel
    error: string
  }>
  issues: YouTubeSubscriptionTransferIssue[]
}

const CHANNEL_ID_RE = /^UC[A-Za-z0-9_-]{22}$/
const MAX_FILE_BYTES = 5 * 1024 * 1024
const EMPTY_CHANNEL_IDS: ReadonlySet<string> = new Set()

export const MAX_TRANSFER_CHANNELS = 500
export const TRANSFER_PREVIEW_LIMIT = 50
export const YOUTUBE_LIBRARY_CHANNEL_LIMIT = 500
export const YOUTUBE_CHANNEL_IMPORT_UNITS = 1
const MAX_CSV_ROWS = MAX_TRANSFER_CHANNELS + 2
export const YOUTUBE_SUBSCRIPTION_TRANSFER_ACCEPT = '.opml,.xml,.csv'
export const YOUTUBE_SUBSCRIPTION_TRANSFER_MAX_BYTES = MAX_FILE_BYTES

export function youtubeChannelFeedUrl(channelId: string): string {
  if (!CHANNEL_ID_RE.test(channelId)) throw new Error('Invalid YouTube channel id')
  return `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`
}

export function validateYouTubeSubscriptionTransferFile(
  file: Pick<File, 'name' | 'size'>,
):
  | { ok: true, format: YouTubeSubscriptionTransferFormat }
  | { ok: false, reason: 'unsupported_type' | 'too_large' | 'empty_file' | 'invalid_size' } {
  if (!Number.isFinite(file.size) || file.size < 0) return { ok: false, reason: 'invalid_size' }
  if (file.size === 0) return { ok: false, reason: 'empty_file' }
  if (file.size > MAX_FILE_BYTES) return { ok: false, reason: 'too_large' }
  const extension = /\.([^.\\/]+)$/.exec(file.name.trim().toLowerCase())?.[1]
  if (extension === 'opml' || extension === 'xml') return { ok: true, format: 'opml' }
  if (extension === 'csv') return { ok: true, format: 'csv' }
  return { ok: false, reason: 'unsupported_type' }
}

export function previewYouTubeSubscriptionTransfer(
  format: YouTubeSubscriptionTransferFormat,
  text: string,
  existingChannelIds: ReadonlySet<string> = EMPTY_CHANNEL_IDS,
): YouTubeSubscriptionTransferPreview {
  if (!text.trim()) {
    return {
      format,
      channels: [],
      total: 0,
      issues: [{ row: null, label: '', reference: '', reason: 'empty_file', severity: 'error' }],
    }
  }

  let rows: ParsedTransferRow[]
  try {
    rows = format === 'opml' ? parseOpmlRows(text) : parseTakeoutCsvRows(text)
  }
  catch {
    return {
      format,
      channels: [],
      total: 1,
      issues: [{ row: null, label: '', reference: '', reason: 'invalid_document', severity: 'error' }],
    }
  }
  return { format, ...collectRows(rows, existingChannelIds) }
}

export function summarizeYouTubeSubscriptionTransferImport(
  preview: YouTubeSubscriptionTransferPreview,
  outcomes: readonly YouTubeSubscriptionTransferImportOutcome[],
): YouTubeSubscriptionTransferImportResult {
  const byId = new Map(outcomes.map((outcome) => [outcome.id, outcome]))
  const knownIds = new Set(preview.channels.map((channel) => channel.id))
  for (const outcome of outcomes) {
    if (!knownIds.has(outcome.id)) throw new Error(`Unknown YouTube import result: ${outcome.id}`)
  }

  const imported: YouTubeSubscriptionTransferChannel[] = []
  const failed: YouTubeSubscriptionTransferImportResult['failed'] = []
  for (const channel of preview.channels) {
    const outcome = byId.get(channel.id)
    if (outcome?.status === 'imported') imported.push(channel)
    else failed.push({
      channel,
      error: outcome?.status === 'failed' ? outcome.error : 'missing_result',
    })
  }
  return { imported, failed, issues: preview.issues }
}

export function parseYouTubeOpml(xml: string): YouTubeSubscriptionTransferChannel[] {
  return collectRows(parseOpmlRows(xml), EMPTY_CHANNEL_IDS).channels
}

export function exportYouTubeOpml(channels: readonly YouTubeSubscriptionTransferChannel[]): string {
  return exportOpml(
    channels.map((channel) => ({
      url: youtubeChannelFeedUrl(channel.id),
      title: channel.title || channel.id,
      siteUrl: channel.url || `https://www.youtube.com/channel/${encodeURIComponent(channel.id)}`,
      groupPath: [],
    })),
    'YouTube subscriptions',
  )
}

export function parseYouTubeTakeoutCsv(text: string): YouTubeSubscriptionTransferChannel[] {
  return collectRows(parseTakeoutCsvRows(text), EMPTY_CHANNEL_IDS).channels
}

interface ParsedTransferRow {
  row: number
  label: string
  reference: string
  channel?: YouTubeSubscriptionTransferChannel
  issue?: Omit<YouTubeSubscriptionTransferIssue, 'row' | 'label' | 'reference'>
}

function parseOpmlRows(xml: string): ParsedTransferRow[] {
  if (/<!ENTITY/i.test(xml.slice(0, 4096))) throw new Error('OPML declares an ENTITY')
  const parsed = new DOMParser().parseFromString(
    xml.replace(/<!DOCTYPE\s+[^>]*>/gi, ''),
    'application/xml',
  )
  if (parsed.getElementsByTagName('parsererror').length > 0) throw new Error('Invalid OPML XML')
  const root = parsed.documentElement
  const body = Array.from(root.children).find((child) => child.localName === 'body')
  if (root.localName !== 'opml' || !body) throw new Error('Document is not OPML')

  const rows: ParsedTransferRow[] = []
  const nodes = body.getElementsByTagName('*')
  let truncated = false
  for (let index = 0; index < nodes.length; index++) {
    const outline = nodes[index]!
    if (outline.localName !== 'outline') continue
    const rawUrl = outline.getAttribute('xmlUrl') || outline.getAttribute('xmlurl') || ''
    if (!rawUrl.trim()) continue
    if (rows.length >= MAX_TRANSFER_CHANNELS + 1) {
      truncated = true
      break
    }
    const label = outline.getAttribute('text') || outline.getAttribute('title') || ''
    const base = { row: rows.length + 1, label, reference: rawUrl.trim() }
    const url = httpUrl(rawUrl)
    if (!url) {
      rows.push({ ...base, issue: { reason: 'invalid_feed_url', severity: 'error' } })
      continue
    }
    if (url.hostname !== 'www.youtube.com' || url.pathname !== '/feeds/videos.xml' || url.port) {
      rows.push({ ...base, issue: { reason: 'not_youtube_feed', severity: 'ignored' } })
      continue
    }
    const id = url.searchParams.get('channel_id')?.trim() ?? ''
    if (!CHANNEL_ID_RE.test(id)) {
      rows.push({ ...base, issue: { reason: 'invalid_channel_id', severity: 'error' } })
      continue
    }
    rows.push({ ...base, channel: { id, title: label || id, url: youtubeChannelFeedUrl(id) } })
  }
  if (truncated) rows.push(tooManyChannelsRow(rows.length + 1))
  return rows
}

function tooManyChannelsRow(row: number): ParsedTransferRow {
  return {
    row,
    label: '',
    reference: '',
    issue: { reason: 'too_many_channels', severity: 'warning' },
  }
}

function parseTakeoutCsvRows(text: string): ParsedTransferRow[] {
  const { rows, truncated } = parseCsv(text.replace(/^\uFEFF/, ''), MAX_CSV_ROWS)
  if (rows.length === 0) return []
  const header = rows[0]!.map((cell) => cell.trim().toLowerCase())
  const idIndex = header.findIndex((cell) => cell === 'channel id' || cell === 'channelid')
  const titleIndex = header.findIndex((cell) => cell === 'channel title' || cell === 'channeltitle')
  const urlIndex = header.findIndex((cell) => cell === 'channel url' || cell === 'channelurl')
  if (idIndex < 0) {
    return [{
      row: 1,
      label: header.join(', '),
      reference: '',
      issue: { reason: 'missing_channel_id_column', severity: 'error' },
    }]
  }

  const parsed: ParsedTransferRow[] = []
  for (const row of rows.slice(1)) {
    const id = (row[idIndex] ?? '').trim()
    const title = (titleIndex >= 0 ? row[titleIndex] ?? '' : '').trim()
    const rawUrl = (urlIndex >= 0 ? row[urlIndex] ?? '' : '').trim()
    const base = { row: parsed.length + 2, label: title || id, reference: rawUrl || id }
    if (row.every((cell) => !cell.trim())) {
      parsed.push({ ...base, issue: { reason: 'empty_row', severity: 'ignored' } })
      continue
    }
    if (!CHANNEL_ID_RE.test(id)) {
      parsed.push({ ...base, issue: { reason: 'invalid_channel_id', severity: 'error' } })
      continue
    }
    const channelUrl = rawUrl ? httpUrl(rawUrl) : null
    const validChannelUrl = channelUrl
      && (channelUrl.hostname === 'www.youtube.com' || channelUrl.hostname === 'youtube.com')
      && !channelUrl.port
    const channel = {
      id,
      title: title || id,
      url: validChannelUrl
        ? channelUrl.href
        : `https://www.youtube.com/channel/${encodeURIComponent(id)}`,
    }
    parsed.push({
      ...base,
      channel,
      ...(rawUrl && !validChannelUrl
        ? { issue: { reason: 'invalid_channel_url' as const, severity: 'warning' as const } }
        : {}),
    })
  }
  if (truncated) parsed.push(tooManyChannelsRow(parsed.length + 2))
  return parsed
}

function collectRows(
  rows: readonly ParsedTransferRow[],
  existingChannelIds: ReadonlySet<string>,
): Omit<YouTubeSubscriptionTransferPreview, 'format'> {
  const channels: YouTubeSubscriptionTransferChannel[] = []
  const issues: YouTubeSubscriptionTransferIssue[] = []
  const seen = new Set<string>()
  let tooManyReported = false
  const reportTooMany = (row: number, label: string, reference: string) => {
    if (tooManyReported) return
    tooManyReported = true
    issues.push({ row, label, reference, reason: 'too_many_channels', severity: 'warning' })
  }
  for (const row of rows) {
    const issue = row.issue
      ? { row: row.row, label: row.label, reference: row.reference, ...row.issue }
      : null
    if (issue) {
      if (issue.reason === 'too_many_channels') {
        if (tooManyReported) continue
        tooManyReported = true
      }
      issues.push(issue)
    }
    const channel = row.channel
    if (!channel) continue
    if (seen.has(channel.id)) {
      issues.push({
        row: row.row,
        label: row.label,
        reference: channel.id,
        reason: 'duplicate',
        severity: 'ignored',
      })
      continue
    }
    seen.add(channel.id)
    if (existingChannelIds.has(channel.id)) {
      issues.push({
        row: row.row,
        label: row.label,
        reference: channel.id,
        reason: 'already_subscribed',
        severity: 'ignored',
      })
      continue
    }
    if (channels.length >= MAX_TRANSFER_CHANNELS) {
      reportTooMany(row.row, row.label, channel.id)
      continue
    }
    channels.push(channel)
  }
  return { channels, issues, total: rows.length }
}

function httpUrl(value: string): URL | null {
  try {
    const url = new URL(value.trim())
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) return null
    return url
  }
  catch {
    return null
  }
}

function parseCsv(text: string, maxRows: number): { rows: string[][]; truncated: boolean } {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  let truncated = false
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"'
          index++
        }
        else quoted = false
      }
      else field += char
      continue
    }
    if (char === '"' && field.length === 0) quoted = true
    else if (char === ',') {
      row.push(field)
      field = ''
    }
    else if (char === '\n') {
      row.push(field.replace(/\r$/, ''))
      field = ''
      if (rows.length >= maxRows) {
        truncated = true
        break
      }
      rows.push(row)
      row = []
    }
    else field += char
  }
  if (!truncated && quoted) throw new Error('Unterminated quoted CSV field')
  if (!truncated && (field.length || row.length)) {
    row.push(field.replace(/\r$/, ''))
    if (rows.length >= maxRows) truncated = true
    else rows.push(row)
  }
  return { rows, truncated }
}
