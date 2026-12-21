/**
 * Built-in template library catalog.
 *
 * The gallery is seeded per user from this catalog on first run. Names,
 * descriptions and Markdown bodies live in the locale resources (one entry per
 * language), so the catalog only references message keys. Bump
 * `TEMPLATE_SEED_VERSION` when adding or changing built-in entries: hydration
 * merges the missing/updated entries into existing user libraries without
 * touching user-created templates or user edits.
 */

export { BUILTIN_TEMPLATE_TAG_LABELS, TEMPLATE_IMPORT_LIMITS } from './note-templates-types'
export type { BuiltinTemplateDef, TemplateLibraryExport, TemplateLibraryParseResult } from './note-templates-types'
export { TEMPLATE_SEED_VERSION, BUILTIN_TEMPLATE_CATEGORIES, BUILTIN_TEMPLATE_DEFS } from './note-templates-catalog'
export { buildTemplateLibraryExport, parseTemplateLibraryExport } from './note-templates-library'
