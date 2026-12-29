/** Visual smart-playlist rule metadata, condition defaults and submit validation. */
import type {
  MusicSmartPlaylist,
  SmartPlaylistCondition,
  SmartPlaylistRuleField,
  SmartPlaylistRuleOp,
  SmartPlaylistRulesV2,
} from '@shared/music/model'
import type { MusicMessageKey } from './components/labels'

export const SMART_CONDITION_MAX = 16
export const SMART_LIMIT_MIN = 1
export const SMART_LIMIT_MAX = 500
export const SMART_PAGE_SIZE = 50

export type SmartPlaylistFieldType = 'text' | 'number' | 'boolean'

export interface SmartPlaylistFieldOption {
  field: SmartPlaylistRuleField
  type: SmartPlaylistFieldType
  labelKey: MusicMessageKey
}

export const SMART_FIELD_OPTIONS: readonly SmartPlaylistFieldOption[] = [
  { field: 'title', type: 'text', labelKey: 'music.smart.field_title' },
  { field: 'artist', type: 'text', labelKey: 'music.smart.field_artist' },
  { field: 'album', type: 'text', labelKey: 'music.smart.field_album' },
  { field: 'genre', type: 'text', labelKey: 'music.smart.field_genre' },
  { field: 'format', type: 'text', labelKey: 'music.smart.field_format' },
  { field: 'year', type: 'number', labelKey: 'music.smart.field_year' },
  { field: 'durationMs', type: 'number', labelKey: 'music.smart.field_duration' },
  { field: 'bitrate', type: 'number', labelKey: 'music.smart.field_bitrate' },
  { field: 'size', type: 'number', labelKey: 'music.smart.field_size' },
  { field: 'playCount', type: 'number', labelKey: 'music.smart.field_play_count' },
  { field: 'lastPlayedAt', type: 'number', labelKey: 'music.smart.field_last_played' },
  { field: 'createdAt', type: 'number', labelKey: 'music.smart.field_created' },
  { field: 'favorite', type: 'boolean', labelKey: 'music.smart.field_favorite' },
]

export const SMART_OP_OPTIONS: Record<SmartPlaylistFieldType, ReadonlyArray<{ op: SmartPlaylistRuleOp; labelKey: MusicMessageKey }>> = {
  text: [
    { op: 'contains', labelKey: 'music.smart.op_contains' },
    { op: 'notContains', labelKey: 'music.smart.op_not_contains' },
    { op: 'eq', labelKey: 'music.smart.op_eq' },
    { op: 'neq', labelKey: 'music.smart.op_neq' },
  ],
  number: [
    { op: 'eq', labelKey: 'music.smart.op_eq' },
    { op: 'neq', labelKey: 'music.smart.op_neq' },
    { op: 'gt', labelKey: 'music.smart.op_gt' },
    { op: 'gte', labelKey: 'music.smart.op_gte' },
    { op: 'lt', labelKey: 'music.smart.op_lt' },
    { op: 'lte', labelKey: 'music.smart.op_lte' },
    { op: 'between', labelKey: 'music.smart.op_between' },
  ],
  boolean: [
    { op: 'isTrue', labelKey: 'music.smart.op_is_true' },
    { op: 'isFalse', labelKey: 'music.smart.op_is_false' },
  ],
}

export const SMART_SORT_OPTIONS: ReadonlyArray<{ value: SmartPlaylistRulesV2['sort']; labelKey: MusicMessageKey }> = [
  { value: 'recent', labelKey: 'music.smart.sort_recent' },
  { value: 'title', labelKey: 'music.smart.sort_title' },
  { value: 'duration', labelKey: 'music.smart.sort_duration' },
  { value: 'random', labelKey: 'music.smart.sort_random' },
  { value: 'playCount', labelKey: 'music.smart.sort_play_count' },
  { value: 'lastPlayed', labelKey: 'music.smart.sort_last_played' },
]

export const SMART_MATCH_OPTIONS: ReadonlyArray<{ value: SmartPlaylistRulesV2['match']; labelKey: MusicMessageKey }> = [
  { value: 'all', labelKey: 'music.smart.match_all' },
  { value: 'any', labelKey: 'music.smart.match_any' },
]

export const SMART_SOURCE_OPTIONS: ReadonlyArray<{ value: string; labelKey: MusicMessageKey }> = [
  { value: 'all', labelKey: 'music.filter.all' },
  { value: 'upload', labelKey: 'music.song.source_r2' },
  { value: 'download', labelKey: 'music.page.downloads' },
  { value: 'webdav', labelKey: 'music.song.source_webdav' },
  { value: 'alist', labelKey: 'music.song.source_alist' },
]

export function fieldTypeOf(field: SmartPlaylistRuleField): SmartPlaylistFieldType {
  return SMART_FIELD_OPTIONS.find((option) => option.field === field)?.type ?? 'text'
}

