/** Settings collection, project, dragger and todo normalization helpers. */
import { asRecord, booleanValue, enumValue, integerInRange, numberInRange } from './settings-coercion'
import type { DraggerBlockStyle, DraggerMenuOrders, DraggerMenuRootItemId, DurationFormatName, RssSavedView, SavedDataviewQuery, SavedNoteSearch, SavedTodoFilter, TemplaterFileTrigger, TemplaterFolderTrigger, TemplaterHotkey, TemplaterSettings, TodoFocusSettings, TodoSettings, TodoTemplate, TodoWorkdaySettings, UserSettings } from './types'
import { isRemindOffset } from './todos/reminders'
import { TASK_PRIORITIES } from './assistant'
import { ProjectPersonalViewFieldsSchema } from './project/validation'
import type { ProjectViewFields } from './project/model'
import { LIMITS } from './constants-core'
import { DRAGGER_BLOCK_STYLES_MAX, DRAGGER_CALLOUT_ITEM_IDS, DRAGGER_CONTENT_TOKEN, DRAGGER_HEADING_ITEM_IDS, DRAGGER_LIST_ITEM_IDS, DRAGGER_MENU_ROOT_IDS, DRAGGER_STYLE_ICON_MAX, DRAGGER_STYLE_ID, DRAGGER_STYLE_LABEL_MAX, DRAGGER_STYLE_PREFIX_MAX, DRAGGER_STYLE_TEMPLATE_MAX, DRAGGER_STYLE_VALUE_MAX, DRAGGER_STYLE_VARIABLES_MAX, DRAGGER_VARIABLE_NAME } from './constants-editor'
import { NOTE_SAVED_SEARCH_MAX, NOTE_SAVED_SEARCH_NAME_MAX, NOTE_SAVED_SEARCH_QUERY_MAX, OFFLINE_NOTES_MAX, TEMPLATER_FILE_CREATION_MODES, TEMPLATER_INTELLISENSE_RENDER, TEMPLATER_SCRIPT_POLICIES } from './constants-notes'
import { trimmedText } from './constants-properties'
import { RSS_SORT_ORDERS } from './constants-rss'
import { DEFAULT_TODO_FOCUS, DEFAULT_TODO_WORKDAY, TODO_FLOWTIME_BREAK_PERCENT_RANGE, TODO_FOCUS_MINUTES_RANGE, TODO_FOCUS_SOUNDS, TODO_FOCUS_STRATEGIES, TODO_GOAL_RANGE, TODO_POMODORO_EVERY_RANGE, TODO_SAVED_FILTER_MAX, TODO_SAVED_FILTER_NAME_MAX, TODO_SAVED_FILTER_QUERY_MAX, TODO_TAG_LIST_MAX, TODO_TEMPLATE_DESCRIPTION_MAX, TODO_TEMPLATE_MAX, TODO_TEMPLATE_NAME_MAX, TODO_TEMPLATE_STEP_MAX, TODO_TEMPLATE_TAG_MAX, TODO_TEMPLATE_TITLE_MAX, TODO_WORKDAY_ESTIMATE_RANGE } from './constants-todo'
import { DEFAULT_SETTINGS } from './settings-defaults'
/**
 * The templater section, rebuilt from the reader's blob rather than patched onto defaults.
 *
 * The lists are the reason. Each one is a set of references — a folder id, a template id, a chord — and a
 * reference that points at nothing is a rule that silently never fires, which is worse than a rule that is
 * gone: the reader would keep looking for the trigger they think they set. So an entry missing its id, or
 * carrying one longer than the ceiling, is dropped here, and a list past its ceiling keeps the entries that
 * fit in the order the reader wrote them. Nothing is repaired into a half-valid row.
 *
 * Ids are not checked against the note and template tables: this module is shared with the worker, which
 * has no view of them, and a row that has since been deleted is answered where it is read (a trigger whose
 * template is gone does nothing, and the settings screen says so).
 */
