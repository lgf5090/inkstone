/** Normalizers for QuickAdd folders, steps, choices and setting fragments. */
import { baseChoice } from './quickadd-factories'
import { organizerColorOrNull, normalizeOrganizerIcon } from './organizer-colors'
import { QUICKADD_LIMITS, QUICKADD_EDITOR_ACTIONS, QUICKADD_CONDITION_OPERATORS } from './quickadd-schema'
import type { QuickAddOpenPane, QuickAddLinkPlacement, QuickAddOpenLayout, QuickAddStep, QuickAddChoice, QuickAddGlobalVar, QuickAddRecentRun } from './quickadd-schema'

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function textOf(value: unknown, maxLength: number, fallback = ''): string {
  if (typeof value !== 'string') return fallback
  return value.length > maxLength ? value.slice(0, maxLength) : value
}

export function boolOf(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

export function countOf(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(Math.max(Math.trunc(value), min), max)
}

export function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? value as T : fallback
}

/**
 * A folder path is matched against folder names, so separators are normalised here rather than at
 * every call site. Trimming is not enough: `../` and `.` segments would otherwise name a folder the
 * user cannot see in the tree, and an embedded NUL would break the stored record.
 */
export function normalizeFolderPath(value: unknown): string {
  if (typeof value !== 'string') return ''
  const segments = value.split(/[\\/]/).map((part) => part.replace(/\0/g, '').trim())
  const kept: string[] = []
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..') continue
    kept.push(segment)
    if (kept.length > 24) break
  }
  return kept.join('/').slice(0, QUICKADD_LIMITS.maxPathLength)
}

export function oneLine(value: unknown, maxLength: number): string {
  return textOf(value, maxLength).replace(/[\r\n]+/g, ' ').trim()
}

export function normalizeTags(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const tags: string[] = []
  for (const raw of value.slice(0, 8)) {
    const tag = oneLine(raw, 30)
    if (!tag || seen.has(tag.toLowerCase())) continue
    seen.add(tag.toLowerCase())
    tags.push(tag)
  }
  return tags
}

const HOTKEY_RE = /^[\w+ -]{1,40}$/
const CHOICE_ID_RE = /^[0-9a-z_-]{1,64}$/
const VARIABLE_NAME_RE = /^[\w\u00a1-\uffff][\w \u00a1-\uffff-]{0,59}$/

/**
 * Names that would reach a prototype when a caller keys a plain object by the variable's name.
 * A global variable is user text, and a token's answer is text too, so the guard lives with the
 * name rather than at each place a name is used.
 */
const RESERVED_VARIABLE_NAMES = new Set(['__proto__', 'constructor', 'prototype', 'globalthis'])

export function normalizeHotkey(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const combo = value.trim().toLowerCase()
  if (!combo || !HOTKEY_RE.test(combo) || !/[a-z0-9]$/.test(combo)) return null
  if (!/(^|\+)(cmd|ctrl|alt|shift|meta)\+/.test(combo)) return null
  return combo.slice(0, 40)
}

export function normalizeRef(value: unknown): string | null {
  return typeof value === 'string' && CHOICE_ID_RE.test(value) ? value : null
}

export function normalizeVariableName(value: unknown): string {
  const name = oneLine(value, 60)
  if (!VARIABLE_NAME_RE.test(name)) return ''
  return RESERVED_VARIABLE_NAMES.has(name.toLowerCase()) ? '' : name
}

