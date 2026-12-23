/** Prompt optimizer analysis, testing, evaluation snapshots and structured comparison helpers. */
import { findBuiltinTemplate } from '@shared/tools/prompt-optimizer/builtin'
import type { TestRequest } from '@shared/tools/prompt-optimizer/schemas'
import { optimizationModeOfWorkspace, type ConversationMessage, type PromptOptimizerSettings, type PromptTemplate, type ToolDefinition, type Workspace } from '@shared/tools/prompt-optimizer/types'
import { applyVariables, predefinedVariableValues } from '@shared/tools/prompt-optimizer/variables'
import { type ModelTurn } from '../../assistant/upstream'
import type { Env } from '../../env'
import { ApiError } from '../../lib/errors'
import type { PromptOptimizerStore } from './store'
import { PROMPT_OPTIMIZER_TIMEOUT_MS, aiErrorResponse, resolveCall } from './ai-core'
import { buildMessages, iterateTypeForWorkspace, selectTemplate, typeForWorkspace } from './ai-messages'
import { collectCall } from './ai-optimize'
import { streamResolvedCall } from './ai-wire'
import type { AssetLoader } from './ai-optimize'
export async function analyzePrompt(input: {
  env: Env
  userId: string
  store: PromptOptimizerStore
  settings: PromptOptimizerSettings
  workspace: Workspace
  prompt: string
  modelId?: string
  templateId?: string
}): Promise<{ text: string; modelLabel: string; usage: { inputTokens: number; outputTokens: number; cachedInputTokens: number; cacheMissTokens: number } }> {
  const template = await selectTemplate(input.store, input.settings, typeForWorkspace(input.workspace), input.templateId)
  const assembled = buildMessages(template, { originalPrompt: input.prompt, optimizationMode: optimizationModeOfWorkspace(input.workspace) }, input.prompt)
  const analysisRequest = '\n\n## Task: analyze only\nAnalyze the original prompt above instead of rewriting it. Answer in the same language as the prompt.\nCover its goal, role and audience, what is missing or ambiguous, which constraints are weak, and the three most valuable improvements.\nReturn a short report with headings. Do not output a rewritten prompt.'
  const turns = assembled.turns.length ? assembled.turns : [{ role: 'user' as const, content: input.prompt }]
  const last = turns[turns.length - 1]!
  last.content = `${last.content}${analysisRequest}`
  const call = await resolveCall(input.env, input.userId, input.settings, input.modelId, 'text')
  try {
    const result = await collectCall({
      call,
      system: assembled.system,
      turns,
      maxOutputTokens: Math.min(call.model.maxOutputTokens ?? 2048, 4096),
      temperature: 0.3,
    })
    return { text: result.text, modelLabel: call.modelLabel, usage: result.usage }
  } catch (error) {
    aiErrorResponse(error)
  }
}

export async function iteratePrompt(input: {
  env: Env
  userId: string
  store: PromptOptimizerStore
  settings: PromptOptimizerSettings
  request: {
    chainId: string
    lastOptimizedPrompt: string
    iterateInput: string
    workspace: Workspace
    templateId?: string
    modelId?: string
    metadata?: Record<string, unknown>
  }
}): Promise<{ text: string; reasoning: string; modelLabel: string; modelId: string; templateId: string; usage: { inputTokens: number; outputTokens: number; cachedInputTokens: number; cacheMissTokens: number } }> {
  const template = await selectTemplate(input.store, input.settings, iterateTypeForWorkspace(input.request.workspace), input.request.templateId)
  const context = {
    originalPrompt: input.request.lastOptimizedPrompt,
    lastOptimizedPrompt: input.request.lastOptimizedPrompt,
    iterateInput: input.request.iterateInput,
    optimizationMode: optimizationModeOfWorkspace(input.request.workspace as Workspace),
  }
  const assembled = buildMessages(template, context, '')
  const call = await resolveCall(input.env, input.userId, input.settings, input.request.modelId, 'text')
  try {
    const result = await collectCall({
      call,
      system: assembled.system,
      turns: assembled.turns,
      maxOutputTokens: Math.min(call.model.maxOutputTokens ?? 4096, 8192),
      temperature: 0.4,
    })
    return {
      text: result.text,
      reasoning: result.reasoning,
      modelLabel: call.modelLabel,
      modelId: call.model.id,
      templateId: template.id,
      usage: result.usage,
    }
  } catch (error) {
    aiErrorResponse(error)
  }
}

