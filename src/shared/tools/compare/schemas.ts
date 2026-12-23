/**
 * Zod schemas for `/api/tools/compare/*` — the shapes the routes accept, shared with the client so
 * the two cannot disagree about a field name.
 */
import { z } from 'zod'
import {
  ASSET_LIMITS,
  COMPARE_KINDS,
  DEFAULT_TEXT_OPTIONS,
  IMAGE_FILE_EXTENSIONS,
  PROJECT_LIMITS,
  STATS_RANGES,
  normalizeTextOptions,
  type CompareSummary,
  type TextCompareOptions,
} from './types'

export const CompareKindSchema = z.enum(COMPARE_KINDS)

const LineRangeSchema = z
  .object({
    from: z.number().int().min(1),
    to: z.number().int().min(1),
  })
  .refine((value) => value.to >= value.from, { message: 'Range end must not precede its start' })
  .nullable()

/** A patch as the client sends it: omitted keys keep their stored value, `null` clears a range. */
export const TextCompareOptionsPatchSchema = z
  .object({
    ignoreWhitespace: z.boolean().optional(),
    ignoreCase: z.boolean().optional(),
    ignoreLineEndings: z.boolean().optional(),
    ignoreRegex: z.string().max(256).optional(),
    leftRange: LineRangeSchema.optional(),
    rightRange: LineRangeSchema.optional(),
  })
  .strict()

export const TextCompareOptionsSchema = z
  .object({
    ignoreWhitespace: z.boolean().optional(),
    ignoreCase: z.boolean().optional(),
    ignoreLineEndings: z.boolean().optional(),
    ignoreRegex: z.string().max(256).optional(),
    leftRange: LineRangeSchema.optional(),
    rightRange: LineRangeSchema.optional(),
  })
  .transform((value) => normalizeTextOptions(value))

export const CompareSummarySchema = z
  .object({
    added: z.number().int().min(0).max(10_000_000).optional(),
    removed: z.number().int().min(0).max(10_000_000).optional(),
    changed: z.number().int().min(0).max(10_000_000).optional(),
    changedBlocks: z.number().int().min(0).max(10_000_000).optional(),
    same: z.number().int().min(0).max(10_000_000).optional(),
    leftLines: z.number().int().min(0).max(10_000_000).optional(),
    rightLines: z.number().int().min(0).max(10_000_000).optional(),
    dirCounts: z
      .object({
        same: z.number().int().min(0).max(10_000_000),
        different: z.number().int().min(0).max(10_000_000),
        leftOnly: z.number().int().min(0).max(10_000_000),
        rightOnly: z.number().int().min(0).max(10_000_000),
      })
      .strict()
      .optional(),
    image: z
      .object({
        width: z.number().int().min(0).max(100_000),
        height: z.number().int().min(0).max(100_000),
        differing: z.number().int().min(0).max(100_000_000),
        total: z.number().int().min(0).max(100_000_000),
        sizeMismatch: z.boolean().optional(),
      })
      .strict()
      .optional(),
    binary: z
      .object({
        same: z.boolean(),
        leftSize: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
        rightSize: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
      })
      .strict()
      .optional(),
    note: z.string().max(2_000).optional(),
  })
  .strict()

/** Whether a parsed summary stays within the JSON budget a project row allows. */
export function summaryFitsStorage(summary: CompareSummary): boolean {
  return JSON.stringify(summary).length <= PROJECT_LIMITS.summaryJson
}

/** Whether the options a project stores stay within the row's JSON budget. */
export function optionsFitsStorage(options: TextCompareOptions): boolean {
  return JSON.stringify(options).length <= PROJECT_LIMITS.optionsJson
}

export const CreateProjectSchema = z.object({
  name: z.string().trim().min(1).max(PROJECT_LIMITS.name),
  kind: CompareKindSchema,
  left_label: z.string().max(PROJECT_LIMITS.label).optional().nullable(),
  right_label: z.string().max(PROJECT_LIMITS.label).optional().nullable(),
  options: TextCompareOptionsSchema.optional(),
  summary: CompareSummarySchema.optional().default({}),
  left_asset_id: z.string().min(1).max(64).optional().nullable(),
  right_asset_id: z.string().min(1).max(64).optional().nullable(),
})

export const UpdateProjectSchema = z.object({
  name: z.string().trim().min(1).max(PROJECT_LIMITS.name).optional(),
  options: TextCompareOptionsPatchSchema.optional(),
  summary: CompareSummarySchema.optional(),
})

export const ListProjectsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(PROJECT_LIMITS.listPage).optional(),
  offset: z.coerce.number().int().min(0).optional(),
  kind: CompareKindSchema.optional(),
  search: z.string().max(80).optional(),
})

