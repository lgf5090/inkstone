import { z } from 'zod'
import {
  ANGLE_MODES,
  ASSET_PNG_MAX_BYTES,
  ASSET_TEXT_MAX_BYTES,
  CALCULATOR_VIEWS,
  EQUATION_COLOR_COUNT,
  EXPRESSION_MAX_LENGTH,
  EXPRESSION_MAX_TOKENS,
  GRAPH_LINE_STYLES,
  GRAPH_VARIABLE_NAME_PATTERN,
  GRAPH_VIEWPORT_LIMIT,
  MEMORY_LIMIT,
  MAX_EQUATIONS,
  isReplayableCommand,
} from './contract'

const ModeSchema = z.enum(['standard', 'scientific'])
const AngleSchema = z.enum(ANGLE_MODES)
const ViewSchema = z.enum(CALCULATOR_VIEWS)
const RadixSchema = z.union([z.literal(16), z.literal(10), z.literal(8), z.literal(2)])
const WordSizeSchema = z.union([z.literal(64), z.literal(32), z.literal(16), z.literal(8)])

export const RationalValueSchema = z.object({
  n: z.string().regex(/^-?\d{1,200}$/),
  d: z.string().regex(/^[1-9]\d{0,199}$/),
})

export const ExpressionTokenSchema = z.object({
  text: z.string().max(4096),
  commandIndex: z.number().int().min(-1).max(10000),
  type: z.enum(['operand', 'operator', 'separator']),
  editable: z.boolean(),
})

export const HistoryEntrySchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{3,60}$/i),
  mode: ModeSchema,
  expression: z.string().min(1).max(EXPRESSION_MAX_LENGTH),
  result: z.string().max(2048),
  tokens: z.array(ExpressionTokenSchema).max(EXPRESSION_MAX_TOKENS).default([]),
  commands: z.array(z.number().int().refine(isReplayableCommand, 'Command is not replayable')).max(EXPRESSION_MAX_TOKENS).default([]),
  radix: RadixSchema.default(10),
  createdAt: z.number().int().nonnegative(),
})

export const MemoryEntrySchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{3,60}$/i),
  value: RationalValueSchema,
  sort: z.number().int().default(0),
  createdAt: z.number().int().nonnegative(),
})

const GraphBoundSchema = z.number().finite().min(-GRAPH_VIEWPORT_LIMIT).max(GRAPH_VIEWPORT_LIMIT)

export const CalculatorSettingsSchema = z.object({
  defaultView: ViewSchema.default('standard'),
  angleMode: AngleSchema.default('deg'),
  graphTheme: z.enum(['light', 'match_app']).default('match_app'),
  graphTrigMode: z.enum(['rad', 'deg', 'grad']).default('rad'),
  graphLineWidth: z.number().int().min(1).max(4).default(2),
  graphXMin: GraphBoundSchema.default(-10),
  graphXMax: GraphBoundSchema.default(10),
  graphYMin: GraphBoundSchema.default(-10),
  graphYMax: GraphBoundSchema.default(10),
}).superRefine((settings, ctx) => {
  if (settings.graphXMin >= settings.graphXMax) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['graphXMin'], message: 'x_min_must_be_less_than_x_max' })
  }
  if (settings.graphYMin >= settings.graphYMax) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['graphYMin'], message: 'y_min_must_be_less_than_y_max' })
  }
})

export const UpdateCalculatorSettingsSchema = z.object({
  defaultView: ViewSchema.optional(),
  angleMode: AngleSchema.optional(),
  graphTheme: z.enum(['light', 'match_app']).optional(),
  graphTrigMode: z.enum(['rad', 'deg', 'grad']).optional(),
  graphLineWidth: z.number().int().min(1).max(4).optional(),
  graphXMin: GraphBoundSchema.optional(),
  graphXMax: GraphBoundSchema.optional(),
  graphYMin: GraphBoundSchema.optional(),
  graphYMax: GraphBoundSchema.optional(),
}).superRefine((settings, ctx) => {
  if (settings.graphXMin !== undefined && settings.graphXMax !== undefined && settings.graphXMin >= settings.graphXMax) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['graphXMin'], message: 'x_min_must_be_less_than_x_max' })
  }
  if (settings.graphYMin !== undefined && settings.graphYMax !== undefined && settings.graphYMin >= settings.graphYMax) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['graphYMin'], message: 'y_min_must_be_less_than_y_max' })
  }
})