export function normalizeStep(value: unknown, depth: number): QuickAddStep | null {
  if (!isRecord(value) || depth > 2) return null
  switch (value.kind) {
    case 'choice':
      return { kind: 'choice', choiceId: normalizeRef(value.choiceId) ?? '' }
    case 'ask':
      return {
        kind: 'ask',
        variable: normalizeVariableName(value.variable),
        label: textOf(value.label, QUICKADD_LIMITS.maxTextLength),
        options: textOf(value.options, 4000),
      }
    case 'set':
      return {
        kind: 'set',
        variable: normalizeVariableName(value.variable),
        value: textOf(value.value, QUICKADD_LIMITS.maxFormatLength),
      }
    case 'insert':
      return { kind: 'insert', text: textOf(value.text, QUICKADD_LIMITS.maxFormatLength) }
    case 'create':
      return {
        kind: 'create',
        title: oneLine(value.title, QUICKADD_LIMITS.maxNameLength),
        templateId: normalizeRef(value.templateId),
        folderPath: normalizeFolderPath(value.folderPath),
        openAfter: boolOf(value.openAfter, true),
      }
    case 'capture':
      return {
        kind: 'capture',
        title: oneLine(value.title, QUICKADD_LIMITS.maxNameLength),
        text: textOf(value.text, QUICKADD_LIMITS.maxFormatLength),
        position: pick(value.position, ['bottom', 'top'] as const, 'bottom'),
      }
    case 'copy':
      return { kind: 'copy', text: textOf(value.text, QUICKADD_LIMITS.maxFormatLength) }
    case 'editor':
      return { kind: 'editor', action: pick(value.action, QUICKADD_EDITOR_ACTIONS, 'selectLine') }
    case 'open':
      return { kind: 'open', title: oneLine(value.title, QUICKADD_LIMITS.maxNameLength) }
    case 'command':
      return { kind: 'command', commandId: oneLine(value.commandId, 60) }
    case 'notify':
      return { kind: 'notify', text: oneLine(value.text, QUICKADD_LIMITS.maxTextLength) }
    case 'wait':
      return { kind: 'wait', ms: countOf(value.ms, 0, 30_000, 250) }
    case 'script':
      return {
        kind: 'script',
        name: oneLine(value.name, QUICKADD_LIMITS.maxTextLength),
        code: textOf(value.code, QUICKADD_LIMITS.maxScriptLength),
      }
    case 'if':
      return {
        kind: 'if',
        variable: normalizeVariableName(value.variable),
        operator: pick(value.operator, QUICKADD_CONDITION_OPERATORS, 'eq'),
        value: textOf(value.value, QUICKADD_LIMITS.maxTextLength),
        then: normalizeSteps(value.then, depth + 1),
        else: normalizeSteps(value.else, depth + 1),
      }
    default:
      return null
  }
}

export function normalizeSteps(value: unknown, depth: number): QuickAddStep[] {
  if (!Array.isArray(value)) return []
  const steps: QuickAddStep[] = []
  for (const candidate of value) {
    const step = normalizeStep(candidate, depth)
    if (step) steps.push(step)
    if (steps.length >= QUICKADD_LIMITS.maxSteps) break
  }
  return steps
}