export async function testPrompt(input: {
  env: Env
  userId: string
  settings: PromptOptimizerSettings
  request: TestRequest
  loadAsset: AssetLoader
  signal?: AbortSignal
}): Promise<{ text: string; reasoning: string; modelLabel: string; toolCalls: { name: string; arguments: string }[]; usage: { inputTokens: number; outputTokens: number; cachedInputTokens: number; cacheMissTokens: number } }> {
  const images: { mime: string; dataUrl: string }[] = []
  for (const asset of input.request.images ?? []) {
    const loaded = await input.loadAsset(asset.id)
    if (loaded) images.push(loaded)
  }
  if (images.length && !input.request.visionModelId && !input.settings.imageRecognitionModelId) {
    throw new ApiError(409, 'conflict', 'No vision model is configured. Select an image recognition model in settings.')
  }
  // Vision tests use the image-recognition role unless a request explicitly overrides it; the plain
  // text model id must not silently replace the configured vision model.
  const call = images.length
    ? await resolveCall(input.env, input.userId, input.settings, input.request.visionModelId, 'vision')
    : await resolveCall(input.env, input.userId, input.settings, input.request.modelId, 'text')
  let text = ''
  let reasoning = ''
  const toolCalls: { name: string; arguments: string }[] = []
  let usage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, cacheMissTokens: 0 }
  const controller = new AbortController()
  try {
    for await (const event of streamResolvedCall(call, {
      system: input.request.system,
      turns: [{ role: 'user', content: input.request.user, ...(images.length ? { images } : {}) }],
      tools: input.request.tools,
      timeoutMs: PROMPT_OPTIMIZER_TIMEOUT_MS,
      signal: input.signal ?? controller.signal,
    })) {
      if (event.type === 'text') text += event.delta
      else if (event.type === 'reasoning') reasoning += event.delta
      else if (event.type === 'tool') toolCalls.push({ name: event.name, arguments: event.arguments })
      else if (event.type === 'done') usage = event.usage
    }
  } catch (error) {
    aiErrorResponse(error)
  }
  return { text: text.trim(), reasoning: reasoning.trim(), modelLabel: call.modelLabel, toolCalls, usage }
}

export async function testConversation(input: {
  env: Env
  userId: string
  settings: PromptOptimizerSettings
  modelId?: string
  messages: ConversationMessage[]
  variables: Record<string, string>
  tools?: ToolDefinition[]
  signal?: AbortSignal
}): Promise<{ text: string; reasoning: string; modelLabel: string; toolCalls: { name: string; arguments: string }[]; usage: { inputTokens: number; outputTokens: number; cachedInputTokens: number; cacheMissTokens: number } }> {
  const call = await resolveCall(input.env, input.userId, input.settings, input.modelId, 'text')
  // Precedence: predefined runtime values are the floor; saved variables and per-request values
  // (merged by the route) override them.
  const merged = { ...predefinedVariableValues({ originalPrompt: '' }), ...input.variables }
  const system = input.messages.filter((message) => message.role === 'system').map((message) => applyVariables(message.content, merged)).join('\n\n')
  const toolRecords = new Map<string, NonNullable<ModelTurn['calls']>[number]>()
  const turns: ModelTurn[] = []
  for (const message of input.messages) {
    if (message.role === 'system') continue
    const content = applyVariables(message.content, merged)
    if (message.role === 'assistant') {
      const calls = (message.tool_calls ?? []).map((toolCall) => {
        let args: unknown = {}
        try {
          args = JSON.parse(toolCall.function.arguments)
        } catch {
          args = toolCall.function.arguments
        }
        const record = { id: toolCall.id, name: toolCall.function.name, args, result: '', error: false }
        toolRecords.set(toolCall.id, record)
        return record
      })
      turns.push({ role: 'assistant', content, ...(calls.length ? { calls } : {}) })
      continue
    }
    if (message.role === 'tool') {
      const record = message.tool_call_id ? toolRecords.get(message.tool_call_id) : undefined
      if (record) {
        // The wire emits tool results from the assistant turn's calls, so attach the result there
        // instead of degrading the tool message into a user turn.
        record.result = content
        continue
      }
    }
    turns.push({ role: 'user', content })
  }
  let text = ''
  let reasoning = ''
  const toolCalls: { name: string; arguments: string }[] = []
  let usage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, cacheMissTokens: 0 }
  const controller = new AbortController()
  try {
    for await (const event of streamResolvedCall(call, {
      system,
      turns,
      tools: input.tools,
      timeoutMs: PROMPT_OPTIMIZER_TIMEOUT_MS,
      signal: input.signal ?? controller.signal,
    })) {
      if (event.type === 'text') text += event.delta
      else if (event.type === 'reasoning') reasoning += event.delta
      else if (event.type === 'tool') toolCalls.push({ name: event.name, arguments: event.arguments })
      else if (event.type === 'done') usage = event.usage
    }
  } catch (error) {
    aiErrorResponse(error)
  }
  return { text: text.trim(), reasoning: reasoning.trim(), modelLabel: call.modelLabel, toolCalls, usage }
}

