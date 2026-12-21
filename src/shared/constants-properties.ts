/** Property and task status option helpers and limits. */
import type { PropertyColorChoice, PropertyFormatChoice, PropertyProgressChoice, TaskStatusSetting } from './types'
import { asRecord } from './settings-coercion'
export const PROPERTY_NAME_MAX = 60

export const PROPERTY_LIST_MAX = 80

export const PROPERTY_COVER_NAMES_MAX = 8

export const PROPERTY_COLOR_RULES_MAX = 60

export const PROPERTY_COLOR_VALUES_MAX = 40

export const PROPERTY_COLOR_TEXT_MAX = 120

export const PROPERTY_FORMAT_RULES_MAX = 60

export const PROPERTY_TEMPLATE_MAX = 512

export const PROPERTY_PROGRESS_RULES_MAX = 60

export const PROPERTY_SELECT_RULES_MAX = 60

export const PROPERTY_SELECT_OPTIONS_MAX = 24

export const PROPERTY_DATE_PATTERN_MAX = 120

export const PROPERTY_COVER_WIDTH_RANGE = [60, 900] as const

export const PROPERTY_BANNER_HEIGHT_RANGE = [40, 600] as const

export const PROPERTY_ICON_SIZE_RANGE = [16, 240] as const

export const QUICK_SEARCH_KEYS = ['off', 'ctrl', 'alt', 'meta'] as const

export const HEX_COLOR = /^#[0-9a-f]{6}$/i

export const PROPERTY_BUDGET_TOTAL = 8192

export interface SizeBudget {
  remaining: number
}

export function charge(budget: SizeBudget, size: number): boolean {
  if (budget.remaining < size)
    return false
  budget.remaining -= size
  return true
}

export function propertyColorValue(value: unknown): string | null | undefined {
  if (value === undefined)
    return undefined
  if (value === null)
    return null
  if (typeof value !== 'string')
    return undefined
  const text = value.trim()
  if (text === 'default' || text === 'none' || text === 'accent')
    return text
  return HEX_COLOR.test(text) ? text.toLocaleLowerCase() : undefined
}

export function propertyNameList(value: unknown, max: number, budget?: SizeBudget): string[] {
  if (!Array.isArray(value))
    return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string')
      continue
    const name = item.trim().slice(0, PROPERTY_NAME_MAX)
    const key = name.toLocaleLowerCase()
    if (!name || seen.has(key))
      continue
    if (budget && !charge(budget, name.length + 3))
      break
    seen.add(key)
    out.push(name)
    if (out.length === max)
      break
  }
  return out
}

/** The status types the registry knows, and the only ones a stored row may claim. */
export const TASK_STATUS_TYPES = ['TODO', 'DONE', 'IN_PROGRESS', 'ON_HOLD', 'CANCELLED', 'NON_TASK'] as const

/**
 * The field names a `tasks` block knows how to hide, shared with the query parser's own list.
 *
 * Kept here rather than imported from the client because the server has to be able to say whether a
 * stored setting is a name at all: an unknown one would hide nothing and read as a broken switch.
 */
export const TASK_HIDEABLE_FIELDS = [
  'id', 'depends on', 'priority', 'recurrence rule', 'on completion',
  'created date', 'start date', 'scheduled date', 'due date', 'cancelled date', 'done date', 'tags',
] as const

/**
 * The reader's own status characters, kept to the shape the registry accepts.
 *
 * A row whose symbol is two characters, or whose type is a word no status means, would decide what a
 * click does in a way nobody can see in the panel — so it is dropped. Duplicate symbols go too: the
 * first one wins, because that is the one the registry would have used anyway.
 */
export function taskStatusList(value: unknown): TaskStatusSetting[] {
  if (!Array.isArray(value)) return []
  const out: TaskStatusSetting[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'object' || item === null) continue
    const row = item as Partial<TaskStatusSetting>
    const symbol = typeof row.symbol === 'string' ? row.symbol : ''
    const type = typeof row.type === 'string' ? row.type : ''
    const name = typeof row.name === 'string' ? row.name.trim().slice(0, 40) : ''
    if (symbol.length !== 1 || symbol === ']' || seen.has(symbol) || name === '') continue
    if (!(TASK_STATUS_TYPES as readonly string[]).includes(type)) continue
    const nextSymbol = typeof row.nextStatusSymbol === 'string' && row.nextStatusSymbol.length === 1 ? row.nextStatusSymbol : ' '
    out.push({ symbol, name, nextStatusSymbol: nextSymbol, type: type as TaskStatusSetting['type'], availableAsCommand: row.availableAsCommand === true })
    seen.add(symbol)
    if (out.length === 40) break
  }
  return out
}

/** Which fields a `tasks` block hides by default, limited to the names the block understands. */
export function taskFieldList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const name = item.trim().toLowerCase()
    if ((TASK_HIDEABLE_FIELDS as readonly string[]).includes(name) && !out.includes(name)) out.push(name)
    if (out.length === TASK_HIDEABLE_FIELDS.length) break
  }
  return out
}