export function normalizeQuickAddChoice(value: unknown): QuickAddChoice | null {
  if (!isRecord(value)) return null
  const id = normalizeRef(value.id)
  if (!id) return null
  const base = baseChoice({
    id,
    name: oneLine(value.name, QUICKADD_LIMITS.maxNameLength),
    parentId: normalizeRef(value.parentId),
    position: countOf(value.position, 0, 1_000_000, 0),
    icon: normalizeOrganizerIcon(typeof value.icon === 'string' ? value.icon : null),
    color: organizerColorOrNull(value.color),
    enabled: boolOf(value.enabled, true),
    asCommand: boolOf(value.asCommand, false),
    hotkey: normalizeHotkey(value.hotkey),
    dateOrigin: pick(value.dateOrigin, ['run', 'note', 'ask'] as const, 'run'),
    ...(value.pickDayCommand === true ? { pickDayCommand: true } : {}),
    onePage: value.onePage === undefined || value.onePage === null
      ? undefined
      : pick(value.onePage, ['always', 'auto', 'never'] as const, 'auto'),
    copyText: value.copyText === undefined ? undefined : textOf(value.copyText, QUICKADD_LIMITS.maxTextLength),
  })
  if (!base.name) return null

  switch (value.type) {
    case 'template': {
      const nameFormat = isRecord(value.nameFormat) ? value.nameFormat : {}
      return {
        ...base,
        type: 'template',
        templateId: normalizeRef(value.templateId),
        templatePick: pick(value.templatePick, ['fixed', 'ask'] as const, 'fixed'),
        templatePickCategory: normalizeRef(value.templatePickCategory),
        mode: pick(value.mode, ['new-note', 'insert-here'] as const, 'new-note'),
        folderMode: pick(value.folderMode, ['default', 'fixed', 'ask', 'source'] as const, 'default'),
        folderPath: normalizeFolderPath(value.folderPath),
        nameFormat: {
          enabled: boolOf(nameFormat.enabled, false),
          format: oneLine(nameFormat.format, QUICKADD_LIMITS.maxNameLength),
        },
        existing: pick(value.existing, ['ask', 'number', 'overwrite', 'cancel', 'appendTop', 'appendBottom'] as const, 'ask'),
        ...(value.insertPosition === 'cursor' || value.insertPosition === 'top'
          || value.insertPosition === 'bottom' || value.insertPosition === 'replace'
          ? { insertPosition: value.insertPosition }
          : {}),
        openAfter: boolOf(value.openAfter, true),
        ...normalizeOpening(value),
        ...normalizeBacklink(value),
        linkToSource: boolOf(value.linkToSource, false),
        copyLink: boolOf(value.copyLink, false),
        tags: normalizeTags(value.tags),
      }
    }
    case 'capture': {
      const format = isRecord(value.format) ? value.format : {}
      const property = isRecord(value.property) ? value.property : {}
      const propertyFormat = isRecord(property.format) ? property.format : {}
      const orderBy = isRecord(value.orderBy) ? value.orderBy : {}
      return {
        ...base,
        type: 'capture',
        targetMode: pick(value.targetMode, ['active', 'note'] as const, 'note'),
        targetTitle: oneLine(value.targetTitle, QUICKADD_LIMITS.maxNameLength),
        createIfMissing: boolOf(value.createIfMissing, true),
        createTemplateId: normalizeRef(value.createTemplateId),
        writePosition: pick(value.writePosition, ['bottom', 'top', 'insertAfter', 'insertBefore', 'cursor', 'lineAbove', 'lineBelow'] as const, 'bottom'),
        after: oneLine(value.after, QUICKADD_LIMITS.maxTextLength),
        before: oneLine(value.before, QUICKADD_LIMITS.maxTextLength),
        atSectionEnd: boolOf(value.atSectionEnd, false),
        considerSubsections: boolOf(value.considerSubsections, false),
        createLineIfMissing: boolOf(value.createLineIfMissing, true),
        createAt: pick(value.createAt, ['top', 'bottom', 'cursor', 'ordered'] as const, 'bottom'),
        inline: boolOf(value.inline, false),
        replaceExisting: boolOf(value.replaceExisting, false),
        promptHeading: boolOf(value.promptHeading, false),
        blankLine: pick(value.blankLine, ['auto', 'skip', 'none'] as const, 'auto'),
        orderBy: {
          by: pick(orderBy.by, ['lexical', 'date', 'numeric', 'semver', 'insertion'] as const, 'lexical'),
          direction: pick(orderBy.direction, ['asc', 'desc'] as const, 'desc'),
          dateFormat: oneLine(orderBy.dateFormat, 40) || 'YYYY-MM-DD',
          unparseable: pick(orderBy.unparseable, ['top', 'bottom'] as const, 'bottom'),
        },
        format: {
          enabled: boolOf(format.enabled, false),
          format: textOf(format.format, QUICKADD_LIMITS.maxFormatLength, '{{VALUE}}'),
        },
        task: boolOf(value.task, false),
        // Absent is the note, which is what every record written before this field meant; only the
        // to-do destination is worth storing, so a record stays as small as it was.
        ...(value.destination === 'todo' ? { destination: 'todo' as const } : {}),
        eachLine: boolOf(value.eachLine, false),
        useSelectionAsValue: typeof value.useSelectionAsValue === 'boolean' ? value.useSelectionAsValue : null,
        openAfter: boolOf(value.openAfter, false),
        ...normalizeOpening(value),
        ...normalizeBacklink(value),
        linkToSource: boolOf(value.linkToSource, false),
        copyLink: boolOf(value.copyLink, false),
        property: {
          enabled: boolOf(property.enabled, false),
          prompted: boolOf(property.prompted, false),
          name: oneLine(property.name, QUICKADD_LIMITS.maxTextLength),
          action: pick(property.action, ['set', 'append'] as const, 'set'),
          createIfMissing: boolOf(property.createIfMissing, true),
          format: {
            enabled: boolOf(propertyFormat.enabled, false),
            format: textOf(propertyFormat.format, QUICKADD_LIMITS.maxFormatLength, '{{VALUE}}'),
          },
        },
      }
    }
    case 'macro':
      return { ...base, type: 'macro', steps: normalizeSteps(value.steps, 0), runOnStartup: boolOf(value.runOnStartup, false) }
    case 'group':
      return { ...base, type: 'group', collapsed: boolOf(value.collapsed, false) }
    default:
      return null
  }
}