export function extractJson(text: string): unknown {
  const trimmed = text.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()
  const start = trimmed.search(/[{\[]/)
  if (start < 0) throw new ApiError(502, 'internal', 'The model answered with no JSON')
  const open = trimmed[start]!
  const close = open === '{' ? '}' : ']'
  let depth = 0
  let inString = false
  let escaped = false
  let end = -1
  for (let index = start; index < trimmed.length; index += 1) {
    const character = trimmed[index]!
    if (inString) {
      if (escaped) escaped = false
      else if (character === '\\') escaped = true
      else if (character === '"') inString = false
      continue
    }
    if (character === '"') {
      inString = true
      continue
    }
    if (character === open) depth += 1
    else if (character === close) {
      depth -= 1
      if (depth === 0) {
        end = index
        break
      }
    }
  }
  if (end < 0) throw new ApiError(502, 'internal', 'The model answered with no complete JSON')
  try {
    return JSON.parse(trimmed.slice(start, end + 1))
  } catch {
    throw new ApiError(502, 'internal', 'The model answered with malformed JSON')
  }
}

export function normalizeStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).map((item) => item.trim())
}

export function normalizeScore(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, Math.min(100, Math.round(value)))
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
    return Math.max(0, Math.min(100, Math.round(Number(value))))
  }
  return null
}

export interface EvaluationSnapshotContext {
  promptRefLabel: string
  modelKey: string
  versionLabel: string
  prompt: string
  executionInputLabel: string
  executionInputContent: string
  executionInputSummary: string
  output: string
  reasoning: string
  focus: string
}

export function snapshotContext(snapshot: EvaluationSnapshotContext): Record<string, unknown> {
  return {
    evaluationSnapshot: {
      promptRefLabel: snapshot.promptRefLabel,
      hasModelKey: Boolean(snapshot.modelKey),
      modelKey: snapshot.modelKey,
      hasVersionLabel: Boolean(snapshot.versionLabel),
      versionLabel: snapshot.versionLabel,
      hasExecutionInput: Boolean(snapshot.executionInputContent),
      executionInputLabel: snapshot.executionInputLabel,
      hasExecutionInputSummary: Boolean(snapshot.executionInputSummary),
      executionInputContent: snapshot.executionInputContent,
      executionInputSummary: snapshot.executionInputSummary,
      hasReasoning: Boolean(snapshot.reasoning),
      reasoning: snapshot.reasoning,
    },
    prompt: snapshot.prompt,
    testResult: snapshot.output,
    promptText: snapshot.prompt,
    versionLabel: snapshot.versionLabel,
    modelKey: snapshot.modelKey,
    promptRefLabel: snapshot.promptRefLabel,
    testCaseInputLabel: snapshot.executionInputLabel,
    hasTestCaseInputSummary: Boolean(snapshot.executionInputSummary),
    testCaseInputContent: snapshot.executionInputContent,
    testCaseInputSummary: snapshot.executionInputSummary,
    executionInputLabel: snapshot.executionInputLabel,
    hasExecutionInput: Boolean(snapshot.executionInputContent),
    executionInputContent: snapshot.executionInputContent,
    executionInputSummary: snapshot.executionInputSummary,
    hasFocus: Boolean(snapshot.focus),
    focusBrief: snapshot.focus,
    hasInputSummary: Boolean(snapshot.executionInputSummary),
    inputSummary: snapshot.executionInputSummary,
    hasExecutionInputSummary: Boolean(snapshot.executionInputSummary),
    hasReasoning: Boolean(snapshot.reasoning),
    reasoning: snapshot.reasoning,
  }
}

export function evaluationSubject(workspace: Workspace | string): string {
  if (workspace === 'basic_user') return 'basic-user'
  if (workspace === 'pro_multi') return 'pro-multi'
  if (workspace === 'pro_variable') return 'pro-variable'
  if (typeof workspace === 'string' && workspace.startsWith('image_')) return 'image-text2image'
  return 'basic-system'
}

export function evaluationTemplateFor(workspace: Workspace | string, kind: 'result' | 'compare' | 'prompt-only', language: 'zh' | 'en'): PromptTemplate | null {
  return findBuiltinTemplate(`evaluation-${evaluationSubject(workspace)}-${kind}`, language)
}

