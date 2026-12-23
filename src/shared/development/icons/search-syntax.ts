import { ICON_FORMATS } from './limits'

export interface IconSearchSyntax {
  text: string
  tags: string[]
  format?: string
  favorite?: boolean
  pinned?: boolean
  recent?: boolean
  colorMode?: 'mono' | 'multi'
  usedMin?: number
  usedMax?: number
  license?: string
  author?: string
  source?: string
  collectionId?: string
}

export const ICON_SEARCH_SYNONYMS: Readonly<Record<string, string>> = {
  trash: 'delete',
  bin: 'delete',
  gear: 'settings',
  cog: 'settings',
  config: 'settings',
  magnifier: 'search',
  find: 'search',
  house: 'home',
  pencil: 'edit',
  pen: 'edit',
  person: 'user',
  profile: 'user',
  account: 'user',
  close: 'x',
  cross: 'x',
  arrows: 'arrow',
  notification: 'bell',
  alert: 'warning',
  caution: 'warning',
  info: 'info',
  photo: 'image',
  picture: 'image',
  calendar: 'date',
  clock: 'time',
  folder: 'directory',
  file: 'document',
  doc: 'document',
  lock: 'security',
  key: 'password',
  heart: 'like',
  star: 'favorite',
  bookmark: 'save',
  download: 'arrow-down',
  upload: 'arrow-up',
  refresh: 'reload',
  sync: 'reload',
  eye: 'view',
  hide: 'eye-off',
}

const TAG_ALIASES: Readonly<Record<string, string>> = {
  delete: 'trash',
  bin: 'trash',
  settings: 'config',
  gear: 'config',
  search: 'find',
  home: 'house',
  edit: 'pencil',
  user: 'person',
  x: 'close',
  arrow: 'arrows',
  bell: 'notification',
  image: 'photo',
  date: 'calendar',
  document: 'file',
  security: 'lock',
  password: 'key',
  like: 'heart',
  save: 'bookmark',
  reload: 'refresh',
}

export function canonicalIconTag(name: string): string {
  const lower = name.trim().toLowerCase()
  return TAG_ALIASES[lower] ?? lower
}

export function suggestIconQueries(input: { prefix?: string; tags?: readonly string[]; history?: readonly string[]; limit?: number }): string[] {
  const prefix = (input.prefix ?? '').trim().toLowerCase()
  const limit = Math.min(20, Math.max(1, input.limit ?? 10))
  const pool: string[] = [
    ...(input.history ?? []),
    ...(input.tags ?? []).map((tag) => `tag:${tag}`),
    ...ICON_SEARCH_SUGGESTIONS,
    ...Object.keys(ICON_SEARCH_SYNONYMS),
  ]
  const seen = new Set<string>()
  const output: string[] = []
  const push = (value: string): void => {
    const lower = value.trim()
    if (!lower || seen.has(lower.toLowerCase()) || output.length >= limit) return
    seen.add(lower.toLowerCase())
    output.push(lower)
  }
  for (const entry of pool) {
    if (!prefix || entry.toLowerCase().startsWith(prefix)) push(entry)
  }
  if (prefix && ICON_SEARCH_SYNONYMS[prefix]) push(ICON_SEARCH_SYNONYMS[prefix]!)
  if (output.length < limit) {
    for (const entry of pool) {
      if (output.length >= limit) break
      if (prefix && entry.toLowerCase().includes(prefix)) push(entry)
    }
  }
  return output
}

function parseUsed(value: string): { min?: number; max?: number } {
  const range = /^(\d+)-(\d+)$/.exec(value)
  if (range) return { min: Number(range[1]), max: Number(range[2]) }
  const lower = /^>=(\d+)$/.exec(value)
  if (lower) return { min: Number(lower[1]) }
  const upper = /^<=(\d+)$/.exec(value)
  if (upper) return { max: Number(upper[1]) }
  const exact = /^(\d+)$/.exec(value)
  if (exact) return { min: Number(exact[1]), max: Number(exact[1]) }
  return {}
}

export function parseIconSearch(raw: string): IconSearchSyntax {
  const result: IconSearchSyntax = { text: '', tags: [] }
  const textTerms: string[] = []
  const tokenRe = /([a-z]+):(?:"([^"]*)"|(\S+))|(\S+)/gi
  let match: RegExpExecArray | null
  while ((match = tokenRe.exec(raw)) !== null) {
    const key = match[1]?.toLowerCase()
    const value = (match[2] ?? match[3] ?? '').trim()
    if (key) {
      const lower = value.toLowerCase()
      if (key === 'tag' && lower) {
        result.tags.push(canonicalIconTag(lower))
        continue
      }
      if (key === 'format' && (ICON_FORMATS as readonly string[]).includes(lower)) {
        result.format = lower
        continue
      }
      if (key === 'is') {
        if (lower === 'favorite' || lower === 'favorites' || lower === 'favorited') {
          result.favorite = true
          continue
        }
        if (lower === 'pinned' || lower === 'pin') {
          result.pinned = true
          continue
        }
        if (lower === 'recent') {
          result.recent = true
          continue
        }
        if (lower === 'mono' || lower === 'multi') {
          result.colorMode = lower
          continue
        }
      }
      if (key === 'used') {
        const range = parseUsed(value)
        if (range.min !== undefined) result.usedMin = range.min
        if (range.max !== undefined) result.usedMax = range.max
        if (range.min !== undefined || range.max !== undefined) continue
      }
      if (key === 'license' && value) {
        result.license = lower
        continue
      }
      if (key === 'author' && value) {
        result.author = lower
        continue
      }
      if (key === 'source' && value) {
        result.source = lower
        continue
      }
      if (key === 'collection' && value) {
        result.collectionId = value
        continue
      }
    }
    const term = match[4] ?? value
    if (term) textTerms.push(ICON_SEARCH_SYNONYMS[term.toLowerCase()] ?? term)
  }
  result.text = textTerms.join(' ').trim()
  return result
}

export const ICON_SEARCH_SUGGESTIONS = [
  'tag:line',
  'format:svg',
  'is:favorite',
  'is:pinned',
  'is:mono',
  'used:>=10',
  'license:mit',
  'author:lucide',
  'source:https',
  'used:10-50',
] as const