/**
 * The three opening fields are each optional and an unknown value is dropped rather than defaulted: a
 * record saying `openPane: 'drawer'` should keep behaving like the app's own default instead of being
 * quietly rewritten to a pane nobody chose.
 */
export function normalizeOpening(value: Record<string, unknown>): {
  openPane?: QuickAddOpenPane
  openLayout?: QuickAddOpenLayout
  openFocus?: boolean
} {
  const out: { openPane?: QuickAddOpenPane; openLayout?: QuickAddOpenLayout; openFocus?: boolean } = {}
  if (value.openPane === 'active' || value.openPane === 'other') out.openPane = value.openPane
  if (value.openLayout === 'inherit' || value.openLayout === 'live'
    || value.openLayout === 'split' || value.openLayout === 'preview') out.openLayout = value.openLayout
  if (typeof value.openFocus === 'boolean') out.openFocus = value.openFocus
  return out
}

const LINK_PLACEMENTS: readonly string[] = ['noteEnd', 'lineEnd', 'property']

/** A property name the reader typed: no colons, no line breaks, and not longer than a key worth storing. */
export function normalizeLinkProperty(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const clean = value.replace(/[\r\n]+/g, ' ').trim().replace(/\s+/g, ' ').slice(0, 60)
  // A colon would end the key where YAML reads it, and `__proto__` is never a property worth writing.
  if (clean === '' || clean.includes(':') || clean === '__proto__') return undefined
  return clean
}

/**
 * Where the backlink goes. A record that predates these fields keeps the behaviour it was written
 * with: the link at the end of the note, as a plain link, in a property called `source`.
 */
export function normalizeBacklink(value: Record<string, unknown>): {
  linkPlacement?: QuickAddLinkPlacement
  linkProperty?: string
  linkEmbed?: boolean
} {
  const out: { linkPlacement?: QuickAddLinkPlacement; linkProperty?: string; linkEmbed?: boolean } = {}
  if (typeof value.linkPlacement === 'string' && LINK_PLACEMENTS.includes(value.linkPlacement))
    out.linkPlacement = value.linkPlacement as QuickAddLinkPlacement
  const property = normalizeLinkProperty(value.linkProperty)
  if (property) out.linkProperty = property
  if (typeof value.linkEmbed === 'boolean') out.linkEmbed = value.linkEmbed
  return out
}

export function normalizeGlobalVars(value: unknown): QuickAddGlobalVar[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const vars: QuickAddGlobalVar[] = []
  for (const candidate of value) {
    if (!isRecord(candidate)) continue
    const name = normalizeVariableName(candidate.name)
    if (!name || seen.has(name.toLowerCase())) continue
    seen.add(name.toLowerCase())
    vars.push({ name, value: textOf(candidate.value, QUICKADD_LIMITS.maxFormatLength) })
    if (vars.length >= QUICKADD_LIMITS.maxGlobalVars) break
  }
  return vars
}

export function normalizeRecent(value: unknown, knownIds: ReadonlySet<string>): QuickAddRecentRun[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const recent: QuickAddRecentRun[] = []
  for (const candidate of value) {
    if (!isRecord(candidate)) continue
    const id = normalizeRef(candidate.id)
    if (!id || seen.has(id) || !knownIds.has(id)) continue
    seen.add(id)
    const at = typeof candidate.at === 'number' && Number.isFinite(candidate.at) ? Math.trunc(candidate.at) : 0
    recent.push({ id, at: Math.min(Math.max(at, 0), Date.UTC(2100, 0, 1)) })
    if (recent.length >= QUICKADD_LIMITS.maxRecent) break
  }
  return recent
}
