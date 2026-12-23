import { readJsonPreference, writeJsonPreference } from './preferences'

const STORAGE_KEY = 'inkstone.development.database.mask-sensitive'
const RULES_KEY = 'inkstone.development.database.mask-rules'

const SENSITIVE_NAME = /password|passwd|pwd|secret|token|api_?key|access_?key|private_?key|credential|card_?number|cvv|ssn/i

export const MASK_TEXT = '••••'
export const MAX_MASK_RULES = 50

export interface MaskRule {
  pattern: string
  replacement: string
}

let cachedRules: MaskRule[] | null = null

export function readMaskRules(): MaskRule[] {
  if (cachedRules) return cachedRules
  const parsed = readJsonPreference<unknown>(RULES_KEY, [])
  if (!Array.isArray(parsed)) {
    cachedRules = []
    return cachedRules
  }
  cachedRules = parsed.flatMap((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return []
    const record = entry as Record<string, unknown>
    if (typeof record.pattern !== 'string' || !record.pattern.trim()) return []
    const pattern = record.pattern.trim().slice(0, 120)
    try {
      new RegExp(pattern, 'i')
    } catch {
      return []
    }
    const replacement = typeof record.replacement === 'string' && record.replacement.length > 0
      ? record.replacement.slice(0, 32)
      : MASK_TEXT
    return [{ pattern, replacement }]
  }).slice(0, MAX_MASK_RULES)
  return cachedRules
}

export function writeMaskRules(rules: MaskRule[]): void {
  const cleaned = rules.slice(0, MAX_MASK_RULES).flatMap((rule) => {
    const pattern = rule.pattern.trim().slice(0, 120)
    if (!pattern) return []
    try {
      new RegExp(pattern, 'i')
    } catch {
      return []
    }
    return [{ pattern, replacement: rule.replacement.slice(0, 32) || MASK_TEXT }]
  })
  cachedRules = cleaned
  writeJsonPreference(RULES_KEY, cleaned)
}

function matchingRule(name: string): MaskRule | null {
  for (const rule of readMaskRules()) {
    const regex = new RegExp(rule.pattern, 'i')
    if (regex.test(name)) return rule
  }
  return null
}

/** Column-name heuristic shared by the grid, exports and screenshots. */
export function isSensitiveColumn(name: string): boolean {
  return matchingRule(name) !== null || SENSITIVE_NAME.test(name)
}

export function maskValue(value: unknown, replacement = MASK_TEXT): unknown {
  if (value === null || value === undefined) return value
  return replacement
}

export function maskRows(columns: string[], rows: unknown[][]): unknown[][] {
  const rules = columns.map((column) => {
    const custom = matchingRule(column)
    if (custom) return custom.replacement
    return SENSITIVE_NAME.test(column) ? MASK_TEXT : null
  })
  if (!rules.some((replacement) => replacement !== null)) return rows
  return rows.map((row) => row.map((value, index) => (rules[index] !== null ? maskValue(value, rules[index]!) : value)))
}

export function readMaskPreference(): boolean {
  return readJsonPreference<boolean>(STORAGE_KEY, false)
}

export function writeMaskPreference(enabled: boolean): void {
  writeJsonPreference(STORAGE_KEY, enabled)
}