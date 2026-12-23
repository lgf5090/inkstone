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
  source?: string
  collectionId?: string
}

const SYNONYMS: Record<string, string> = {
  trash: 'delete',
  gear: 'settings',
  cog: 'settings',
  magnifier: 'search',
  house: 'home',
  pencil: 'edit',
  person: 'user',
  close: 'x',
  arrows: 'arrow',
  notification: 'bell',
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
        result.tags.push(lower)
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
    if (term) textTerms.push(SYNONYMS[term.toLowerCase()] ?? term)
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
  'source:https',
] as const