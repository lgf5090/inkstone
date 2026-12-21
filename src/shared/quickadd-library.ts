/** QuickAdd library parsing, tree repair and stored record decoding. */
import { QUICKADD_APP, QUICKADD_KIND, QUICKADD_LIMITS, QUICKADD_VERSION, PERIODS, DEFAULT_PERIODIC } from './quickadd-schema'
import type { QuickAddPeriod, QuickAddChoice, QuickAddPeriodicSettings, QuickAddSettings, QuickAddLibrary, QuickAddParseResult } from './quickadd-schema'
import { defaultQuickAddSettings } from './quickadd-factories'
import { boolOf, isRecord, normalizeFolderPath, normalizeGlobalVars, normalizeQuickAddChoice, normalizeRecent, normalizeRef, oneLine, pick } from './quickadd-normalize'
import { flattenChoices } from './quickadd-tree'


/**
 * Choices are stored flat and assembled into a tree by `parentId`, so a hostile or hand-edited
 * record can point a child at a missing parent, at itself, or into a cycle. All three are fixed
 * here rather than at read time: an orphan becomes a root, and `depthFrom` reports a cycle as
 * infinitely deep, which detaches the entry that closes it. A parent that is not a group is a lie
 * of the same kind.
 */
function repairTree(choices: QuickAddChoice[]): QuickAddChoice[] {
  const byId = new Map(choices.map((choice) => [choice.id, choice]))
  const depthFrom = (choice: QuickAddChoice): number => {
    let depth = 0
    const walked = new Set<string>([choice.id])
    let parent = choice.parentId ? byId.get(choice.parentId) : null
    while (parent) {
      if (walked.has(parent.id)) return Number.POSITIVE_INFINITY
      walked.add(parent.id)
      depth += 1
      parent = parent.parentId ? byId.get(parent.parentId) : null
    }
    return depth
  }
  for (const choice of choices) {
    if (!choice.parentId) continue
    const parent = byId.get(choice.parentId)
    if (!parent || parent.type !== 'group' || depthFrom(choice) >= QUICKADD_LIMITS.maxDepth)
      choice.parentId = null
  }
  return choices
}

function resequence(choices: QuickAddChoice[]): QuickAddChoice[] {
  const sorted = choices.toSorted((a, b) => a.position - b.position || a.name.localeCompare(b.name))
  const nextPosition = new Map<string, number>()
  for (const choice of sorted) {
    const key = choice.parentId ?? ''
    const next = nextPosition.get(key) ?? 0
    choice.position = next
    nextPosition.set(key, next + 1)
  }
  return flattenChoices(sorted)
}

/**
 * A macro step that runs another choice is the one reference the record owns, so a dangling one is
 * dropped: running a deleted choice would silently do nothing. Template ids point into the template
 * library, which is a separate record, so they survive here and are reported at run time instead.
 */
export function parseQuickAddLibrary(value: unknown): QuickAddParseResult {
  if (!isRecord(value)) return { data: null, dropped: 0, truncated: false }
  if (value.app !== QUICKADD_APP || value.kind !== QUICKADD_KIND)
    return { data: null, dropped: 0, truncated: false }
  const rawChoices = Array.isArray(value.choices) ? value.choices : []
  let dropped = 0
  let truncated = false
  if (rawChoices.length > QUICKADD_LIMITS.maxChoices) {
    truncated = true
    dropped += rawChoices.length - QUICKADD_LIMITS.maxChoices
  }
  const seen = new Set<string>()
  const choices: QuickAddChoice[] = []
  for (const candidate of rawChoices.slice(0, QUICKADD_LIMITS.maxChoices)) {
    const choice = normalizeQuickAddChoice(candidate)
    if (!choice || seen.has(choice.id)) {
      dropped += 1
      continue
    }
    seen.add(choice.id)
    choices.push(choice)
  }
  for (const choice of choices) {
    if (choice.type !== 'macro') continue
    choice.steps = choice.steps.filter((step) => step.kind !== 'choice' || !step.choiceId || seen.has(step.choiceId))
  }
  const settings = normalizeQuickAddSettings(value.settings, seen)
  return {
    data: { version: QUICKADD_VERSION, settings, choices: resequence(repairTree(choices)) },
    dropped,
    truncated,
  }
}

