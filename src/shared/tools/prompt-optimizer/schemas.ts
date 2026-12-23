/**
 * Zod request schemas for the Prompt Optimizer module.
 *
 * Every field the client sends crosses this boundary; the server never trusts a workspace name, a
 * template id or an asset id it has not validated here.
 */

import { z } from 'zod'
import {
  PROMPT_OPTIMIZER_LIMITS,
  PROMPT_OPTIMIZER_NAV_VIEWS,
  WORKSPACES,
  type PromptTemplate,
} from './types'
import { isReservedVariableName } from './variables'

export const WorkspaceSchema = z.enum(WORKSPACES as unknown as [string, ...string[]])

export const NavViewSchema = z.enum(PROMPT_OPTIMIZER_NAV_VIEWS as unknown as [string, ...string[]])

export const MessageSchema = z.object({
  id: z.string().max(120).optional(),
  role: z.enum(['system', 'user', 'assistant', 'tool']),
  content: z.string().max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars),
  originalContent: z.string().max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars).optional(),
  name: z.string().max(200).optional(),
  tool_calls: z.array(z.object({
    id: z.string().max(120),
    type: z.literal('function'),
    function: z.object({ name: z.string().max(200), arguments: z.string().max(20000) }),
  })).optional(),
  tool_call_id: z.string().max(120).optional(),
})

export const ToolDefinitionSchema = z.object({
  type: z.literal('function'),
  function: z.object({
    name: z.string().min(1).max(200),
    description: z.string().max(4000).optional(),
    parameters: z.record(z.string(), z.unknown()).optional(),
  }),
})

export const AssetRefSchema = z.object({
  id: z.string().min(1).max(120),
  mime: z.string().max(120).optional(),
  bytes: z.number().int().nonnegative().optional(),
  width: z.number().int().nonnegative().nullable().optional(),
  height: z.number().int().nonnegative().nullable().optional(),
})

export const OptimizeRequestSchema = z.object({
  workspace: WorkspaceSchema,
  prompt: z.string().max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars),
  templateId: z.string().max(200).optional(),
  modelId: z.string().max(200).optional(),
  messages: z.array(MessageSchema).max(60).optional(),
  selectedMessageId: z.string().max(120).optional(),
  variables: z.record(z.string(), z.string().max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars)).optional(),
  tools: z.array(ToolDefinitionSchema).max(20).optional(),
  images: z.array(AssetRefSchema).max(PROMPT_OPTIMIZER_LIMITS.evaluationMediaMax).optional(),
  label: z.string().max(200).optional(),
})

export const AnalyzeRequestSchema = z.object({
  workspace: WorkspaceSchema,
  prompt: z.string().min(1).max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars),
  modelId: z.string().max(200).optional(),
  templateId: z.string().max(200).optional(),
})

export const IterateRequestSchema = z.object({
  chainId: z.string().min(1).max(120),
  lastOptimizedPrompt: z.string().min(1).max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars),
  iterateInput: z.string().min(1).max(20000),
  workspace: WorkspaceSchema,
  templateId: z.string().max(200).optional(),
  modelId: z.string().max(200).optional(),
  label: z.string().max(200).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
})

export const TestRequestSchema = z.object({
  workspace: WorkspaceSchema.optional(),
  system: z.string().max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars).default(''),
  user: z.string().max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars).default(''),
  // When images are attached, the server resolves the vision role from settings first; an explicit
  // visionModelId overrides that choice. A plain modelId only selects the text model.
  modelId: z.string().max(200).optional(),
  visionModelId: z.string().max(200).optional(),
  images: z.array(AssetRefSchema).max(PROMPT_OPTIMIZER_LIMITS.evaluationMediaMax).optional(),
  tools: z.array(ToolDefinitionSchema).max(20).optional(),
})

export const ConversationTestRequestSchema = z.object({
  modelId: z.string().max(200).optional(),
  messages: z.array(MessageSchema).min(1).max(60),
  // Precedence for conversation variables: predefined runtime values < saved workspace variables
  // < per-request provided values. The request is the narrowest, most explicit source and wins.
  variables: z.record(z.string(), z.string().max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars)).optional(),
  tools: z.array(ToolDefinitionSchema).max(20).optional(),
})