export function normalizeTemplaterSettings(value: unknown): TemplaterSettings {
  const source = asRecord(value)
  const defaults = DEFAULT_SETTINGS.templater
  return {
    syntaxHighlighting: booleanValue(source.syntaxHighlighting, defaults.syntaxHighlighting),
    syntaxHighlightingMobile: booleanValue(source.syntaxHighlightingMobile, defaults.syntaxHighlightingMobile),
    autoJumpToCursor: booleanValue(source.autoJumpToCursor, defaults.autoJumpToCursor),
    jumpToContentAfterCreate: booleanValue(source.jumpToContentAfterCreate, defaults.jumpToContentAfterCreate),
    intellisenseRender: enumValue(source.intellisenseRender, TEMPLATER_INTELLISENSE_RENDER, defaults.intellisenseRender),
    fileCreationMode: enumValue(source.fileCreationMode, TEMPLATER_FILE_CREATION_MODES, defaults.fileCreationMode),
    folderTemplates: templaterFolderTriggers(source.folderTemplates),
    fileTemplates: templaterFileTriggers(source.fileTemplates),
    ignoreFoldersOnCreation: templaterIds(source.ignoreFoldersOnCreation, LIMITS.templaterIgnoredFoldersMax),
    startupTemplates: templaterIds(source.startupTemplates, LIMITS.templaterStartupMax),
    templateHotkeys: templaterHotkeys(source.templateHotkeys),
    // Upstream stores the empty string for "no scripts folder"; one empty answer here is `null`, so a
    // settings blob written by an older build cannot leave two ways of saying the same thing in play.
    userScriptsFolderId: trimmedText(source.userScriptsFolderId, LIMITS.titleMaxLength) || null,
    communityScriptPolicy: enumValue(source.communityScriptPolicy, TEMPLATER_SCRIPT_POLICIES, defaults.communityScriptPolicy),
    webRequestsEnabled: booleanValue(source.webRequestsEnabled, defaults.webRequestsEnabled),
  }
}

/** A list of ids: strings only, each within the ceiling, no repeats, capped at `max` in the reader's order. */
export function templaterIds(value: unknown, max: number): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const kept: string[] = []
  for (const entry of value) {
    const id = typeof entry === 'string' ? entry.trim() : ''
    if (id === '' || id.length > LIMITS.templaterIdMaxLength || seen.has(id)) continue
    seen.add(id)
    kept.push(id)
    if (kept.length === max) break
  }
  return kept
}

/**
 * The folder trigger rows.
 *
 * A row needs a template to apply — that is the row's purpose — while its folder may be the tree root,
 * which is a real choice a reader can make rather than a missing half.
 */
export function templaterFolderTriggers(value: unknown): TemplaterFolderTrigger[] {
  if (!Array.isArray(value)) return []
  const kept: TemplaterFolderTrigger[] = []
  const seen = new Set<string>()
  for (const entry of value) {
    const row = asRecord(entry)
    const templateId = typeof row.templateId === 'string' ? row.templateId.trim() : ''
    if (templateId === '' || templateId.length > LIMITS.templaterIdMaxLength || seen.has(templateId)) continue
    const rawFolder = typeof row.folderId === 'string' ? row.folderId.trim() : ''
    // A folder id too long to be one is not "the root": filing the rule at the root would make it fire on
    // every new note, which is the opposite of what the reader wrote. The row goes instead.
    if (rawFolder.length > LIMITS.templaterIdMaxLength) continue
    const folderId = rawFolder === '' ? null : rawFolder
    seen.add(templateId)
    kept.push({ folderId, templateId })
    if (kept.length === LIMITS.templaterFolderTriggersMax) break
  }
  return kept
}

/** The pattern trigger rows. A rule with no pattern would match every path, so such a row is dropped. */
export function templaterFileTriggers(value: unknown): TemplaterFileTrigger[] {
  if (!Array.isArray(value)) return []
  const kept: TemplaterFileTrigger[] = []
  const seen = new Set<string>()
  for (const entry of value) {
    const row = asRecord(entry)
    const templateId = typeof row.templateId === 'string' ? row.templateId.trim() : ''
    const regex = typeof row.regex === 'string' ? row.regex.trim() : ''
    if (templateId === '' || templateId.length > LIMITS.templaterIdMaxLength || seen.has(templateId)) continue
    if (regex === '' || regex.length > LIMITS.templaterRegexMaxLength) continue
    seen.add(templateId)
    kept.push({ regex, templateId })
    if (kept.length === LIMITS.templaterFileTriggersMax) break
  }
  return kept
}