export type StructuredPairType = 'targetBaseline' | 'targetReference' | 'referenceBaseline' | 'targetReplica'

export type StructuredRole = 'target' | 'baseline' | 'reference' | 'referenceBaseline' | 'replica'

export const STRUCTURED_COMPARE_COPY = {
  zh: {
    roleName: '结构化提示词对比综合专家',
    subjectLabel: '工作区提示词',
    roles: {
      target: 'Target',
      baseline: 'Baseline',
      reference: 'Reference',
      referenceBaseline: 'Reference Baseline',
      replica: 'Replica',
    },
    pairs: {
      targetBaseline: [
        '- 这一对判断当前 Target 相对上一版 Baseline 是否真的值得保留。',
        '- 不要因为改写更漂亮、更长或语气更自信就给分；任务完成度、边界控制或必需结构变弱时应判为退步。',
        '- 若当前样例上确有收益但主要来自贴合样例的措辞，先判 improved/flat，再把脆弱性写进 overfitWarnings，不要直接坍缩为 unclear。',
      ].join('\n'),
      targetReference: [
        '- 这一对用于可学习差距分析，不是对模型能力的盲目崇拜。',
        '- 把可迁移的提示词结构与主要来自模型上限的差异分开。',
        '- 只有 Reference 展示了 Target 能实际学习到的结构性优势时才用 major。',
        '- 若证据表明 Reference 漏掉必需动作或违反提示词规则，而 Target 遵守了，不要让 verdict 继续偏向 Reference。',
      ].join('\n'),
      referenceBaseline: [
        '- 这一对检查提示词改动本身是否在 Reference 侧也成立。',
        '- 只有 Reference 侧与 Target 侧收益方向一致时才判 supported。',
        '- Reference 侧不支持该改动时要点明，因为这提高了 Target 侧收益的过拟合风险。',
      ].join('\n'),
      targetReplica: [
        '- 这一对检查同一 Target 提示词在重复执行间的稳定性。',
        '- 保留需求的差异可接受；关键边界、任务结构或输出意图漂移时判 unstable。',
        '- 一次幸运输出不等于稳定。',
      ].join('\n'),
    },
  },
  en: {
    roleName: 'Structured Prompt Compare Synthesizer',
    subjectLabel: 'workspace prompt',
    roles: {
      target: 'Target',
      baseline: 'Baseline',
      reference: 'Reference',
      referenceBaseline: 'Reference Baseline',
      replica: 'Replica',
    },
    pairs: {
      targetBaseline: [
        '- This pair decides whether the current Target is actually worth keeping over the previous Baseline.',
        '- Do not reward cosmetic rewrites, longer wording, or a more confident tone when task completion, boundary control, or required structure got weaker.',
        '- If the Target genuinely helps on this sample but the gain is mostly sample-tied wording, prefer improved/flat first, then expose the fragility in overfitWarnings instead of collapsing to unclear.',
      ].join('\n'),
      targetReference: [
        '- This pair is for learnable-gap analysis, not raw model worship.',
        '- Separate transferable prompt-side structure from differences that mainly reflect model ceiling.',
        '- Only use major when the Reference shows a structural advantage the Target could realistically learn.',
        '- If the Reference missed a required action or violated a prompt-side rule while the Target followed it, do not keep the verdict biased toward the Reference.',
      ].join('\n'),
      referenceBaseline: [
        '- This pair checks whether the prompt change itself is supported on the Reference side.',
        '- Prefer supported only when the Reference side improves in the same direction as the Target-side gain.',
        '- If the Reference side does not support the change, say so because it raises overfit risk for the Target-side gain.',
      ].join('\n'),
      targetReplica: [
        '- This pair checks stability across repeated executions with the same Target prompt.',
        '- Requirement-preserving variation is acceptable; mark unstable when key boundaries, task structure, or output intent drift.',
        '- One lucky output is not reliable stability.',
      ].join('\n'),
    },
  },
} as const

export function structuredCompareTemplate(kind: 'pair-judge' | 'synthesis', language: 'zh' | 'en'): PromptTemplate | null {
  return findBuiltinTemplate(`evaluation-structured-compare-${kind}${language === 'en' ? '-en' : ''}`, language)
}

export function structuredRoleOf(index: number): StructuredRole {
  if (index === 0) return 'target'
  if (index === 1) return 'baseline'
  if (index === 2) return 'reference'
  if (index === 3) return 'referenceBaseline'
  return 'replica'
}