export function normalizeQuickAddSettings(value: unknown, knownIds: ReadonlySet<string> = new Set()): QuickAddSettings {
  const fallback = defaultQuickAddSettings()
  if (!isRecord(value)) return fallback
  const periodic = isRecord(value.periodic) ? value.periodic : {}
  return {
    enabled: boolOf(value.enabled, fallback.enabled),
    notifications: boolOf(value.notifications, fallback.notifications),
    cancelNotice: boolOf(value.cancelNotice, fallback.cancelNotice),
    selectionAsValue: boolOf(value.selectionAsValue, fallback.selectionAsValue),
    searchNestedChoices: boolOf(value.searchNestedChoices, fallback.searchNestedChoices),
    onePage: pick(value.onePage, ['always', 'auto', 'never'] as const, fallback.onePage),
    drafts: boolOf(value.drafts, fallback.drafts),
    startupScope: pick(value.startupScope, ['session', 'day'] as const, fallback.startupScope),
    defaultFolder: normalizeFolderPath(value.defaultFolder),
    dateFormat: oneLine(value.dateFormat, 40) || fallback.dateFormat,
    timeFormat: oneLine(value.timeFormat, 40) || fallback.timeFormat,
    globalVars: normalizeGlobalVars(value.globalVars),
    periodic: Object.fromEntries(PERIODS.map((period) => {
      const source = isRecord(periodic[period]) ? periodic[period] : {}
      return [period, {
        folder: normalizeFolderPath(source.folder),
        format: oneLine(source.format, 40) || DEFAULT_PERIODIC[period].format,
        templateId: normalizeRef(source.templateId),
      } satisfies QuickAddPeriodicSettings]
    })) as Record<QuickAddPeriod, QuickAddPeriodicSettings>,
    recent: normalizeRecent(value.recent, knownIds),
  }
}

/**
 * The lenient entry point: what an account record or an IndexedDB row holds is the parsed library,
 * which has lost the transport header. A bare `{choices}` is still only read as a library when it
 * really carries a choices array.
 */
export function parseQuickAddRecord(value: unknown): QuickAddParseResult {
  if (!isRecord(value)) return { data: null, dropped: 0, truncated: false }
  if (value.app === QUICKADD_APP && value.kind === QUICKADD_KIND) return parseQuickAddLibrary(value)
  if (Array.isArray(value.choices))
    return parseQuickAddLibrary({ ...value, app: QUICKADD_APP, kind: QUICKADD_KIND, version: QUICKADD_VERSION })
  return { data: null, dropped: 0, truncated: false }
}

export function parseQuickAddText(text: string): QuickAddParseResult {
  const empty: QuickAddParseResult = { data: null, dropped: 0, truncated: false }
  if (typeof text !== 'string' || text.length > QUICKADD_LIMITS.maxPayloadLength) return empty
  let value: unknown
  try {
    value = JSON.parse(text)
  }
  catch {
    return empty
  }
  return parseQuickAddLibrary(value)
}

/**
 * Read the `{ savedAt, version, library }` envelope an account stores in `users.quickadd` in the
 * shape a backup can carry. Junk, an unreadable library and an empty column all come back as null,
 * so a broken column never takes a whole export down with it.
 */
export function quickAddLibraryFromStored(raw: string | null | undefined): QuickAddLibrary | null {
  if (typeof raw !== 'string' || raw === '') return null
  let envelope: unknown
  try {
    envelope = JSON.parse(raw)
  }
  catch {
    return null
  }
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) return null
  const inner = (envelope as { library?: unknown }).library
  if (!inner || typeof inner !== 'object' || Array.isArray(inner)) return null
  return parseQuickAddRecord(inner).data
}