const CompareEntrySchema = z.object({
  label: z.string().max(200),
  prompt: z.string().max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars).default(''),
  input: z.string().max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars).default(''),
  variant: z.enum(['baseline', 'candidate']).optional(),
  output: z.string().max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars).default(''),
  modelLabel: z.string().max(200).default(''),
})

export const MetricSchema = z.object({
  id: z.string().min(1).max(120),
  type: z.enum(['contains', 'not_contains', 'regex', 'is_json', 'max_length', 'llm_rubric']),
  name: z.string().max(200).optional(),
  value: z.string().max(4000).optional(),
  maxLength: z.number().int().min(1).max(200000).optional(),
  rubric: z.string().max(4000).optional(),
  weight: z.number().min(0).max(10).default(1),
})

export const EvaluateRequestSchema = z.object({
  workspace: WorkspaceSchema,
  type: z.enum(['result', 'compare', 'structured', 'prompt-only']),
  modelId: z.string().max(200).optional(),
  templateId: z.string().max(200).optional(),
  originalPrompt: z.string().max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars).default(''),
  optimizedPrompt: z.string().max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars).default(''),
  testInput: z.string().max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars).default(''),
  testOutput: z.string().max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars).default(''),
  focus: z.string().max(4000).default(''),
  compare: z.array(CompareEntrySchema).max(PROMPT_OPTIMIZER_LIMITS.testGroupsMax).optional(),
  metrics: z.array(MetricSchema).max(PROMPT_OPTIMIZER_LIMITS.metricsMax).optional(),
  metricsOnly: z.boolean().optional(),
})

export const OptimizeFeedbackRequestSchema = z.object({
  workspace: WorkspaceSchema,
  prompt: z.string().min(1).max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars),
  badcases: z.array(z.object({
    input: z.string().max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars).default(''),
    output: z.string().max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars).default(''),
    feedback: z.string().max(4000).default(''),
    expected: z.string().max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars).default(''),
  })).min(1).max(20),
  referenceAnswer: z.string().max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars).default(''),
  knowledge: z.string().max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars).default(''),
  mode: z.enum(['quality', 'cost']).default('quality'),
  budgetHint: z.string().max(2000).default(''),
  modelId: z.string().max(200).optional(),
  chainId: z.string().min(1).max(120).optional(),
  sourceRecordId: z.string().max(120).optional(),
})

export const DatasetItemInputSchema = z.object({
  id: z.string().max(120).optional(),
  name: z.string().max(200).default(''),
  input: z.string().min(1).max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars),
  variables: z.record(z.string(), z.string().max(PROMPT_OPTIMIZER_LIMITS.variableValueMaxChars)).default({}),
  expected: z.string().max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars).default(''),
  images: z.array(AssetRefSchema).max(PROMPT_OPTIMIZER_LIMITS.evaluationMediaMax).default([]),
})

export const DatasetInputSchema = z.object({
  name: z.string().min(1).max(200),
  description: z.string().max(4000).default(''),
  items: z.array(DatasetItemInputSchema).max(PROMPT_OPTIMIZER_LIMITS.datasetItemsMax).default([]),
})

export const ExperimentCompareSchema = z.object({
  baselineExperimentId: z.string().min(1).max(120).optional(),
})

export const ExperimentInputSchema = z.object({
  name: z.string().min(1).max(200),
  datasetId: z.string().min(1).max(120),
  workspace: WorkspaceSchema,
  prompt: z.string().min(1).max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars),
  systemPrompt: z.string().max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars).default(''),
  modelId: z.string().max(200).optional(),
  baselineExperimentId: z.string().max(120).default(''),
  metrics: z.array(MetricSchema).max(PROMPT_OPTIMIZER_LIMITS.metricsMax).default([]),
  runAll: z.boolean().default(true),
})

export const RewriteRequestSchema = z.object({
  workspace: WorkspaceSchema,
  originalPrompt: z.string().min(1).max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars),
  optimizedPrompt: z.string().max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars).default(''),
  feedback: z.string().max(PROMPT_OPTIMIZER_LIMITS.feedbackMaxChars).default(''),
  modelId: z.string().max(200).optional(),
  chainId: z.string().min(1).max(120).optional(),
})

export const ExtractVariablesRequestSchema = z.object({
  prompt: z.string().min(1).max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars),
  modelId: z.string().max(200).optional(),
})