export const GraphEquationSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{3,60}$/i),
  expression: z.string().max(2048),
  colorIndex: z.number().int().min(0).max(EQUATION_COLOR_COUNT - 1),
  lineStyle: z.enum(GRAPH_LINE_STYLES),
  isEnabled: z.boolean(),
})

export const GraphVariableSchema = z.object({
  name: z.string().regex(GRAPH_VARIABLE_NAME_PATTERN),
  value: z.number().finite(),
  min: z.number().finite(),
  max: z.number().finite(),
  step: z.number().finite().positive(),
}).refine((variable) => variable.min < variable.max, {
  message: 'variable_min_must_be_less_than_max',
  path: ['min'],
}).refine((variable) => variable.value >= variable.min && variable.value <= variable.max, {
  message: 'variable_value_out_of_range',
  path: ['value'],
})

export const GraphViewportSchema = z.object({
  xMin: GraphBoundSchema,
  xMax: GraphBoundSchema,
  yMin: GraphBoundSchema,
  yMax: GraphBoundSchema,
}).refine((viewport) => viewport.xMin < viewport.xMax, {
  message: 'viewport_min_must_be_less_than_max',
  path: ['xMin'],
}).refine((viewport) => viewport.yMin < viewport.yMax, {
  message: 'viewport_min_must_be_less_than_max',
  path: ['yMin'],
})

export const GraphSessionSchema = z.object({
  equations: z.array(GraphEquationSchema).max(MAX_EQUATIONS).default([]),
  variables: z.array(GraphVariableSchema).max(26).default([]),
  viewport: GraphViewportSchema.default({ xMin: -10, xMax: 10, yMin: -10, yMax: 10 }),
})

export const UnitPreferenceSchema = z.object({
  categoryId: z.string().max(32),
  fromUnitId: z.number().int().positive(),
  toUnitId: z.number().int().positive(),
})

export const UnitPreferencesSchema = z.array(UnitPreferenceSchema).max(13)

export const MemoryListSchema = z.array(MemoryEntrySchema).max(MEMORY_LIMIT * 5)

export const AssetKindSchema = z.enum(['graph_png', 'history_txt', 'backup_json'])
export const AssetFormatSchema = z.enum(['png', 'txt', 'json'])

const MAX_ASSET_BASE64_LENGTH = Math.ceil((ASSET_PNG_MAX_BYTES * 4) / 3) + 128

export const UploadAssetSchema = z.object({
  kind: AssetKindSchema,
  fileFormat: AssetFormatSchema,
  dataBase64: z.string().min(1).max(MAX_ASSET_BASE64_LENGTH),
  metadata: z.record(z.string(), z.unknown()).default({}),
}).superRefine((asset, ctx) => {
  const expectedFormat = asset.kind === 'graph_png' ? 'png' : asset.kind === 'history_txt' ? 'txt' : 'json'
  if (asset.fileFormat !== expectedFormat) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['fileFormat'], message: 'The asset kind and format do not match' })
  }
  const raw = asset.dataBase64.replace(/^data:[^;,]+;base64,/s, '').trim()
  if (raw.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['dataBase64'], message: 'Invalid base64 payload' })
    return
  }
  const byteLimit = asset.kind === 'graph_png' ? ASSET_PNG_MAX_BYTES : ASSET_TEXT_MAX_BYTES
  if (Math.ceil((raw.length * 3) / 4) > byteLimit + 4) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['dataBase64'], message: 'Asset payload is too large' })
  }
  const metadataSize = JSON.stringify(asset.metadata).length
  if (metadataSize > 4096) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['metadata'], message: 'Asset metadata is too large' })
  }
})

export const BackupSchema = z.object({
  version: z.literal(1),
  exportedAt: z.number().int().nonnegative(),
  settings: CalculatorSettingsSchema,
  history: z.array(HistoryEntrySchema).max(40),
  memory: MemoryListSchema,
  graph: GraphSessionSchema,
  unitPreferences: UnitPreferencesSchema,
})

export type CalculatorBackup = z.infer<typeof BackupSchema>

export const DeleteHistoryQuerySchema = z.object({
  mode: z.enum(['standard', 'scientific']).optional(),
})

export { RadixSchema, WordSizeSchema }