export function propertyTextKey(value: unknown, max: number): string {
  if (typeof value !== 'string')
    return ''
  const text = value.trim()
  return text.length > max ? '' : text
}

export function colorMap(value: unknown, budget: SizeBudget): Record<string, Record<string, PropertyColorChoice>> {
  const out: Record<string, Record<string, PropertyColorChoice>> = {}
  for (const [rawName, rawRules] of Object.entries(asRecord(value))) {
    if (Object.keys(out).length === PROPERTY_COLOR_RULES_MAX)
      break
    const name = propertyTextKey(rawName, PROPERTY_NAME_MAX).toLocaleLowerCase()
    if (!name)
      continue
    if (!charge(budget, name.length + 8))
      break
    const rules: Record<string, PropertyColorChoice> = {}
    for (const [rawValue, rawChoice] of Object.entries(asRecord(rawRules))) {
      if (Object.keys(rules).length === PROPERTY_COLOR_VALUES_MAX)
        break
      const key = propertyTextKey(rawValue, PROPERTY_COLOR_TEXT_MAX)
      if (!key)
        continue
      const choice = asRecord(rawChoice)
      const pill = propertyColorValue(choice.pill)
      const text = propertyColorValue(choice.text)
      if (pill === undefined && text === undefined)
        continue
      const entry: PropertyColorChoice = {}
      if (pill !== undefined)
        entry.pill = pill
      if (text !== undefined)
        entry.text = text
      if (!charge(budget, key.length + 40))
        break
      rules[key] = entry
    }
    if (Object.keys(rules).length)
      out[name] = rules
  }
  return out
}

export function progressMap(value: unknown, budget: SizeBudget): Record<string, PropertyProgressChoice> {
  const out: Record<string, PropertyProgressChoice> = {}
  for (const [rawName, rawRule] of Object.entries(asRecord(value))) {
    if (Object.keys(out).length === PROPERTY_PROGRESS_RULES_MAX)
      break
    const name = propertyTextKey(rawName, PROPERTY_NAME_MAX).toLocaleLowerCase()
    if (!name)
      continue
    const rule = asRecord(rawRule)
    const entry: PropertyProgressChoice = {}
    const max = typeof rule.max === 'number' && Number.isFinite(rule.max) && rule.max !== 0
      ? Math.min(1_000_000, Math.max(-1_000_000, rule.max))
      : undefined
    const maxProperty = typeof rule.maxProperty === 'string' ? propertyTextKey(rule.maxProperty, PROPERTY_NAME_MAX) : undefined
    if (max !== undefined)
      entry.max = max
    if (maxProperty)
      entry.maxProperty = maxProperty
    if (rule.variant === 'circle')
      entry.variant = 'circle'
    if (entry.max === undefined && !entry.maxProperty)
      entry.max = 100
    if (!charge(budget, name.length + (entry.maxProperty?.length ?? 0) + 34))
      break
    out[name] = entry
  }
  return out
}

export function formatMap(value: unknown, budget: SizeBudget): Record<string, PropertyFormatChoice> {
  const out: Record<string, PropertyFormatChoice> = {}
  for (const [rawName, rawRule] of Object.entries(asRecord(value))) {
    if (Object.keys(out).length === PROPERTY_FORMAT_RULES_MAX)
      break
    const name = propertyTextKey(rawName, PROPERTY_NAME_MAX).toLocaleLowerCase()
    if (!name)
      continue
    const rule = asRecord(rawRule)
    const entry: PropertyFormatChoice = {}
    if (typeof rule.template === 'string') {
      const template = rule.template.slice(0, PROPERTY_TEMPLATE_MAX)
      if (template.trim())
        entry.template = template
    }
    if (rule.markdown === true)
      entry.markdown = true
    if (entry.template === undefined && !entry.markdown)
      continue
    if (!charge(budget, name.length + (entry.template?.length ?? 0) + 30))
      break
    out[name] = entry
  }
  return out
}

export function optionsMap(value: unknown, budget: SizeBudget): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const [rawName, rawOptions] of Object.entries(asRecord(value))) {
    if (Object.keys(out).length === PROPERTY_SELECT_RULES_MAX)
      break
    const name = propertyTextKey(rawName, PROPERTY_NAME_MAX).toLocaleLowerCase()
    if (!name)
      continue
    const options = propertyNameList(rawOptions, PROPERTY_SELECT_OPTIONS_MAX, budget)
      .map(item => item.slice(0, PROPERTY_COLOR_TEXT_MAX))
    if (options.length)
      out[name] = options
  }
  return out
}

export function hexOrNull(value: unknown): string | null {
  return typeof value === 'string' && HEX_COLOR.test(value.trim()) ? value.trim().toLocaleLowerCase() : null
}

export function trimmedText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}