export const GenerateVariablesRequestSchema = z.object({
  prompt: z.string().max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars).default(''),
  variables: z.array(z.object({
    name: z.string().min(1).max(80),
    description: z.string().max(2000).default(''),
  })).min(1).max(80),
  modelId: z.string().max(200).optional(),
})

export const SettingsPatchSchema = z.object({
  defaultTextModelId: z.string().max(200).optional(),
  evaluationModelId: z.string().max(200).optional(),
  imageRecognitionModelId: z.string().max(200).optional(),
  imageModelId: z.string().max(200).optional(),
  builtinTemplateLanguage: z.enum(['zh', 'en']).optional(),
  templateSelection: z.record(z.string(), z.string().max(200)).optional(),
  workspaceModelSelection: z.record(z.string(), z.string().max(200)).optional(),
  historyRetentionDays: z.number().int().min(0).max(3650).optional(),
  autosaveDrafts: z.boolean().optional(),
  testGroupDefault: z.number().int().min(1).max(PROMPT_OPTIMIZER_LIMITS.testGroupsMax).optional(),
})

const IMPORT_TOTAL_ROWS_MAX = 20_000
export { IMPORT_TOTAL_ROWS_MAX }

const optionalJsonString = z.union([z.string().max(200_000), z.record(z.string(), z.unknown())]).optional()

const ImportRecordRowSchema = z.object({
  id: z.string().max(120).optional(),
  chain_id: z.string().max(120).optional(),
  chainId: z.string().max(120).optional(),
  version: z.number().int().optional(),
  previous_id: z.string().max(120).nullable().optional(),
  previousId: z.string().max(120).nullable().optional(),
  record_type: z.string().max(40).optional(),
  recordType: z.string().max(40).optional(),
  workspace: WorkspaceSchema.optional(),
  original_prompt: z.string().max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars).optional(),
  originalPrompt: z.string().max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars).optional(),
  optimized_prompt: z.string().max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars).optional(),
  optimizedPrompt: z.string().max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars).optional(),
  reasoning: z.string().max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars).optional(),
  model_id: z.string().max(200).optional(),
  modelId: z.string().max(200).optional(),
  model_label: z.string().max(200).optional(),
  modelLabel: z.string().max(200).optional(),
  template_id: z.string().max(200).optional(),
  templateId: z.string().max(200).optional(),
  iteration_note: z.string().max(4000).optional(),
  iterationNote: z.string().max(4000).optional(),
  metadata: optionalJsonString,
  source: z.string().max(40).optional(),
  label: z.string().max(200).optional(),
  created_at: z.number().optional(),
  createdAt: z.number().optional(),
}).strip()

const ImportTemplateRowSchema = z.object({
  id: z.string().max(200).optional(),
  name: z.string().max(200).optional(),
  content: z.union([z.string().max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars * 2), z.array(z.unknown()).max(20)]).optional(),
  template_type: z.string().max(80).optional(),
  language: z.string().max(20).optional(),
  description: z.string().max(4000).optional(),
  version: z.string().max(40).optional(),
  created_at: z.number().optional(),
  updated_at: z.number().optional(),
}).strip()

const ImportCategoryRowSchema = z.object({
  id: z.string().max(120).optional(),
  name: z.string().max(120).optional(),
  description: z.string().max(1000).optional(),
  parent_id: z.string().max(120).nullable().optional(),
  color: z.string().max(120).optional(),
  sort_order: z.number().optional(),
  created_at: z.number().optional(),
}).strip()

const ImportFavoriteRowSchema = z.object({
  id: z.string().max(120).optional(),
  title: z.string().max(200).optional(),
  content: z.string().max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars).optional(),
  description: z.string().max(4000).optional(),
  function_mode: z.string().max(40).optional(),
  optimization_mode: z.string().max(40).optional(),
  image_sub_mode: z.string().max(40).optional(),
  category_id: z.string().max(120).nullable().optional(),
  use_count: z.number().optional(),
  metadata: optionalJsonString,
  examples: optionalJsonString,
  created_at: z.number().optional(),
  updated_at: z.number().optional(),
}).strip()

const ImportFavoriteTagRowSchema = z.object({
  favorite_id: z.string().max(120).optional(),
  tag: z.string().max(40).optional(),
  created_at: z.number().optional(),
}).strip()

