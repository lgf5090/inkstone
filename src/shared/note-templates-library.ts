import { normalizeOrganizerIcon, organizerColorOrNull } from './organizer-colors'
import { parseTemplateProtocol } from './note-template-render'
import type { NoteTemplate, NoteTemplateCategory } from './types'
import {
  TEMPLATE_IMPORT_LIMITS,
  type TemplateLibraryExport,
  type TemplateLibraryParseResult,
} from './note-templates-types'

export function buildTemplateLibraryExport(
  categories: NoteTemplateCategory[],
  templates: NoteTemplate[],
): TemplateLibraryExport {
  return {
    app: 'inkstone',
    kind: 'template-library',
    version: 1,
    exportedAt: Date.now(),
    categories: categories.filter((category) => !category.builtin),
    templates: templates.filter((template) => !template.builtin),
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function clampText(value: string, maxLength: number): string {
  return value.length > maxLength ? value.slice(0, maxLength) : value
}

/** A hand-edited export can claim any date; the gallery prints it, so it gets a sane range. */
const EXPORTED_AT_MIN = 0
const EXPORTED_AT_MAX = Date.UTC(2100, 0, 1)

function clampTimestamp(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(Math.max(Math.trunc(value), EXPORTED_AT_MIN), EXPORTED_AT_MAX)
}

/**
 * The id character set the app itself generates (`tpl-`/`cat-` plus a base32 tail)
 * and nothing wider: an id becomes a `data-template-id` attribute, a CSS selector
 * and a map key, so a newline or a quote in an imported id is a bug waiting in the
 * gallery rather than data worth keeping.
 */
const EXPORT_ID_RE = /^[0-9a-z_-]{1,64}$/

function isExportId(value: unknown): value is string {
  return typeof value === 'string' && EXPORT_ID_RE.test(value)
}

/**
 * Parses and validates an exported template library. Returns a null `data` when
 * the payload is not a well-formed export; malformed entries are dropped
 * individually so a partially broken file can still be imported.
 */
export function parseTemplateLibraryExport(
  text: string,
  options: { keepFlags?: boolean } = {},
): TemplateLibraryParseResult {
  const empty: TemplateLibraryParseResult = { data: null, dropped: 0, invalidProtocols: 0, truncated: false }
  if (text.length > TEMPLATE_IMPORT_LIMITS.maxTextLength) return empty
  let value: unknown
  try {
    value = JSON.parse(text)
  }
  catch {
    return empty
  }
  if (!isRecord(value) || value.app !== 'inkstone' || value.kind !== 'template-library' || value.version !== 1)
    return empty
  let dropped = 0
  let invalidProtocols = 0
  let truncated = false
  const rawCategories = Array.isArray(value.categories) ? value.categories : []
  const rawTemplates = Array.isArray(value.templates) ? value.templates : []
  if (rawCategories.length > TEMPLATE_IMPORT_LIMITS.maxCategories) {
    truncated = true
    dropped += rawCategories.length - TEMPLATE_IMPORT_LIMITS.maxCategories
  }
  if (rawTemplates.length > TEMPLATE_IMPORT_LIMITS.maxTemplates) {
    truncated = true
    dropped += rawTemplates.length - TEMPLATE_IMPORT_LIMITS.maxTemplates
  }
  const seenCategoryIds = new Set<string>()
  const categories: NoteTemplateCategory[] = []
  for (const candidate of rawCategories.slice(0, TEMPLATE_IMPORT_LIMITS.maxCategories)) {
    if (!isExportCategory(candidate)) {
      dropped++
      continue
    }
    const category = normalizeExportCategory(candidate)
    if (seenCategoryIds.has(category.id)) {
      dropped++
      continue
    }
    seenCategoryIds.add(category.id)
    categories.push(category)
  }
  const templates: NoteTemplate[] = []
  let contentBudget = TEMPLATE_IMPORT_LIMITS.maxTotalContentLength
  for (const candidate of rawTemplates.slice(0, TEMPLATE_IMPORT_LIMITS.maxTemplates)) {
    const template = normalizeExportTemplate(candidate, options.keepFlags === true)
    if (!template) {
      dropped++
      continue
    }
    // The capability declaration is a security boundary, so a file that names an unknown tool is
    // refused entry rather than imported into a library where the run would silently lose it.
    if (parseTemplateProtocol(template.content).errors.length > 0) {
      dropped++
      invalidProtocols++
      continue
    }
    // A body the reader wrote is code once Templater is in the library, and a command cut in half imports as
    // a template that prints `<% …` forever. The clamp is the right size limit to keep — it is what stops one
    // paste filling the store — but it may not be silent: `truncated` is the flag the import dialog and the
    // save route already refuse on.
    if (
      typeof candidate === 'object' && candidate !== null && typeof (candidate as { content?: unknown }).content === 'string'
      && (candidate as { content: string }).content.length > TEMPLATE_IMPORT_LIMITS.maxContentLength
    ) {
      truncated = true
    }
    if (template.content.length > contentBudget) {
      truncated = true
      dropped++
      continue
    }
    contentBudget -= template.content.length
    templates.push(template)
  }
  return {
    data: {
      app: 'inkstone',
      kind: 'template-library',
      version: 1,
      exportedAt: clampTimestamp(value.exportedAt, Date.now()),
      categories,
      templates,
    },
    dropped,
    invalidProtocols,
    truncated,
  }
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isExportCategory(value: unknown): value is NoteTemplateCategory {
  if (!isRecord(value)) return false
  return isExportId(value.id) &&
    typeof value.name === 'string' &&
    value.builtin === false &&
    isFiniteNumber(value.position) &&
    isFiniteNumber(value.createdAt)
}

function normalizeExportCategory(value: NoteTemplateCategory): NoteTemplateCategory {
  return {
    ...value,
    id: clampText(value.id, TEMPLATE_IMPORT_LIMITS.maxIdLength),
    name: clampText(value.name, TEMPLATE_IMPORT_LIMITS.maxNameLength),
    icon: normalizeOrganizerIcon(value.icon ?? null),
    color: organizerColorOrNull(value.color),
  }
}

/** Validates one entry and clamps its fields; returns null when it is unusable. */
function normalizeExportTemplate(value: unknown, keepFlags: boolean): NoteTemplate | null {
  if (!isRecord(value)) return null
  if (!isExportId(value.id) ||
    typeof value.name !== 'string' ||
    typeof value.description !== 'string' ||
    typeof value.content !== 'string' ||
    value.builtin !== false ||
    typeof value.isPinned !== 'boolean' ||
    typeof value.isStarred !== 'boolean' ||
    !Array.isArray(value.tags) ||
    !value.tags.every((tag) => typeof tag === 'string') ||
    !isFiniteNumber(value.createdAt) ||
    !isFiniteNumber(value.updatedAt)) {
    return null
  }
  const template: NoteTemplate = {
    id: clampText(value.id, TEMPLATE_IMPORT_LIMITS.maxIdLength),
    categoryId: typeof value.categoryId === 'string' && isExportId(value.categoryId)
      ? value.categoryId
      : null,
    name: clampText(value.name, TEMPLATE_IMPORT_LIMITS.maxNameLength),
    description: clampText(value.description, TEMPLATE_IMPORT_LIMITS.maxDescriptionLength),
    content: clampText(value.content, TEMPLATE_IMPORT_LIMITS.maxContentLength),
    tags: value.tags
      .slice(0, TEMPLATE_IMPORT_LIMITS.maxTagsPerTemplate)
      .map((tag) => clampText(tag, TEMPLATE_IMPORT_LIMITS.maxTagLength)),
    builtin: false,
    // A file from another device must not pre-pin the gallery; the account's own
    // snapshot is the user's library, so it round-trips the marks unchanged.
    isPinned: keepFlags ? value.isPinned : false,
    isStarred: keepFlags ? value.isStarred : false,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
  }
  return template.id && template.content ? template : null
}
