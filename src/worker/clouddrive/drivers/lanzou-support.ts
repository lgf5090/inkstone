/** Pure parsing and helper utilities for the Lanzou driver. */
import { DriverError, driverEntryMime, type DriverEntry } from './contract'
import type { CookieJar } from './cookies'

export const DEFAULT_BASE_URL = 'https://pc.woozooo.com'

export const DEFAULT_SHARE_URL = 'https://pan.lanzoui.com'

export const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

export const SHARE_DOMAINS = ['pan.lanzoui.com', 'lanzouw.com', 'lanzoux.com', 'lanzouy.com', 'lanzou.com'] as const

export const COOKIE_EXPIRED_MSG =
  'The Lanzou cookie is expired or invalid. Paste a fresh browser cookie (it lasts about 15 days).'

export const MAX_SHARE_PAGES = 50

export interface LanzouItem {
  id: string
  name: string
  isFolder: boolean
  size: number
  modifiedAt: number
  url?: string
  pwd?: string
}

export interface LanzouRawItem {
  name?: string
  name_all?: string
  id?: string
  fol_id?: string
  size?: string | number
  time?: string
  is_folder?: boolean
  url?: string
  pwd?: string
}

export interface LanzouShareLink {
  url: string
  name: string
  size: number
  modifiedAt: number
}

export function unbox(hexString: string): string {
  const box = [
    6, 28, 34, 31, 33, 18, 30, 23, 9, 8, 19, 38, 17, 24, 0, 5, 32, 21, 10, 22,
    25, 14, 15, 3, 16, 27, 13, 35, 2, 29, 11, 26, 4, 36, 1, 39, 37, 7, 20, 12,
  ]
  const created: string[] = new Array(hexString.length).fill('')
  for (let index = 0; index < box.length; index++) {
    const target = box[index]!
    if (target < created.length && index < hexString.length) created[target] = hexString[index]!
  }
  return created.join('')
}

export function hexXor(left: string, right: string): string {
  const length = Math.min(left.length, right.length)
  const byteLength = Math.floor(length / 2)
  let result = ''
  for (let index = 0; index < byteLength; index++) {
    const a = parseInt(left.slice(index * 2, index * 2 + 2), 16)
    const b = parseInt(right.slice(index * 2, index * 2 + 2), 16)
    result += (a ^ b).toString(16).padStart(2, '0')
  }
  return result
}

export function calcAcwScV2(html: string): string {
  const match = html.match(/arg1='([0-9A-Z]+)'/i)
  if (!match?.[1]) throw DriverError.upstream('Lanzou returned a WAF challenge without an arg1 value')
  return hexXor(unbox(match[1]), '3000176000856006061501533003690027800375')
}

export function removeNotes(html: string): string {
  return html.replace(/<!--[\s\S]*?-->|[^:]\/\/.*|\/\*[\s\S]*?\*\//g, (block) => {
    if (block.slice(1, 3) === '//') return block.slice(0, 1)
    return '\n'
  })
}

export function removeJSComment(data: string): string {
  let result = ''
  let inComment = false
  let inSingleLine = false
  for (let index = 0; index < data.length; index++) {
    const value = data[index]!
    if (inSingleLine && (value === '\n' || value === '\r')) {
      inSingleLine = false
      result += value
      continue
    }
    if (inComment && value === '*' && index + 1 < data.length && data[index + 1] === '/') {
      inComment = false
      index++
      continue
    }
    if (inComment || inSingleLine) continue
    if (value === '/' && index + 1 < data.length) {
      const next = data[index + 1]
      if (next === '*') {
        inComment = true
        index++
        continue
      }
      if (next === '/') {
        inSingleLine = true
        index++
        continue
      }
    }
    result += value
  }
  return result
}

export function parseLanzouTime(raw: string | undefined): number {
  if (!raw) return 0
  const text = raw.trim()
  const direct = new Date(text)
  if (!Number.isNaN(direct.getTime())) return direct.getTime()
  const match = text.match(/([0-9.]*)\s*([\u4e00-\u9fa5]+)/)
  if (!match) return 0
  const value = Number.parseFloat(match[1] ?? '0') || 0
  const unit = match[2] ?? ''
  const now = Date.now()
  if (unit.includes('\u79d2\u524d')) return now - value * 1000
  if (unit.includes('\u5206')) return now - value * 60_000
  if (unit.includes('\u5c0f\u65f6')) return now - value * 3_600_000
  if (unit.includes('\u5929')) return now - value * 86_400_000
  if (unit.includes('\u6628\u5929')) return now - 86_400_000
  if (unit.includes('\u524d\u5929')) return now - 2 * 86_400_000
  return 0
}