/**
 * The chord rows, keyed by template: one template can have one chord, because two on one id would be a
 * row the settings screen cannot draw without asking which one the reader means.
 */
export function templaterHotkeys(value: unknown): TemplaterHotkey[] {
  if (!Array.isArray(value)) return []
  const kept: TemplaterHotkey[] = []
  const seen = new Set<string>()
  for (const entry of value) {
    const row = asRecord(entry)
    const templateId = typeof row.templateId === 'string' ? row.templateId.trim() : ''
    if (templateId === '' || templateId.length > LIMITS.templaterIdMaxLength || seen.has(templateId)) continue
    const rawCombo = typeof row.combo === 'string' ? row.combo.trim() : ''
    // A chord longer than any key-catcher can produce is a corrupted row, and a sliced chord is a shortcut
    // that fires on keys nobody pressed. The row keeps its actions and answers "no chord", which the
    // settings screen draws as the empty state the reader can fill in again.
    const combo = rawCombo === '' || rawCombo.length > LIMITS.templaterComboMaxLength ? null : rawCombo
    seen.add(templateId)
    kept.push({
      templateId,
      combo,
      // A chord with neither action chosen is a row the reader is still filling in, and it must survive
      // the round trip as the default pair rather than being read as "insert and create".
      insert: booleanValue(row.insert, false),
      create: booleanValue(row.create, false),
    })
    if (kept.length === LIMITS.templaterHotkeysMax) break
  }
  return kept
}

export const DURATION_FORMATS: DurationFormatName[] = ['long', 'short', 'tiny']

/**
 * A saved query is a name and its text with a stable id, so reordering the list reads as an edit
 * rather than a delete plus an insert to the account snapshot. Both strings are capped because the
 * whole list travels inside the settings document.
 */
export function savedDataviewQueries(value: unknown): SavedDataviewQuery[] {
  if (!Array.isArray(value)) return []
  const out: SavedDataviewQuery[] = []
  const seen = new Set<string>()
  for (const item of value) {
    const record = asRecord(item)
    const name = trimmedText(record.name, 60)
    const query = typeof record.query === 'string' ? record.query.slice(0, 4000) : ''
    if (!name || !query) continue
    // The id is a local identifier, not a database row: a saved query that lost its id would be a
    // different entry to the account snapshot, so a shape-matching one is kept and a stray is dropped.
    const id = /^[a-z0-9][a-z0-9-]{3,63}$/i.test(String(record.id ?? '')) ? String(record.id).toLowerCase() : ''
    const key = id || `${name}\u0000${query}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ id: key, name, query })
    if (out.length >= 40) break
  }
  return out
}

/**
 * The saved filter lines, as the account keeps them.
 *
 * A line with no name or no query is not a filter anyone can reopen, so it is dropped rather than kept
 * as a blank row. The id is a local identifier like a saved query's: a shape-matching one is kept so a
 * rename is one entry, and a stray one is derived from the name and the line. The ceilings are what
 * keep a few dozen shortcuts from turning the settings blob into a library.
 */
export function savedTodoFilters(value: unknown): SavedTodoFilter[] {
  if (!Array.isArray(value)) return []
  const out: SavedTodoFilter[] = []
  const seen = new Set<string>()
  for (const item of value) {
    const record = asRecord(item)
    const name = trimmedText(record.name, TODO_SAVED_FILTER_NAME_MAX)
    const query = typeof record.query === 'string'
      ? record.query.trim().slice(0, TODO_SAVED_FILTER_QUERY_MAX)
      : ''
    if (!name || !query) continue
    const id = /^[a-z0-9][a-z0-9-]{3,63}$/i.test(String(record.id ?? '')) ? String(record.id).toLowerCase() : ''
    const key = id || `${name}\u0000${query}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ id: key, name, query })
    if (out.length >= TODO_SAVED_FILTER_MAX) break
  }
  return out
}

