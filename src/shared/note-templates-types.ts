import type { MessageKey } from './locales/en-US'
import type { NoteTemplate, NoteTemplateCategory } from './types'

export interface BuiltinTemplateCategoryDef {
  id: string
  nameKey: MessageKey
  position: number
  icon: string
  color: string
}

/**
 * Cross-cutting labels (not categories) used to tag built-in templates. Each
 * key maps to a localized label; user templates keep arbitrary free-form tags.
 */

export type BuiltinTemplateTagKey =
  | 'checklist'
  | 'table'
  | 'daily'
  | 'weekly'
  | 'goal'
  | 'review'
  | 'study'
  | 'work'
  | 'life'
  | 'writing'
  | 'tech'
  | 'finance'
  | 'health'
  | 'travel'
  | 'decision'
  | 'meeting'
  | 'planning'

export const BUILTIN_TEMPLATE_TAG_LABELS: Record<BuiltinTemplateTagKey, MessageKey> = {
  checklist: 'template.tag.checklist',
  table: 'template.tag.table',
  daily: 'template.tag.daily',
  weekly: 'template.tag.weekly',
  goal: 'template.tag.goal',
  review: 'template.tag.review',
  study: 'template.tag.study',
  work: 'template.tag.work',
  life: 'template.tag.life',
  writing: 'template.tag.writing',
  tech: 'template.tag.tech',
  finance: 'template.tag.finance',
  health: 'template.tag.health',
  travel: 'template.tag.travel',
  decision: 'template.tag.decision',
  meeting: 'template.tag.meeting',
  planning: 'template.tag.planning',
}

export interface BuiltinTemplateDef {
  id: string
  categoryId: string
  nameKey: MessageKey
  descriptionKey: MessageKey
  contentKey: MessageKey
  tags: BuiltinTemplateTagKey[]
}

/**
 * Portable format for exporting/importing a user's template library. Only
 * user-created templates and categories are exported; built-ins are re-seeded
 * by the app itself and stay out of the file.
 */
export interface TemplateLibraryExport {
  app: 'inkstone'
  kind: 'template-library'
  version: 1
  exportedAt: number
  categories: NoteTemplateCategory[]
  templates: NoteTemplate[]
}

/**
 * Bounds applied to an imported library. An export file is untrusted input of
 * arbitrary size, so every variable-length field is clamped here rather than
 * at each consumer, and the entry counts are capped so one paste cannot grow the
 * IndexedDB record past what the gallery can render.
 */
export const TEMPLATE_IMPORT_LIMITS = {
  maxTemplates: 2000,
  maxCategories: 200,
  maxNameLength: 120,
  maxDescriptionLength: 240,
  maxContentLength: 64 * 1024,
  maxTagLength: 30,
  maxTagsPerTemplate: 8,
  maxIdLength: 64,
  maxTextLength: 8 * 1024 * 1024,
  /**
   * Ceiling on the combined body size of one import. The per-entry cap alone
   * would let a file of 2000 full-size templates ask the browser to store 128 MB
   * under a single IndexedDB key.
   */
  maxTotalContentLength: 4 * 1024 * 1024,
} as const

export interface TemplateLibraryParseResult {
  data: TemplateLibraryExport | null
  /** Entries dropped for being malformed or over budget; reported so the UI can say so out loud. */
  dropped: number
  /** Entries dropped because their AI capability declaration was invalid. */
  invalidProtocols: number
  truncated: boolean
}