export const RunSchema = z.object({
  kind: CompareKindSchema,
  mode: z.enum(['side_by_side', 'inline', 'overlay', 'difference', 'slider', 'binary', 'dir']),
  left_name: z.string().max(255).optional().nullable(),
  right_name: z.string().max(255).optional().nullable(),
  left_ext: z.string().max(24).optional().nullable(),
  right_ext: z.string().max(24).optional().nullable(),
  added_lines: z.number().int().min(0).max(1_000_000).optional(),
  removed_lines: z.number().int().min(0).max(1_000_000).optional(),
  changed_blocks: z.number().int().min(0).max(1_000_000).optional(),
  identical: z.boolean().optional(),
  left_bytes: z.number().int().min(0).max(10 ** 12).optional(),
  right_bytes: z.number().int().min(0).max(10 ** 12).optional(),
  duration_ms: z.number().int().min(0).max(3_600_000).optional(),
})

export const StatsQuerySchema = z.object({
  range: z.enum(STATS_RANGES).default('7d'),
})

/** How long a share link should stay readable, when the creator wants something other than the default. */
export const ShareRequestSchema = z
  .object({
    expiresInDays: z.number().int().min(1).max(PROJECT_LIMITS.shareDays * 12).optional(),
  })
  .strict()

/** The upload form carries one of these buckets; the route turns it into an R2 folder. */
export const AssetKindSchema = CompareKindSchema

export const ASSET_MIME_BY_KIND: Readonly<Record<(typeof COMPARE_KINDS)[number], readonly string[]>> = {
  text: ['text/plain', 'text/markdown', 'text/x-patch', 'text/csv', 'application/json', 'application/xml'],
  image: ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp', 'image/avif'],
  binary: ['application/octet-stream'],
  dir: ['application/json'],
}

/** The lower-cased type without parameters such as `;charset=`. */
export function normalizeMime(mime: string): string {
  return mime.split(';', 1)[0]!.trim().toLowerCase()
}

/** Whether a declared type belongs in the bucket, or the bucket is one that accepts anything. */
export function mimeAllowed(kind: (typeof COMPARE_KINDS)[number], mime: string): boolean {
  if (kind === 'binary') return true
  const normalized = normalizeMime(mime)
  const allowed = ASSET_MIME_BY_KIND[kind]
  return allowed.some((entry) => normalized === entry)
}

export function assetLimit(kind: (typeof COMPARE_KINDS)[number]): number {
  return kind === 'image' ? ASSET_LIMITS.image : kind === 'dir' ? ASSET_LIMITS.dir : kind === 'binary' ? ASSET_LIMITS.binary : ASSET_LIMITS.text
}

/** Whether a filename names an image by extension, for files whose MIME type did not say so. */
export function isImageName(name: string): boolean {
  const dot = name.lastIndexOf('.')
  if (dot < 0) return false
  const ext = name.slice(dot + 1).toLowerCase()
  return (IMAGE_FILE_EXTENSIONS as readonly string[]).includes(ext)
}

const DirEntrySchema = z
  .object({
    path: z
      .string()
      .min(1)
      .max(1_024)
      .refine((value) => !value.startsWith('/') && !value.includes('\\'), { message: 'Manifest path must be relative' })
      .refine((value) => value.split('/').every((part) => part !== '' && part !== '.' && part !== '..'), { message: 'Manifest path must not traverse' }),
    size: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    sha256: z.string().regex(/^([0-9a-f]{64})?$/),
    isDir: z.boolean().optional(),
    mtime: z.number().int().min(0).optional(),
  })
  .strict()

const DirSkippedSchema = z
  .object({
    path: z.string().min(1).max(1_024),
    size: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    reason: z.enum(['too-large', 'excluded']),
  })
  .strict()

/** A directory manifest is client-built JSON; it is bounded like every other stored asset. */
export const DirManifestSchema = z
  .object({
    root: z.string().max(255),
    entries: z.array(DirEntrySchema).max(ASSET_LIMITS.dirEntries),
    truncated: z.boolean().optional(),
    skipped: z.array(DirSkippedSchema).max(ASSET_LIMITS.dirEntries).optional(),
    directories: z.array(z.string().min(1).max(1_024)).max(ASSET_LIMITS.dirEntries).optional(),
  })
  .strict()
  .refine((manifest) => {
    const seen = new Set<string>()
    for (const entry of manifest.entries) {
      if (seen.has(entry.path)) return false
      seen.add(entry.path)
    }
    return true
  }, { message: 'Manifest paths must be unique' })

/** The default a new project carries when nothing was chosen. */
export const PROJECT_DEFAULT_OPTIONS: TextCompareOptions = DEFAULT_TEXT_OPTIONS