export function structuredPairContract(pairKey: string, pairType: StructuredPairType, allowedSignals: string[]): string {
  return `\`\`\`json
{
  "pairKey": "${pairKey}",
  "pairType": "${pairType}",
  "verdict": "left-better | right-better | mixed | similar",
  "winner": "left | right | none",
  "confidence": "low | medium | high",
  "pairSignal": "${allowedSignals.join(' | ')}",
  "analysis": "<one short paragraph>",
  "evidence": ["<evidence-grounded difference>"],
  "learnableSignals": ["<reusable structural signal>"],
  "overfitWarnings": ["<sample-specific or overfit risk>"]
}
\`\`\``
}

export const STRUCTURED_PAIR_PLANS: Record<StructuredPairType, { label: string; purpose: string; signalName: string; allowedSignals: string[] }> = {
  targetBaseline: {
    label: 'Target vs Baseline',
    purpose: 'Decide whether the current target prompt materially improved, stayed flat, or regressed relative to the previous version.',
    signalName: 'progress',
    allowedSignals: ['improved', 'flat', 'regressed', 'unclear'],
  },
  targetReference: {
    label: 'Target vs Reference',
    purpose: 'Identify whether the target still has a learnable gap from the stronger reference run.',
    signalName: 'gap',
    allowedSignals: ['none', 'minor', 'major', 'unclear'],
  },
  referenceBaseline: {
    label: 'Reference vs Reference Baseline',
    purpose: 'Judge whether the prompt change itself is supported on the reference side.',
    signalName: 'promptValidity',
    allowedSignals: ['supported', 'mixed', 'unsupported', 'unclear'],
  },
  targetReplica: {
    label: 'Target vs Replica',
    purpose: 'Judge whether the target prompt behaves stably across repeated executions.',
    signalName: 'stability',
    allowedSignals: ['stable', 'unstable', 'unclear'],
  },
}

export function structuredPairPlan(count: number): { pairType: StructuredPairType; left: number; right: number }[] {
  const pairs: { pairType: StructuredPairType; left: number; right: number }[] = []
  if (count >= 2) pairs.push({ pairType: 'targetBaseline', left: 0, right: 1 })
  if (count >= 3) pairs.push({ pairType: 'targetReference', left: 0, right: 2 })
  if (count >= 4) pairs.push({ pairType: 'referenceBaseline', left: 2, right: 3 })
  for (let index = 4; index < count; index += 1) pairs.push({ pairType: 'targetReplica', left: 0, right: index })
  return pairs
}

export function structuredSnapshotPayload(
  entry: { label: string; prompt: string; output: string; modelLabel: string },
  index: number,
  role: StructuredRole,
  roleLabel: string,
  testInput: string,
): Record<string, unknown> {
  return {
    id: `s${index + 1}`,
    label: entry.label,
    role,
    roleLabel,
    testCaseId: 't1',
    testCaseLabel: '',
    promptRef: { kind: 'workspace', label: entry.label },
    promptText: entry.prompt,
    ...(entry.modelLabel ? { modelKey: entry.modelLabel } : {}),
    output: entry.output,
    ...(testInput ? { executionInput: { kind: 'text', label: 'Test case input', content: testInput } } : {}),
  }
}

export const COMPARE_JSON_CONTRACT = `{
  "score": { "overall": <0-100>, "dimensions": [{ "key": "...", "label": "...", "score": <0-100> }] },
  "improvements": ["<reusable improvement>"],
  "summary": "<one-sentence conclusion>",
  "metadata": {
    "compareMode": "generic | structured",
    "snapshotRoles": { "<snapshot-id>": "target | baseline | reference | referenceBaseline | replica | auxiliary" },
    "compareStopSignals": { "targetVsBaseline": "improved | flat | regressed", "stopRecommendation": "continue | stop | review" }
  }
}`

export interface ParsedEvaluation {
  overall: number | null
  summary: string
  improvements: string[]
  dimensions: { label: string; score: number | null }[]
  raw: string
}

export function parseEvaluationText(raw: string): ParsedEvaluation {
  const parsed = extractJson(raw) as Record<string, unknown>
  const scoreValue = parsed.score as Record<string, unknown> | undefined
  const dimensions = Array.isArray(scoreValue?.dimensions)
    ? (scoreValue.dimensions as { key?: unknown; label?: unknown; score?: unknown }[])
        .filter((item) => typeof item.key === 'string')
        .map((item) => ({ label: typeof item.label === 'string' ? item.label : String(item.key), score: normalizeScore(item.score) }))
    : []
  return {
    overall: normalizeScore(scoreValue?.overall ?? parsed.overall ?? parsed.score),
    summary: typeof parsed.summary === 'string' ? parsed.summary : '',
    improvements: normalizeStringList(parsed.improvements),
    dimensions,
    raw,
  }
}