const ImportFavoriteVersionRowSchema = z.object({
  id: z.string().max(120).optional(),
  favorite_id: z.string().max(120).optional(),
  version: z.number().int().optional(),
  title: z.string().max(200).optional(),
  content: z.string().max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars).optional(),
  description: z.string().max(4000).optional(),
  metadata: optionalJsonString,
  created_at: z.number().optional(),
}).strip()

const ImportVariableRowSchema = z.object({
  name: z.string().min(1).max(80),
  value: z.string().max(PROMPT_OPTIMIZER_LIMITS.variableValueMaxChars).optional(),
  description: z.string().max(1000).optional(),
  created_at: z.number().optional(),
  updated_at: z.number().optional(),
}).strip().refine((row) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(row.name) && !isReservedVariableName(row.name), {
  message: 'Variable names must be valid and not reserved',
  path: ['name'],
})

const ImportContextRowSchema = z.object({
  id: z.string().max(120).optional(),
  title: z.string().max(200).optional(),
  mode: z.string().max(20).optional(),
  messages: optionalJsonString,
  variables: optionalJsonString,
  tools: optionalJsonString,
  tags: optionalJsonString,
  description: z.string().max(4000).optional(),
  created_at: z.number().optional(),
  updated_at: z.number().optional(),
}).strip()

const ImportSessionRowSchema = z.object({
  workspace: WorkspaceSchema,
  rev: z.number().int().optional(),
  state: z.union([z.string().max(PROMPT_OPTIMIZER_LIMITS.sessionStateMaxBytes), z.record(z.string(), z.unknown())]).optional(),
  updated_at: z.number().optional(),
}).strip()

const ImportEvaluationRowSchema = z.object({
  id: z.string().max(120).optional(),
  workspace: WorkspaceSchema.optional(),
  evaluation_type: z.string().max(40).optional(),
  score: z.number().nullable().optional(),
  verdict: z.string().max(4000).optional(),
  payload: optionalJsonString,
  record_id: z.string().max(120).optional(),
  created_at: z.number().optional(),
}).strip()

const IMPORT_ROW_ARRAYS = ['records', 'templates', 'categories', 'favorites', 'favoriteTags', 'favoriteVersions', 'variables', 'contexts', 'sessions', 'evaluations'] as const

export const ImportDocumentSchema = z.object({
  format: z.string().max(120).optional(),
  version: z.number().optional(),
  exportedAt: z.number().optional(),
  settings: z.object({
    defaultTextModelId: z.string().max(200).optional(),
    evaluationModelId: z.string().max(200).optional(),
    imageRecognitionModelId: z.string().max(200).optional(),
    imageModelId: z.string().max(200).optional(),
    builtinTemplateLanguage: z.enum(['zh', 'en']).optional(),
    templateSelection: z.record(z.string().max(120), z.string().max(200)).optional(),
    workspaceModelSelection: z.record(z.string().max(120), z.string().max(200)).optional(),
    historyRetentionDays: z.number().int().min(0).max(3650).optional(),
    autosaveDrafts: z.boolean().optional(),
    testGroupDefault: z.number().int().min(1).max(PROMPT_OPTIMIZER_LIMITS.testGroupsMax).optional(),
    updatedAt: z.number().optional(),
  }).strip().optional(),
  records: z.array(ImportRecordRowSchema).max(IMPORT_TOTAL_ROWS_MAX).optional(),
  templates: z.array(ImportTemplateRowSchema).max(IMPORT_TOTAL_ROWS_MAX).optional(),
  categories: z.array(ImportCategoryRowSchema).max(IMPORT_TOTAL_ROWS_MAX).optional(),
  favorites: z.array(ImportFavoriteRowSchema).max(IMPORT_TOTAL_ROWS_MAX).optional(),
  favoriteTags: z.array(ImportFavoriteTagRowSchema).max(IMPORT_TOTAL_ROWS_MAX).optional(),
  favoriteVersions: z.array(ImportFavoriteVersionRowSchema).max(IMPORT_TOTAL_ROWS_MAX).optional(),
  variables: z.array(ImportVariableRowSchema).max(IMPORT_TOTAL_ROWS_MAX).optional(),
  contexts: z.array(ImportContextRowSchema).max(IMPORT_TOTAL_ROWS_MAX).optional(),
  sessions: z.array(ImportSessionRowSchema).max(60).optional(),
  evaluations: z.array(ImportEvaluationRowSchema).max(IMPORT_TOTAL_ROWS_MAX).optional(),
}).strip().superRefine((document, context) => {
  // Each array is capped on its own, but every collection counts against one budget so the whole
  // document fails before any statement is built.
  const total = IMPORT_ROW_ARRAYS.reduce((sum, key) => sum + (Array.isArray(document[key]) ? document[key].length : 0), 0)
  if (total > IMPORT_TOTAL_ROWS_MAX) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['records'],
      message: `The document carries ${total} rows; one import can carry at most ${IMPORT_TOTAL_ROWS_MAX}`,
    })
  }
  if (jsonBytes(document) > PROMPT_OPTIMIZER_LIMITS.importMaxBytes) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: [],
      message: `The document is larger than ${PROMPT_OPTIMIZER_LIMITS.importMaxBytes} bytes`,
    })
  }
})