export function savedNoteSearches(value: unknown): SavedNoteSearch[] {
  if (!Array.isArray(value)) return []
  const out: SavedNoteSearch[] = []
  const seen = new Set<string>()
  for (const item of value) {
    const record = asRecord(item)
    const name = trimmedText(record.name, NOTE_SAVED_SEARCH_NAME_MAX)
    const query = typeof record.query === 'string'
      ? record.query.trim().slice(0, NOTE_SAVED_SEARCH_QUERY_MAX)
      : ''
    if (!name || !query) continue
    const id = /^[a-z0-9][a-z0-9-]{3,63}$/i.test(String(record.id ?? '')) ? String(record.id).toLowerCase() : ''
    const key = id || `${name}\u0000${query}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ id: key, name, query })
    if (out.length >= NOTE_SAVED_SEARCH_MAX) break
  }
  return out
}

export function rssSavedViews(value: unknown): RssSavedView[] {
  if (!Array.isArray(value)) return []
  const out: RssSavedView[] = []
  const seen = new Set<string>()
  for (const item of value) {
    const record = asRecord(item)
    const name = trimmedText(record.name, 80)
    const channel = typeof record.channel === 'string' ? record.channel : ''
    const query = typeof record.query === 'string' ? record.query.trim().slice(0, 200) : ''
    const sort = enumValue(record.sort, RSS_SORT_ORDERS, DEFAULT_SETTINGS.rss.sortOrder)
    if (!name || !/^(?:all|unread|starred|later|recent|hidden|feed:.{1,80}|group:.{1,80}|tag:.{1,120}|vault:.{1,80})$/.test(channel)) continue
    const id = /^[a-z0-9][a-z0-9-]{3,63}$/i.test(String(record.id ?? '')) ? String(record.id).toLowerCase() : ''
    const key = id || `${name}\u0000${channel}\u0000${query}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ id: key, name, channel, query, sort })
    if (out.length >= 20) break
  }
  return out
}

