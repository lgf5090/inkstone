/** Shared pinyin key derivation used by both client search and the Worker track index. */
export const PINYIN_TEXT_LIMIT = 200
const HAN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff]/

export type PinyinReadingFn = (
  text: string,
  options: { pattern?: 'first'; toneType?: 'none'; type?: 'array' },
) => string[]

export interface PinyinKeys {
  initials: string
  full: string
}

export function textNeedsPinyinReading(text: string): boolean {
  return text.length <= PINYIN_TEXT_LIMIT && HAN.test(text)
}

export function derivePinyinKeys(fn: PinyinReadingFn, text: string): PinyinKeys | null {
  if (!textNeedsPinyinReading(text)) return null
  const initials = fn(text, { pattern: 'first', toneType: 'none', type: 'array' }).join('').toLowerCase().replace(/[^a-z0-9]/g, '')
  const full = fn(text, { toneType: 'none', type: 'array' }).join('').toLowerCase().replace(/[^a-z0-9]/g, '')
  return initials || full ? { initials, full } : null
}

export function normalizePinyinQuery(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '')
}