const TemplateContentSchema = z.union([
  z.string().min(1).max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars),
  z.array(z.object({
    role: z.enum(['system', 'user', 'assistant', 'tool']),
    content: z.string().min(1).max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars),
  })).min(1).max(20),
])

export const PromptTemplateSchema = z.object({
  id: z.string().min(1).max(200),
  name: z.string().min(1).max(200),
  content: TemplateContentSchema,
  metadata: z.object({
    version: z.string().max(40).default('1.0.0'),
    lastModified: z.number().int().default(0),
    author: z.string().max(200).optional(),
    description: z.string().max(4000).optional(),
    templateType: z.enum([
      'optimize',
      'userOptimize',
      'text2imageOptimize',
      'image2imageOptimize',
      'multiimageOptimize',
      'imageIterate',
      'iterate',
      'conversationMessageOptimize',
      'contextUserOptimize',
      'contextIterate',
      'evaluation',
      'evaluation-rewrite',
      'evaluation-structured-compare',
      'variable-extraction',
      'variable-value-generation',
      'image-prompt-composition',
      'image-prompt-migration',
      'videoText2VideoOptimize',
      'videoImage2VideoOptimize',
      'optimize-from-feedback',
    ]),
    language: z.enum(['zh', 'en']).optional(),
  }).passthrough(),
})

export const TemplateImportSchema = z.object({
  templates: z.array(PromptTemplateSchema).min(1).max(50),
})

export const FavoriteInputSchema = z.object({
  title: z.string().min(1).max(200),
  content: z.string().min(1).max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars),
  description: z.string().max(4000).default(''),
  functionMode: z.enum(['basic', 'context', 'image', 'video']).default('basic'),
  optimizationMode: z.enum(['system', 'user']).optional(),
  imageSubMode: z.enum(['text2image', 'image2image', 'multiimage']).optional(),
  categoryId: z.string().max(120).nullable().optional(),
  tags: z.array(z.string().min(1).max(40)).max(30).default([]),
  metadata: z.record(z.string(), z.unknown()).default({}),
  examples: z.array(z.object({
    id: z.string().max(120),
    label: z.string().max(200),
    systemPrompt: z.string().max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars),
    userPrompt: z.string().max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars),
    output: z.string().max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars),
    modelId: z.string().max(200),
    modelLabel: z.string().max(200),
    evaluation: z.object({
      score: z.number().nullable(),
      verdict: z.string().max(200),
      feedback: z.string().max(PROMPT_OPTIMIZER_LIMITS.feedbackMaxChars),
    }).optional(),
    createdAt: z.number().int(),
  })).max(20).optional(),
  versions: z.array(z.object({
    id: z.string().max(120).optional(),
    version: z.number().int().min(1),
    title: z.string().min(1).max(200),
    content: z.string().min(1).max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars),
    description: z.string().max(4000).default(''),
    metadata: z.record(z.string(), z.unknown()).default({}),
    createdAt: z.number().int(),
  })).max(50).optional(),
})

export const CategoryInputSchema = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(1000).default(''),
  parentId: z.string().max(120).nullable().optional(),
  color: z.string().max(120).default(''),
  sortOrder: z.number().int().min(0).max(10000).default(0),
})

export const VariableInputSchema = z.object({
  name: z.string().min(1).max(80).regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'Variable names start with a letter or underscore')
    .refine((name) => !isReservedVariableName(name), 'This name is reserved by the runtime'),
  value: z.string().max(PROMPT_OPTIMIZER_LIMITS.variableValueMaxChars).default(''),
  description: z.string().max(1000).default(''),
})

