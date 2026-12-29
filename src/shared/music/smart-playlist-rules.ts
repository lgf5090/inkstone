import { z } from 'zod'
import { MUSIC_PROVIDERS, type SmartPlaylistRulesV2 } from './model'

export class SmartPlaylistRulesValidationError extends Error {
  constructor() {
    super('Invalid smart playlist rules')
    this.name = 'SmartPlaylistRulesValidationError'
  }
}

const TEXT_FIELDS = ['title', 'artist', 'album', 'genre', 'format'] as const
const NUMBER_FIELDS = ['durationMs', 'bitrate', 'size', 'year', 'playCount', 'lastPlayedAt', 'createdAt'] as const
const TEXT_OPS = ['eq', 'neq', 'contains', 'notContains'] as const
const NUMBER_OPS = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'between'] as const

const sourceList = ['all', ...MUSIC_PROVIDERS, 'download'] as const
const sourceSet = new Set<string>(sourceList)

const conditionSchema = z.object({
  field: z.enum([...TEXT_FIELDS, ...NUMBER_FIELDS, 'favorite'] as const),
  op: z.enum(['eq', 'neq', 'contains', 'notContains', 'gt', 'gte', 'lt', 'lte', 'between', 'isTrue', 'isFalse'] as const),
  value: z.union([
    z.string().max(100),
    z.number().finite(),
    z.boolean(),
    z.tuple([z.number().finite(), z.number().finite()]),
  ]),
}).strict().superRefine((value, ctx) => {
  if (value.field === 'favorite') {
    if ((value.op !== 'isTrue' && value.op !== 'isFalse') || typeof value.value !== 'boolean') {
      ctx.addIssue({ code: 'custom', message: 'Favorite condition expects isTrue/isFalse with boolean value' })
    }
    return
  }
  if ((TEXT_FIELDS as readonly string[]).includes(value.field)) {
    if (!(TEXT_OPS as readonly string[]).includes(value.op) || typeof value.value !== 'string') {
      ctx.addIssue({ code: 'custom', message: 'Text condition expects string comparison op and string value' })
    }
    return
  }
  if (!(NUMBER_OPS as readonly string[]).includes(value.op)) {
    ctx.addIssue({ code: 'custom', message: 'Numeric condition expects numeric comparison op' })
    return
  }
  if (value.op === 'between') {
    if (!Array.isArray(value.value)) ctx.addIssue({ code: 'custom', message: 'between expects [min, max]' })
  } else if (typeof value.value !== 'number') {
    ctx.addIssue({ code: 'custom', message: 'Numeric condition expects number value' })
  }
})

const v2Schema = z.object({
  version: z.literal(2),
  match: z.enum(['all', 'any']),
  query: z.string().max(200),
  source: z.string().refine((value) => sourceSet.has(value)),
  favoritesOnly: z.boolean(),
  conditions: z.array(conditionSchema).max(16),
  sort: z.enum(['manual', 'recent', 'title', 'duration', 'random', 'playCount', 'lastPlayed']),
  limit: z.number().int().min(1).max(500),
}).strict()

const LEGACY_SORTS = ['recent', 'title', 'duration'] as const

export function legacyRulesToV2(input: unknown): SmartPlaylistRulesV2 {
  const value = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {}
  const sort = LEGACY_SORTS.includes(value.sort as typeof LEGACY_SORTS[number])
    ? value.sort as SmartPlaylistRulesV2['sort']
    : 'recent'
  return {
    version: 2,
    match: 'all',
    query: typeof value.query === 'string' ? value.query.trim().slice(0, 200) : '',
    source: typeof value.source === 'string' && sourceSet.has(value.source) ? value.source : 'all',
    favoritesOnly: value.favoritesOnly === true,
    conditions: [],
    sort,
    limit: 100,
  }
}

/**
 * Canonicalizes stored or incoming rules. V2 payloads (version 2 or explicit conditions) are strictly
 * validated by zod so unknown fields/ops are rejected instead of silently coerced into defaults;
 * legacy four-field payloads keep their historical defaulting behavior and upgrade to V2.
 */
export function normalizeSmartPlaylistRulesInput(input: unknown): SmartPlaylistRulesV2 {
  const isV2Input = Boolean(
    input && typeof input === 'object' && !Array.isArray(input)
    && ((input as Record<string, unknown>).version === 2 || 'conditions' in (input as Record<string, unknown>)),
  )
  if (!isV2Input) return legacyRulesToV2(input)
  const parsed = v2Schema.safeParse(input)
  if (!parsed.success) throw new SmartPlaylistRulesValidationError()
  return parsed.data as SmartPlaylistRulesV2
}
