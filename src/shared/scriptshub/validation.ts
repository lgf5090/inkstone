import { z } from 'zod'
import { SCRIPT_LANGUAGES, type ScriptLanguageId } from './languages'

const ID_PATTERN = /^[0-9a-hjkmnp-tv-z]{26}$/
const MAX_BATCH_IDS = 100
const MAX_FILES = 32
const MAX_IMPORT_ENTRIES = 500

export const scriptshubIdSchema = z.string().regex(ID_PATTERN, 'Invalid ScriptsHub id')
export const scriptshubRevisionSchema = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER)

const languageSchema = z.enum(
  SCRIPT_LANGUAGES.map((language) => language.id) as [ScriptLanguageId, ...ScriptLanguageId[]],
)
const nullableIdSchema = scriptshubIdSchema.nullable().optional()
const queryIdSchema = z.union([z.literal(''), scriptshubIdSchema]).nullable().optional()
const expirySchema = z.number().int().nonnegative().nullable().optional().refine(
  (value) => value === undefined || value === null || value === 0 || value > Date.now(),
  'An expiry cannot be in the past',
)

const folderFields = {
  id: scriptshubIdSchema.optional(),
  name: z.string(),
  parentId: nullableIdSchema,
  icon: z.string().nullable().optional(),
  color: z.string().nullable().optional(),
}

export const folderCreateSchema = z.object(folderFields).strict()
export const folderPatchSchema = z.object({
  ...folderFields,
  position: z.number().int().nonnegative().optional(),
}).strict().partial()

export const folderReorderSchema = z.object({
  parentId: nullableIdSchema,
  ids: z.array(scriptshubIdSchema).max(MAX_BATCH_IDS),
}).strict().refine((value) => new Set(value.ids).size === value.ids.length, {
  message: 'Folder ids must be unique',
  path: ['ids'],
})

export const tagCreateSchema = z.object({
  id: scriptshubIdSchema.optional(),
  name: z.string(),
  parentId: nullableIdSchema,
  color: z.string().nullable().optional(),
}).strict()
export const tagPatchSchema = tagCreateSchema.partial()

const snippetFields = {
  title: z.string(),
  description: z.string().optional(),
  folderId: nullableIdSchema,
  language: languageSchema.optional(),
  sourceUrl: z.string().optional(),
  notes: z.string().optional(),
  tags: z.array(scriptshubIdSchema).optional(),
}

export const snippetCreateSchema = z.object(snippetFields).strict()
// `title` and `description` live in the revision snapshot; PATCH only carries metadata that a
// snapshot does not capture, so a rename has to go through PUT /snippets/:id.
export const snippetPatchSchema = z.object({
  folderId: nullableIdSchema,
  language: languageSchema.optional(),
  sourceUrl: z.string().optional(),
  notes: z.string().optional(),
  tags: z.array(scriptshubIdSchema).optional(),
  isFavorite: z.boolean().optional(),
  isPinned: z.boolean().optional(),
  isDeprecated: z.boolean().optional(),
}).strict().partial()

export const snippetFileSchema = z.object({
  id: scriptshubIdSchema.optional(),
  name: z.string(),
  language: languageSchema,
  content: z.string(),
}).strict()

export const snippetSaveSchema = z.object({
  title: z.string(),
  description: z.string(),
  folderId: scriptshubIdSchema.nullable(),
  language: languageSchema.default('shell'),
  sourceUrl: z.string(),
  notes: z.string(),
  tags: z.array(scriptshubIdSchema),
  files: z.array(snippetFileSchema).min(1).max(MAX_FILES),
  expectedRev: scriptshubRevisionSchema.optional(),
  expectedRowVersion: z.number().int().min(0).optional(),
}).strict()

export const revisionPatchSchema = z.object({
  isProtected: z.boolean(),
}).strict()

export const snippetListQuerySchema = z.object({
  search: z.string().optional(),
  folderId: queryIdSchema,
  tagId: queryIdSchema,
  quick: z.enum(['all', 'favorites', 'pinned', 'deprecated', 'published', 'trash']).default('all'),
  sort: z.enum(['updated', 'created', 'title', 'uses']).default('updated'),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().nonnegative().default(0),
}).strict()

export const snippetBatchSchema = z.object({
  action: z.enum(['tag', 'move', 'delete', 'favorite', 'pin', 'deprecate']),
  ids: z.array(scriptshubIdSchema).min(1).max(MAX_BATCH_IDS),
  tagIds: z.array(scriptshubIdSchema).optional(),
  folderId: nullableIdSchema,
  value: z.boolean().optional(),
}).strict()

export const snippetCopySchema = z.object({
  fileId: scriptshubIdSchema.optional(),
  surface: z.string().optional(),
}).strict()

export const publicationCreateSchema = z.object({
  fileId: scriptshubIdSchema,
  path: z.string(),
  visibility: z.enum(['public', 'token']),
  allowVersions: z.boolean().optional(),
  expiresAt: expirySchema,
  createShortlink: z.boolean().optional(),
}).strict()

export const publicationPatchSchema = z.object({
  path: z.string().optional(),
  visibility: z.enum(['public', 'token']).optional(),
  allowVersions: z.boolean().optional(),
  createShortlink: z.boolean().optional(),
  expiresAt: expirySchema,
  isEnabled: z.boolean().optional(),
}).strict()

export const statsQuerySchema = z.object({
  range: z.enum(['7d', '30d', '365d']).optional(),
  timeZone: z.string().min(1).max(64).refine((value) => {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: value })
      return true
    } catch {
      return false
    }
  }, 'Invalid time zone').optional(),
}).strict()

export const exportQuerySchema = z.object({
  format: z.enum(['generic', 'masscode', 'vscode']).optional(),
  ids: z.string().max(2700).optional(),
}).strict()

export const assetUploadSchema = z.object({
  file: z.instanceof(File),
}).strict()

export const emptyBodySchema = z.object({}).strict()

export const importFileSchema = z.object({
  name: z.string().max(128),
  language: languageSchema,
  content: z.string().max(512_000),
}).strict()

export const importEntrySchema = z.object({
  title: z.string().max(160),
  description: z.string().max(400),
  tags: z.array(z.string().max(64)).max(12),
  files: z.array(importFileSchema).min(1).max(MAX_FILES),
  folder: z.string().max(500).nullable().optional(),
  sourceUrl: z.string().max(500).optional(),
  notes: z.string().max(2000).optional(),
  isFavorite: z.boolean().optional(),
  isPinned: z.boolean().optional(),
  isDeprecated: z.boolean().optional(),
}).strict()

export const scriptImportSchema = z.object({
  source: z.enum(['masscode', 'vscode', 'generic']),
  conflict: z.enum(['skip', 'rename', 'overwrite']),
  folderId: nullableIdSchema,
  entries: z.array(importEntrySchema).max(MAX_IMPORT_ENTRIES),
}).strict()