export const ContextInputSchema = z.object({
  title: z.string().min(1).max(200),
  mode: z.enum(['system', 'user']).default('system'),
  messages: z.array(MessageSchema).max(60).default([]),
  variables: z.record(z.string(), z.string().max(PROMPT_OPTIMIZER_LIMITS.variableValueMaxChars)).default({}),
  tools: z.array(ToolDefinitionSchema).max(20).default([]),
  tags: z.array(z.string().min(1).max(40)).max(30).default([]),
  description: z.string().max(4000).default(''),
})

function jsonBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length
}

export const SessionSaveSchema = z.object({
  rev: z.number().int().min(0),
  state: z.record(z.string(), z.unknown()),
}).refine((value) => jsonBytes(value.state) <= PROMPT_OPTIMIZER_LIMITS.sessionStateMaxBytes, {
  message: 'The workspace session is too large',
  path: ['state'],
})

export const ArenaSaveSchema = z.object({
  schemaVersion: z.literal(1),
  prompt: z.string().max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars),
  images: z.array(AssetRefSchema).max(8),
  contestants: z.array(z.object({
    id: z.string().min(1).max(120),
    kind: z.enum(['text', 'image']),
    modelId: z.string().max(200),
  })).min(1).max(6),
  results: z.record(z.string(), z.unknown()).default({}),
  lastActiveAt: z.number().int(),
}).refine((value) => jsonBytes(value.results) <= PROMPT_OPTIMIZER_LIMITS.arenaResultsMaxBytes, {
  message: 'The arena results are too large',
  path: ['results'],
})

export const ImageUploadSchema = z.object({
  dataUrl: z.string().max(PROMPT_OPTIMIZER_LIMITS.assetMaxBytes * 2),
  kind: z.literal('image').default('image'),
  prompt: z.string().max(4000).default(''),
})

export const ImageGenerateSchema = z.object({
  prompt: z.string().min(1).max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars),
  modelId: z.string().max(200).optional(),
  size: z.string().max(40).optional(),
  kind: z.literal('image').default('image'),
})

export const ImageUnderstandSchema = z.object({
  imageId: z.string().min(1).max(120),
  mode: z.enum(['text2image', 'image2image']).default('text2image'),
  originalPrompt: z.string().max(PROMPT_OPTIMIZER_LIMITS.promptMaxChars).default(''),
  modelId: z.string().max(200).optional(),
})

export type OptimizeRequest = z.infer<typeof OptimizeRequestSchema>
export type AnalyzeRequest = z.infer<typeof AnalyzeRequestSchema>
export type IterateRequest = z.infer<typeof IterateRequestSchema>
export type TestRequest = z.infer<typeof TestRequestSchema>
export type ConversationTestRequest = z.infer<typeof ConversationTestRequestSchema>
export type EvaluateRequest = z.infer<typeof EvaluateRequestSchema>
export type RewriteRequest = z.infer<typeof RewriteRequestSchema>
export type ExtractVariablesRequest = z.infer<typeof ExtractVariablesRequestSchema>
export type GenerateVariablesRequest = z.infer<typeof GenerateVariablesRequestSchema>
export type SettingsPatch = z.infer<typeof SettingsPatchSchema>
export type FavoriteInput = z.infer<typeof FavoriteInputSchema>
export type CategoryInput = z.infer<typeof CategoryInputSchema>
export type VariableInput = z.infer<typeof VariableInputSchema>
export type ContextInput = z.infer<typeof ContextInputSchema>
export type SessionSaveInput = z.infer<typeof SessionSaveSchema>
export type ArenaSaveInput = z.infer<typeof ArenaSaveSchema>
export type ImageUploadInput = z.infer<typeof ImageUploadSchema>
export type ImageGenerateInput = z.infer<typeof ImageGenerateSchema>
export type MetricInput = z.infer<typeof MetricSchema>
export type OptimizeFeedbackRequest = z.infer<typeof OptimizeFeedbackRequestSchema>
export type DatasetInput = z.infer<typeof DatasetInputSchema>
export type ExperimentInput = z.infer<typeof ExperimentInputSchema>
export type ExperimentCompareInput = z.infer<typeof ExperimentCompareSchema>
export type PromptTemplateInput = PromptTemplate