/** The kept task shapes, rebuilt from the stored blob. */
export function todoTemplates(value: unknown): TodoTemplate[] {
  if (!Array.isArray(value)) return []
  const out: TodoTemplate[] = []
  const seen = new Set<string>()
  for (const item of value) {
    const record = asRecord(item)
    const name = trimmedText(record.name, TODO_TEMPLATE_NAME_MAX)
    const title = trimmedText(record.title, TODO_TEMPLATE_TITLE_MAX)
    if (!name || !title) continue
    const id = /^[a-z0-9][a-z0-9-]{3,63}$/i.test(String(record.id ?? '')) ? String(record.id).toLowerCase() : ''
    const key = id || `${name}\u0000${title}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({
      id: key,
      name,
      title,
      description: trimmedText(record.description, TODO_TEMPLATE_DESCRIPTION_MAX),
      priority: enumValue(record.priority, TASK_PRIORITIES, 'medium'),
      listId: typeof record.listId === 'string' && record.listId.trim() ? record.listId.trim().slice(0, 64) : null,
      tags: stringList(record.tags, TODO_TEMPLATE_TAG_MAX, 40),
      steps: stringList(record.steps, TODO_TEMPLATE_STEP_MAX, 200),
      timeEstimate: typeof record.timeEstimate === 'number' && Number.isFinite(record.timeEstimate) && record.timeEstimate > 0
        ? record.timeEstimate
        : null,
    })
    if (out.length >= TODO_TEMPLATE_MAX) break
  }
  return out
}

export function stringList(value: unknown, max: number, maxLength: number): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    const text = trimmedText(item, maxLength)
    if (!text) continue
    const key = text.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(text)
    if (out.length >= max) break
  }
  return out
}

export function offlineNoteIds(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    const id = typeof item === 'string' && /^[0-9a-hjkmnp-tv-z]{26}$/.test(item) ? item : ''
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(id)
    if (out.length >= OFFLINE_NOTES_MAX) break
  }
  return out
}

/** The board marks one account may keep; a mark naming a board that no longer exists is dropped by the reader. */
export const PROJECT_BOARD_MARKS_MAX = 200

export function projectBoardIds(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    const id = typeof item === 'string' ? item.trim().slice(0, 64) : ''
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(id)
    if (out.length >= PROJECT_BOARD_MARKS_MAX) break
  }
  return out
}

export const PROJECT_NOTIFICATION_LEVELS = ['all', 'mentions', 'off'] as const

export type ProjectNotificationLevel = (typeof PROJECT_NOTIFICATION_LEVELS)[number]

/** Per-board choice: everything worth telling, only an @mention or assignment, or nothing at all. */
export function projectNotificationSettings(value: unknown): Record<string, ProjectNotificationLevel> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: Record<string, ProjectNotificationLevel> = {}
  let count = 0
  for (const [rawId, level] of Object.entries(value as Record<string, unknown>)) {
    if (count >= PROJECT_BOARD_MARKS_MAX) break
    const id = rawId.trim().slice(0, 64)
    if (!id || !(PROJECT_NOTIFICATION_LEVELS as readonly string[]).includes(String(level))) continue
    out[id] = level as ProjectNotificationLevel
    count += 1
  }
  return out
}

export const PROJECT_PERSONAL_VIEWS_MAX = 50

export const PROJECT_PERSONAL_VIEWS_MAX_BYTES = 12 * 1024

export function projectPersonalViews(value: unknown): Record<string, Partial<ProjectViewFields>> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: Record<string, Partial<ProjectViewFields>> = {}
  const encoder = new TextEncoder()
  let count = 0
  let bytes = 0
  for (const [key, fields] of Object.entries(value as Record<string, unknown>)) {
    if (count >= PROJECT_PERSONAL_VIEWS_MAX) break
    if (!key || key.length > 160 || !key.includes(':') || /[\u0000-\u001f]/.test(key)) continue
    const parsed = ProjectPersonalViewFieldsSchema.safeParse(fields)
    if (!parsed.success) continue
    const entryBytes = encoder.encode(`${key}:${JSON.stringify(parsed.data)}`).byteLength
    if (bytes + entryBytes > PROJECT_PERSONAL_VIEWS_MAX_BYTES) continue
    out[key] = parsed.data
    bytes += entryBytes
    count += 1
  }
  return out
}

export function halfStepInRange(value: unknown, range: readonly [number, number], fallback: number): number {
  const clamped = numberInRange(value, range[0], range[1], fallback)
  return Math.round(clamped * 2) / 2
}

export function uniqueFolderPaths(value: readonly unknown[], max: number): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    const path = typeof item === 'string' ? item.trim().replace(/^\/+|\/+$/g, '').slice(0, 120) : ''
    // The server compares folder names with COLLATE NOCASE, so two spellings of one folder would
    // otherwise occupy two slots that downrank exactly the same notes.
    const key = path.toLowerCase()
    if (!path || seen.has(key)) continue
    seen.add(key)
    out.push(path)
    if (out.length >= max) break
  }
  return out
}

/**
 * A handle's glyph or a style's icon: invisible code points go, because the glyph is painted into a
 * fixed box where a control character would leave an empty handle the reader cannot find.
 */
export function draggerGlyph(value: unknown, fallback: string, max: number): string {
  if (typeof value !== 'string') return fallback
  const kept = Array.from(value).filter((character) => !/[\p{Cc}\p{Cf}]/u.test(character)).slice(0, max).join('')
  return kept === '' ? fallback : kept
}

/**
 * A style's template keeps its line breaks — a multi-line block is the point of the field — but
 * nothing else invisible survives, so a stored template cannot smuggle a tab-run or a control byte
 * into a note.
 */
export function draggerTemplate(value: unknown, max: number, keepLineBreaks: boolean): string {
  if (typeof value !== 'string') return ''
  return Array.from(value)
    .filter((character) => keepLineBreaks && (character === '\n' || character === '\t')
      || !/[\p{Cc}\p{Cf}]/u.test(character))
    .slice(0, max)
    .join('')
}

export function draggerBlockStyles(value: unknown): DraggerBlockStyle[] {
  const styles = sanitizeBlockStyles(value)
  // A patch that left the editor alone is detected by comparing its keys by reference, so a stored
  // list that is already in the shape the sanitizer would write goes back out as the same array.
  return sameBlockStyles(value, styles) ? (value as DraggerBlockStyle[]) : styles
}

export function sanitizeBlockStyles(value: unknown): DraggerBlockStyle[] {
  if (!Array.isArray(value)) return []
  const styles: DraggerBlockStyle[] = []
  const seen = new Set<string>()
  for (const entry of value.slice(0, DRAGGER_BLOCK_STYLES_MAX)) {
    // A non-record reads as an empty one, and an empty record fails the id and token checks below.
    const record = asRecord(entry)
    const id = typeof record.id === 'string' ? record.id : ''
    const template = draggerTemplate(record.template, DRAGGER_STYLE_TEMPLATE_MAX, true)
    if (!DRAGGER_STYLE_ID.test(id) || seen.has(id)) continue
    if (!template.includes(DRAGGER_CONTENT_TOKEN)) continue
    const label = draggerTemplate(record.label, DRAGGER_STYLE_LABEL_MAX, false).trim()
    if (label === '') continue
    const style: DraggerBlockStyle = { id, label, icon: draggerGlyph(record.icon, '', DRAGGER_STYLE_ICON_MAX), template }
    const linePrefix = draggerTemplate(record.linePrefix, DRAGGER_STYLE_PREFIX_MAX, false)
    if (linePrefix !== '') style.linePrefix = linePrefix
    const variables = draggerStyleVariables(record.variables)
    if (Object.keys(variables).length > 0) style.variables = variables
    seen.add(id)
    styles.push(style)
  }
  return styles
}

export function draggerStyleVariables(value: unknown): Record<string, string> {
  const source = asRecord(value)
  const kept: Record<string, string> = {}
  for (const name of Object.keys(source).sort()) {
    if (Object.keys(kept).length >= DRAGGER_STYLE_VARIABLES_MAX) break
    if (name === 'content' || !DRAGGER_VARIABLE_NAME.test(name)) continue
    kept[name] = draggerTemplate(source[name], DRAGGER_STYLE_VALUE_MAX, true)
  }
  return kept
}

/**
 * One menu list: unknown, repeated, or non-string rows drop the whole list back to its default, so a
 * tampered order cannot hide a command the reader still expects. Missing rows are re-appended in
 * canonical order, which lets a new command join a list an older device already arranged.
 */
export function draggerMenuOrder(value: unknown, expected: readonly string[], fallback: readonly string[]): string[] {
  if (!Array.isArray(value)) return [...expected]
  const seen = new Set<string>()
  for (const entry of value) {
    if (typeof entry !== 'string' || !expected.includes(entry) || seen.has(entry)) return [...fallback]
    seen.add(entry)
  }
  return [...value as string[], ...expected.filter((id) => !seen.has(id))]
}

export function draggerMenuOrders(value: unknown, styleIds: readonly string[]): DraggerMenuOrders {
  const source = asRecord(value)
  const next: DraggerMenuOrders = {
    root: draggerMenuOrder(source.root, DRAGGER_MENU_ROOT_IDS, DEFAULT_SETTINGS.editor.draggerMenuOrders.root) as DraggerMenuRootItemId[],
    heading: draggerMenuOrder(source.heading, DRAGGER_HEADING_ITEM_IDS, DEFAULT_SETTINGS.editor.draggerMenuOrders.heading),
    list: draggerMenuOrder(source.list, DRAGGER_LIST_ITEM_IDS, DEFAULT_SETTINGS.editor.draggerMenuOrders.list),
    callout: draggerMenuOrder(source.callout, DRAGGER_CALLOUT_ITEM_IDS, DEFAULT_SETTINGS.editor.draggerMenuOrders.callout),
    custom: draggerKnownStyleOrder(source.custom, styleIds),
  }
  return sameMenuOrders(value, next) ? (value as DraggerMenuOrders) : next
}

/** Every list in `value` spelled exactly as `next` spells it — same rows, same order. */
export function sameMenuOrders(value: unknown, next: DraggerMenuOrders): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const source = value as Record<string, unknown>
  return (Object.keys(next) as (keyof DraggerMenuOrders)[]).every((key) => {
    const stored = source[key]
    return Array.isArray(stored) && stored.length === next[key].length
      && next[key].every((id, index) => stored[index] === id)
  })
}

/** Every style in `value` carrying the same fields, in the same order, as `next` writes them. */
export function sameBlockStyles(value: unknown, next: DraggerBlockStyle[]): boolean {
  if (!Array.isArray(value) || value.length !== next.length) return false
  return next.every((style, index) => {
    const stored = asRecord(value[index])
    const keys = ['id', 'label', 'icon', 'template', 'linePrefix', 'variables'] as const
    return keys.every((key) => sameStyleField(stored[key], style[key]))
  })
}

export function sameStyleField(stored: unknown, wanted: unknown): boolean {
  if (wanted === undefined) return stored === undefined || stored === null || stored === ''
  if (wanted && typeof wanted === 'object') {
    const source = asRecord(stored)
    const keys = Object.keys(wanted as Record<string, unknown>)
    return Object.keys(source).length === keys.length
      && keys.every((key) => source[key] === (wanted as Record<string, unknown>)[key])
  }
  return stored === wanted
}

export function draggerKnownStyleOrder(value: unknown, styleIds: readonly string[]): string[] {
  const kept: string[] = []
  const seen = new Set<string>()
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (typeof entry !== 'string' || !styleIds.includes(entry) || seen.has(entry)) continue
      seen.add(entry)
      kept.push(entry)
    }
  }
  // A style the order never heard of would be a menu row nobody can reach, so it joins the end: an
  // order can be re-arranged, a style the menu lost cannot be found again.
  return [...kept, ...styleIds.filter((id) => !seen.has(id))]
}

/**
 * Every group a settings patch may carry.
 *
 * Read off the defaults rather than written out by hand: a group named here and not there is a panel
 * whose switches move and never save, which is exactly how `tasks` was lost the first time.
 */
export const SETTINGS_SECTIONS = Object.keys(DEFAULT_SETTINGS) as (keyof UserSettings)[]

export function normalizeTodoTags(value: unknown): string {
  if (typeof value !== 'string')
    return ''
  const seen = new Set<string>()
  for (const part of value.split(',')) {
    const tag = part.trim().replace(/^#/, '').slice(0, LIMITS.tagNameMaxLength)
    if (tag)
      seen.add(tag)
    if (seen.size === TODO_TAG_LIST_MAX)
      break
  }
  return [...seen].join(',')
}

/**
 * The reader's default reminder tier.
 *
 * Read from the one list rather than a copy of it: a validator that has never heard of a tier folds the
 * setting to null, and the panel keeps showing the choice the merge silently threw away — which is the
 * shape this function's four-item list used to be. `none` is not a default, so it means "no reminder".
 */
export function todoRemindOffset(value: unknown): TodoSettings['defaultRemind'] {
  return isRemindOffset(value) && value !== 'none' ? value : null
}

/**
 * A stored daily or weekly goal: a whole count inside `TODO_GOAL_RANGE`, or null for no goal.
 *
 * Zero, a negative number, an empty field and anything that is not a finite number all read as
 * "off": a goal of nothing is not a goal, and one spelling for that is what keeps every reader of
 * the settings from testing two shapes. A fraction is rounded because a goal counts tasks, and an
 * over-long number is held to the same ceiling the field offers.
 */
export function todoGoal(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value))
    return null
  const rounded = Math.round(value)
  if (rounded <= TODO_GOAL_RANGE[0])
    return null
  return Math.min(TODO_GOAL_RANGE[1], rounded)
}

/**
 * The focus subgroup, rebuilt from whatever the account blob carried.
 *
 * Every key is read out of the stored object rather than kept as it arrived, so a blob that names a
 * strategy the overlay does not implement, or a length outside the field's own edges, reads back as
 * something the overlay can actually run: a word that is not a strategy or a sound is the default,
 * a number too long or too short is held to the edge it crossed, and anything that is not a finite
 * number at all is the documented default. A missing subgroup, a half-written one and one that
 * arrived as a string all take the same path, so no reader is left holding a session with no length.
 */
export function todoFocusSettings(value: unknown): TodoFocusSettings {
  const src = asRecord(value)
  const pomodoro = asRecord(src.pomodoro)
  const flowtime = asRecord(src.flowtime)
  return {
    enabled: booleanValue(src.enabled, DEFAULT_TODO_FOCUS.enabled),
    strategy: enumValue(src.strategy, TODO_FOCUS_STRATEGIES, DEFAULT_TODO_FOCUS.strategy),
    defaultMinutes: focusMinutes(src.defaultMinutes, DEFAULT_TODO_FOCUS.defaultMinutes),
    pomodoro: {
      work: focusMinutes(pomodoro.work, DEFAULT_TODO_FOCUS.pomodoro.work),
      short: focusMinutes(pomodoro.short, DEFAULT_TODO_FOCUS.pomodoro.short),
      long: focusMinutes(pomodoro.long, DEFAULT_TODO_FOCUS.pomodoro.long),
      every: integerInRange(
        pomodoro.every,
        TODO_POMODORO_EVERY_RANGE[0],
        TODO_POMODORO_EVERY_RANGE[1],
        DEFAULT_TODO_FOCUS.pomodoro.every,
      ),
    },
    flowtime: {
      breakEnabled: booleanValue(flowtime.breakEnabled, DEFAULT_TODO_FOCUS.flowtime.breakEnabled),
      breakPercentage: integerInRange(
        flowtime.breakPercentage,
        TODO_FLOWTIME_BREAK_PERCENT_RANGE[0],
        TODO_FLOWTIME_BREAK_PERCENT_RANGE[1],
        DEFAULT_TODO_FOCUS.flowtime.breakPercentage,
      ),
    },
    pauseTrackingDuringBreak: booleanValue(
      src.pauseTrackingDuringBreak,
      DEFAULT_TODO_FOCUS.pauseTrackingDuringBreak,
    ),
    // Every level is stored even while the overlay is the only thing that would play one: the panel
    // shows this row once the cues exist, and a setting the merge skipped is one it could never save.
    sound: enumValue(src.sound, TODO_FOCUS_SOUNDS, DEFAULT_TODO_FOCUS.sound),
  }
}

/**
 * The finish-day subgroup.
 *
 * `dailyEstimateMinutes` shares {@link todoGoal}'s spelling of "none" — zero, an empty field and
 * anything that is not a number all store null — because a day with no plan is not a day planned for
 * zero minutes, and the load the page divides by needs one way to say it has no denominator.
 */
export function todoWorkdaySettings(value: unknown): TodoWorkdaySettings {
  const src = asRecord(value)
  const estimate = src.dailyEstimateMinutes
  return {
    dailyEstimateMinutes: typeof estimate === 'number' && Number.isFinite(estimate)
      ? todoWorkdayEstimate(estimate)
      : null,
    finishDayEnabled: booleanValue(src.finishDayEnabled, DEFAULT_TODO_WORKDAY.finishDayEnabled),
  }
}

/**
 * A stored daily estimate: a whole number of minutes inside `TODO_WORKDAY_ESTIMATE_RANGE`, or null for
 * no plan. Zero and anything below the floor read as none, a fraction rounds to the minute it was
 * meant to be, and a number over the ceiling is held to it — the same three edges the field offers.
 */
export function todoWorkdayEstimate(value: number): number | null {
  const rounded = Math.round(value)
  if (rounded < TODO_WORKDAY_ESTIMATE_RANGE[0])
    return null
  return Math.min(TODO_WORKDAY_ESTIMATE_RANGE[1], rounded)
}

/** A whole-minute focus length held to `TODO_FOCUS_MINUTES_RANGE`; see {@link todoFocusSettings}. */
export function focusMinutes(value: unknown, fallback: number): number {
  return integerInRange(value, TODO_FOCUS_MINUTES_RANGE[0], TODO_FOCUS_MINUTES_RANGE[1], fallback)
}