export function createEmptySmartPlaylistRules(): SmartPlaylistRulesV2 {
  return {
    version: 2,
    match: 'all',
    query: '',
    source: 'all',
    favoritesOnly: false,
    conditions: [],
    sort: 'recent',
    limit: 100,
  }
}

export function createEmptyCondition(): SmartPlaylistCondition {
  return { field: 'title', op: 'contains', value: '' }
}

export function conditionForField(condition: SmartPlaylistCondition, field: SmartPlaylistRuleField): SmartPlaylistCondition {
  const type = fieldTypeOf(field)
  if (type === 'boolean') {
    const op = condition.op === 'isFalse' ? 'isFalse' : 'isTrue'
    return { field, op, value: op === 'isFalse' ? false : true }
  }
  if (type === 'number') {
    const ops = SMART_OP_OPTIONS.number
    const op = ops.some((option) => option.op === condition.op) ? condition.op : 'eq'
    const scalar = typeof condition.value === 'number' && Number.isFinite(condition.value)
      ? condition.value
      : Array.isArray(condition.value) && typeof condition.value[0] === 'number'
        ? condition.value[0]
        : 0
    return { field, op, value: op === 'between' ? [scalar, scalar] : scalar }
  }
  const ops = SMART_OP_OPTIONS.text
  const op = ops.some((option) => option.op === condition.op) ? condition.op : 'contains'
  const value = typeof condition.value === 'string' ? condition.value : Array.isArray(condition.value) ? '' : String(condition.value)
  return { field, op, value }
}

export function conditionForOp(condition: SmartPlaylistCondition, op: SmartPlaylistRuleOp): SmartPlaylistCondition {
  const type = fieldTypeOf(condition.field)
  if (type === 'boolean') {
    const next = op === 'isFalse' ? 'isFalse' : 'isTrue'
    return { ...condition, op: next, value: next === 'isFalse' ? false : true }
  }
  if (type === 'number') {
    const scalar = typeof condition.value === 'number' && Number.isFinite(condition.value)
      ? condition.value
      : Array.isArray(condition.value) && typeof condition.value[0] === 'number'
        ? condition.value[0]
        : 0
    return {
      ...condition,
      op,
      value: op === 'between'
        ? Array.isArray(condition.value) ? condition.value : [scalar, scalar]
        : scalar,
    }
  }
  return { ...condition, op, value: typeof condition.value === 'string' ? condition.value : '' }
}

export function cloneSmartPlaylistRules(rules: MusicSmartPlaylist['rules']): SmartPlaylistRulesV2 {
  return {
    ...createEmptySmartPlaylistRules(),
    ...rules,
    conditions: rules.conditions.map((condition) => ({
      ...condition,
      value: Array.isArray(condition.value) ? [condition.value[0], condition.value[1]] as [number, number] : condition.value,
    })),
  }
}

export function prepareSmartPlaylistRules(
  rules: SmartPlaylistRulesV2,
): { ok: true; rules: SmartPlaylistRulesV2 } | { ok: false } {
  if (rules.conditions.length > SMART_CONDITION_MAX) return { ok: false }
  const conditions: SmartPlaylistCondition[] = []
  for (const condition of rules.conditions) {
    const type = fieldTypeOf(condition.field)
    const validOps = SMART_OP_OPTIONS[type].map((option) => option.op)
    if (!validOps.includes(condition.op)) return { ok: false }
    if (type === 'boolean') {
      if (typeof condition.value !== 'boolean') return { ok: false }
      conditions.push({ field: condition.field, op: condition.op, value: condition.op === 'isFalse' ? false : true })
      continue
    }
    if (type === 'number') {
      if (condition.op === 'between') {
        if (!Array.isArray(condition.value) || condition.value.length !== 2) return { ok: false }
        const [min, max] = condition.value
        if (!Number.isFinite(min) || !Number.isFinite(max)) return { ok: false }
        conditions.push({ field: condition.field, op: condition.op, value: [min, max] })
      } else {
        if (typeof condition.value !== 'number' || !Number.isFinite(condition.value)) return { ok: false }
        conditions.push({ field: condition.field, op: condition.op, value: condition.value })
      }
      continue
    }
    if (typeof condition.value !== 'string' || condition.value.length > 100) return { ok: false }
    conditions.push({ field: condition.field, op: condition.op, value: condition.value })
  }
  const limit = Math.min(SMART_LIMIT_MAX, Math.max(SMART_LIMIT_MIN, Math.trunc(rules.limit || SMART_LIMIT_MIN)))
  return {
    ok: true,
    rules: {
      version: 2,
      match: rules.match === 'any' ? 'any' : 'all',
      query: rules.query.trim().slice(0, 200),
      source: SMART_SOURCE_OPTIONS.some((option) => option.value === rules.source) ? rules.source : 'all',
      favoritesOnly: rules.favoritesOnly,
      conditions,
      sort: rules.sort,
      limit,
    },
  }
}
