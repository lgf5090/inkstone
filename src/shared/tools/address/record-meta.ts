import { ADDRESS_LIMITS } from './constants'

/** Collapses the whitespace a pasted tag or category name arrives with. */
export function normalizeAddressTag(value: string): string {
  return value.trim().replace(/\s+/g, ' ')
}

export function normalizeAddressCategory(value: string): string {
  return value.trim().replace(/\s+/g, ' ')
}

/** Quotes and backslashes would break the JSON text the tag filter matches against. */
export function isValidAddressTag(value: string): boolean {
  if (!value || value.length > ADDRESS_LIMITS.maxTagLength) return false
  return !/["\\\u0000-\u001f]/.test(value)
}

export function isValidAddressCategory(value: string): boolean {
  if (value.length > ADDRESS_LIMITS.maxCategoryLength) return false
  return !/["\\\u0000-\u001f]/.test(value)
}

/** Same tag in a different case is the same tag; the first spelling wins. */
export function normalizeAddressTags(values: readonly string[]): string[] {
  const seen = new Set<string>()
  const tags: string[] = []
  for (const value of values) {
    const tag = normalizeAddressTag(value)
    if (!tag) continue
    const key = tag.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    tags.push(tag)
  }
  return tags
}