export function parseLanzouSize(raw: string | number | undefined): number {
  if (typeof raw === 'number') return Number.isFinite(raw) ? Math.floor(raw) : 0
  if (!raw) return 0
  const match = raw.trim().match(/([0-9.]+)\s*([bkmg])/i)
  if (!match) return 0
  const value = Number.parseFloat(match[1] ?? '0') || 0
  const unit = (match[2] ?? 'b').toUpperCase()
  if (unit === 'B') return Math.floor(value)
  if (unit === 'K') return Math.floor(value * 1024)
  if (unit === 'M') return Math.floor(value * 1024 * 1024)
  if (unit === 'G') return Math.floor(value * 1024 * 1024 * 1024)
  return 0
}

export function findJSVarFunc(key: string, data: string): string {
  if (!key || !data) return ''
  const lastNonEmpty = (matches: RegExpMatchArray[]): string => {
    for (let index = matches.length - 1; index >= 0; index--) {
      const value = (matches[index]![1] ?? '').trim().replace(/^['"]|['"]$/g, '')
      if (value) return value
    }
    return ''
  }
  if (key === 'sasign') {
    const matches = Array.from(
      data.matchAll(new RegExp(`(?:var|let|const)?\\s*${key}\\s*=\\s*['"]?([\\s\\S]*?)['"]?;`, 'gi')),
    )
    if (matches.length === 3) return (matches[1]![1] ?? '').trim().replace(/^['"]|['"]$/g, '')
    if (matches.length > 0) return lastNonEmpty(matches)
    return ''
  }
  const patterns = [
    new RegExp(`(?:var|let|const)\\s+${key}\\s*=\\s*['"]?([\\s\\S]*?)['"]?;`, 'gi'),
    new RegExp(`(?:^|[;,\\s])${key}\\s*=\\s*['"]?([\\s\\S]*?)['"]?;`, 'gim'),
    new RegExp(`['"]?${key}['"]?\\s*:\\s*['"]?([\\s\\S]*?)['"]?`, 'gi'),
  ]
  for (const pattern of patterns) {
    const matches = Array.from(data.matchAll(pattern))
    const value = lastNonEmpty(matches)
    if (value) return value
  }
  return ''
}

export function mapDataObject(data: string, html: string): Record<string, string> {
  const result: Record<string, string> = {}
  const pattern = /['"]?([a-zA-Z0-9_$]+)['"]?\s*:\s*(['"]?([^'",}\s]+)['"]?)/g
  for (const match of data.matchAll(pattern)) {
    const key = match[1]!
    const rawValue = match[2]!
    const literal = match[3]
    if (!literal) {
      result[key] = ''
    } else if (rawValue.includes("'") || rawValue.includes('"') || /^\d+$/.test(rawValue)) {
      result[key] = literal
    } else {
      const resolved = findJSVarFunc(literal, html)
      result[key] = resolved || literal
    }
  }
  return result
}

export function htmlJsonToMap(html: string, fullHtml?: string): Record<string, string> {
  const context = fullHtml || html
  const objectMatches = Array.from(html.matchAll(/data\s*:\s*({[\s\S]*?})/g))
  if (objectMatches.length > 0) {
    let best = objectMatches[0]![1]!
    for (const match of objectMatches) {
      if (match[1]!.length > best.length) best = match[1]!
    }
    const mapped = mapDataObject(best, context)
    if (Object.keys(mapped).length > 0) return mapped
  }
  const formMatch = html.match(/data\s*:\s*['"]([^'"]+)['"]/)
  if (formMatch?.[1]?.includes('=')) {
    const mapped: Record<string, string> = {}
    for (const pair of formMatch[1].split('&')) {
      const [key, value] = pair.split('=')
      if (key) mapped[decodeURIComponent(key)] = decodeURIComponent(value ?? '')
    }
    return mapped
  }
  throw DriverError.upstream('Lanzou page had no ajax data object')
}

export function getJSFunctionByName(html: string, name: string): string {
  const pattern = new RegExp(`function\\s+${name}\\s*\\([^)]*\\)\\s*\\{`, 'i')
  const startIndex = html.search(pattern)
  if (startIndex === -1) throw DriverError.upstream(`Lanzou page did not define ${name}`)
  let depth = 0
  for (let index = startIndex; index < html.length; index++) {
    const value = html[index]
    if (value === '{') {
      depth++
    } else if (value === '}') {
      depth--
      if (depth === 0) return html.slice(startIndex, index + 1)
    }
  }
  return html.slice(startIndex)
}

export function safeHost(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return ''
  }
}

export function withHost(url: string, host: string): string {
  try {
    const parsed = new URL(url)
    parsed.host = host
    return parsed.toString()
  } catch {
    return url
  }
}

export function decodeSegment(raw: string): string {
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

export function rawToItem(raw: LanzouRawItem, folder: boolean, pwd = ''): LanzouItem {
  const name = String(raw.name_all ?? raw.name ?? '')
  const id = String(folder ? (raw.fol_id ?? raw.id ?? '') : (raw.id ?? raw.fol_id ?? ''))
  return {
    id,
    name,
    isFolder: folder,
    size: folder ? 0 : parseLanzouSize(raw.size),
    modifiedAt: parseLanzouTime(raw.time),
    url: typeof raw.url === 'string' && raw.url ? raw.url : undefined,
    pwd: raw.pwd ?? pwd,
  }
}

export function itemEntry(item: LanzouItem): DriverEntry {
  return {
    name: item.name,
    kind: item.isFolder ? 'folder' : 'file',
    size: item.isFolder ? 0 : item.size,
    modifiedAt: item.modifiedAt,
    ref: item.id,
    mime: item.isFolder ? 'application/octet-stream' : driverEntryMime(item.name),
  }
}

export function isLanzouFileShare(html: string): boolean {
  return /class="fileinfo"|id="file"|\u6587\u4ef6\u63cf\u8ff0/i.test(html)
}

export function parseLanzouSubFolders(html: string): LanzouItem[] {
  const items: LanzouItem[] = []
  for (const match of html.matchAll(
    /(?:folderlink|mbxfolder)[^>]*href=["']\/?([^"']+)["'][^>]*>(.+?)<\//gi,
  )) {
    const id = String(match[1] ?? '')
    const name = String(match[2] ?? '').trim()
    if (id && name) items.push({ id, name, isFolder: true, size: 0, modifiedAt: 0 })
  }
  return items
}

export function parseLanzouShareFileMeta(shareId: string, html: string, pwd: string): LanzouItem {
  let name = shareId
  const title = html.match(/<title>(.+?) - \u84dd\u594f\u4e91<\/title>|id="filenajax">(.+?)<\/div>|var filename = ['"](.+?)['"];/i)
  if (title) {
    for (let index = 1; index < title.length; index++) {
      if (title[index]) {
        name = title[index]!.trim()
        break
      }
    }
  }
  const size = html.match(/\u5927\u5c0f\W*([0-9.]+\s*[bkm]+)/i)
  const time = html.match(/\d+\s*[\u79d2\u5929\u5206\u5c0f][\u949f\u65f6]?\u524d|[\u6628\u524d]\u5929|\d{4}-\d{2}-\d{2}/)
  return {
    id: shareId,
    name,
    isFolder: false,
    size: size?.[1] ? parseLanzouSize(size[1]) : 0,
    modifiedAt: time?.[0] ? parseLanzouTime(time[0]) : 0,
    pwd,
  }
}

export function findLanzouFileId(source: string): string {
  const match = source.match(/['"]?\/?ajax(?:file|m)\.php\?file=(\d+)['"]?/) ||
    source.match(/file\s*[:=]\s*['"]?(\d+)['"]?/) ||
    source.match(/var\s+file_id\s*=\s*['"]?(\d+)['"]?/)
  return match?.[1] ?? ''
}

export async function probeLanzouDirectLink(
  downloadUrl: string,
  baseUrl: string,
  userAgent: string,
  jar: CookieJar,
): Promise<string> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const headers: Record<string, string> = {
      Referer: baseUrl,
      'User-Agent': userAgent,
    }
    const challenge = jar.acw_sc__v2
    headers.Cookie = challenge ? `down_ip=1; acw_sc__v2=${challenge}` : 'down_ip=1'
    const response = await fetch(downloadUrl, { method: 'GET', headers, redirect: 'manual' })
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      await response.body?.cancel().catch(() => undefined)
      if (location) return new URL(location, downloadUrl).toString()
    }
    if (response.status === 200 && response.url && response.url !== downloadUrl) {
      await response.body?.cancel().catch(() => undefined)
      return response.url
    }
    if (response.status === 429 || response.status >= 500) {
      await response.body?.cancel().catch(() => undefined)
      continue
    }
    const text = await response.text()
    if (text.includes('acw_sc__v2')) {
      const value = calcAcwScV2(text)
      jar.acw_sc__v2 = value
      continue
    }
    break
  }
  throw DriverError.upstream('Lanzou could not resolve the download address')
}
