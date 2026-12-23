/** Prompt optimizer evaluation run, rewrite feedback and variable generation helpers. */
import { builtinTemplatesOfType, findBuiltinTemplate } from '@shared/tools/prompt-optimizer/builtin'
import type { ExtractVariablesRequest, GenerateVariablesRequest } from '@shared/tools/prompt-optimizer/schemas'
import { type EvaluationOutcome, type MetricDefinition, type MetricResult, type OptimizationReport, type PromptOptimizerSettings, type PromptTemplate, type Workspace } from '@shared/tools/prompt-optimizer/types'
import { parseRubricScore } from '@shared/tools/prompt-optimizer/evaluation-metrics'
import { validateVariableName, variableNames } from '@shared/tools/prompt-optimizer/variables'
import type { Env } from '../../env'
import { ApiError } from '../../lib/errors'
import type { PromptOptimizerStore } from './store'
import { aiErrorResponse, resolveCall } from './ai-core'
import { COMPARE_JSON_CONTRACT, STRUCTURED_COMPARE_COPY, STRUCTURED_PAIR_PLANS, evaluationTemplateFor, extractJson, normalizeScore, normalizeStringList, parseEvaluationText, snapshotContext, structuredCompareTemplate, structuredPairContract, structuredPairPlan, structuredRoleOf, structuredSnapshotPayload } from './ai-evaluation'
import { buildMessages } from './ai-messages'
import { collectCall } from './ai-optimize'
import type { ParsedEvaluation } from './ai-evaluation'

const EVALUATION_CONCURRENCY = 3

/**
 * Runs at most `limit` workers at once while preserving input order. Each item settles on its own so
 * one failed evaluation call cannot discard the results of its siblings.
 */
export async function runPool<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = new Array(items.length)
  let next = 0
  const runner = async () => {
    for (;;) {
      const index = next
      next += 1
      if (index >= items.length) return
      try {
        results[index] = { status: 'fulfilled', value: await worker(items[index]!, index) }
      } catch (reason) {
        results[index] = { status: 'rejected', reason }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, runner))
  return results
}

export async function evaluatePrompt(input: {
  env: Env
  userId: string
  store: PromptOptimizerStore
  settings: PromptOptimizerSettings
  request: {
    workspace: Workspace
    type: 'result' | 'compare' | 'structured' | 'prompt-only'
    modelId?: string
    templateId?: string
    originalPrompt: string
    optimizedPrompt: string
    testInput: string
    testOutput: string
    focus: string
    compare?: { label: string; prompt: string; input?: string; variant?: 'baseline' | 'candidate'; output: string; modelLabel: string }[]
    signal?: AbortSignal
  }
}): Promise<EvaluationOutcome> {
  const { request } = input
  const startedAt = Date.now()
  const language = input.settings.builtinTemplateLanguage
  const compare = request.compare ?? []
  const isCompare = request.type === 'compare' || request.type === 'structured'
  const call = await resolveCall(input.env, input.userId, input.settings, request.modelId, 'evaluation')
  const usage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, cacheMissTokens: 0 }
  const addUsage = (value: { inputTokens: number; outputTokens: number; cachedInputTokens: number; cacheMissTokens: number }) => {
    usage.inputTokens += value.inputTokens
    usage.outputTokens += value.outputTokens
    usage.cachedInputTokens += value.cachedInputTokens
    usage.cacheMissTokens += value.cacheMissTokens
  }
  const runTemplate = async (template: PromptTemplate | null, context: Record<string, unknown>): Promise<ParsedEvaluation> => {
    if (!template) throw new ApiError(500, 'internal', 'No evaluation template is available')
    const assembled = buildMessages(template, context, '')
    const result = await collectCall({
      call,
      system: assembled.system || 'You evaluate prompts. Reply with strict JSON only.',
      turns: assembled.turns,
      maxOutputTokens: Math.min(call.model.maxOutputTokens ?? 4096, 8192),
      temperature: 0.1,
      structured: true,
      signal: request.signal,
    })
    addUsage(result.usage)
    return parseEvaluationText(result.text)
  }
  const singleContext = (output: string, prompt: string, testInput = request.testInput): Record<string, unknown> => ({
    ...snapshotContext({
      promptRefLabel: request.workspace === 'basic_user' ? 'User prompt' : request.workspace.startsWith('pro_') ? 'Conversation' : 'System prompt',
      modelKey: '',
      versionLabel: '',
      prompt,
      executionInputLabel: 'Test case input',
      executionInputContent: testInput,
      executionInputSummary: testInput.length > 200 ? `${testInput.slice(0, 160)}…` : '',
      output,
      reasoning: '',
      focus: request.focus,
    }),
    workspacePrompt: prompt,
    originalPrompt: request.originalPrompt,
    optimizedPrompt: prompt,
    hasFocus: Boolean(request.focus),
    focusBrief: request.focus,
    analysisStage: 'result',
  })

  try {
    if (isCompare && compare.length >= 2) {
      const candidateScores: { label: string; score: number | null; error?: string }[] = []
      const resultTemplate = request.templateId ? findBuiltinTemplate(request.templateId, language) : evaluationTemplateFor(request.workspace, 'result', language)
      const candidateSettled = await runPool(compare, EVALUATION_CONCURRENCY, async (entry) => (
        runTemplate(resultTemplate, singleContext(entry.output, entry.prompt || request.optimizedPrompt, entry.input ?? request.testInput))
      ))
      candidateSettled.forEach((outcome, index) => {
        const entry = compare[index]!
        if (outcome.status === 'fulfilled') {
          candidateScores.push({ label: entry.label, score: outcome.value.overall })
          return
        }
        console.error('[inkstone] prompt-optimizer candidate evaluation failed', outcome.reason instanceof Error ? outcome.reason.name : 'unknown')
        candidateScores.push({ label: entry.label, score: null, error: 'evaluation_failed' })
      })
      const structured = request.type === 'structured'
      let parsed: ParsedEvaluation
      if (structured) {
        // Structured compare is two-stage: one pair judge per snapshot pair, then a synthesis pass.
        // Both stages use their own builtin templates, so the candidate evidence actually reaches the model.
        const copy = STRUCTURED_COMPARE_COPY[language]
        const judgeTemplate = structuredCompareTemplate('pair-judge', language)
        const synthesisTemplate = structuredCompareTemplate('synthesis', language)
        if (!judgeTemplate || !synthesisTemplate) throw new ApiError(500, 'internal', 'No structured compare template is available')
        // The UI's first group is the baseline; judge roles must follow the variant labels rather than
        // the array position, so the candidate becomes Target and the baseline becomes Baseline.
        const ordered = (() => {
          const candidate = compare.find((entry) => entry.variant === 'candidate')
          const baseline = compare.find((entry) => entry.variant === 'baseline')
          if (!candidate || !baseline) return compare
          return [candidate, baseline, ...compare.filter((entry) => entry !== candidate && entry !== baseline)]
        })()
        const roleBindings = ordered.map((entry, index) => ({
          snapshotId: `s${index + 1}`,
          snapshotLabel: entry.label,
          role: structuredRoleOf(index),
          roleLabel: copy.roles[structuredRoleOf(index)],
        }))
        let replicaIndex = 0
        const pairTasks = structuredPairPlan(ordered.length).map((pair) => {
          const plan = STRUCTURED_PAIR_PLANS[pair.pairType]
          const pairKey = pair.pairType === 'targetBaseline'
            ? 'target-vs-baseline'
            : pair.pairType === 'targetReference'
              ? 'target-vs-reference'
              : pair.pairType === 'referenceBaseline'
                ? 'reference-vs-reference-baseline'
                : (() => {
                    replicaIndex += 1
                    return `target-vs-replica-${replicaIndex}`
                  })()
          const left = ordered[pair.left]!
          const right = ordered[pair.right]!
          const leftInput = left.input || request.testInput
          const rightInput = right.input || request.testInput
          const judgeInputs = [...new Set([leftInput, rightInput].filter(Boolean))]
          return { pair, plan, pairKey, left, right, leftInput, rightInput, judgeInputs }
        })
        const pairSettled = await runPool(pairTasks, EVALUATION_CONCURRENCY, async (task) => {
          const { pair, plan, pairKey, left, right, leftInput, rightInput, judgeInputs } = task
          const judgeOutcome = await runTemplate(judgeTemplate, {
            pairGuidance: copy.pairs[pair.pairType],
            pairJudgeJsonContract: structuredPairContract(pairKey, pair.pairType, plan.allowedSignals),
            pairJudgePayloadJson: JSON.stringify({
              scenario: {
                language,
                pairKey,
                pairType: pair.pairType,
                pairLabel: plan.label,
                purpose: plan.purpose,
                signalName: plan.signalName,
                allowedSignalValues: plan.allowedSignals,
                ...(request.focus ? { focusBrief: request.focus } : {}),
              },
              roleBindings,
              testCases: judgeInputs.map((content, index) => ({
                id: `t${index + 1}`,
                label: '',
                input: { kind: 'text', label: 'Test case input', content },
              })),
              leftSnapshot: structuredSnapshotPayload(left, pair.left, structuredRoleOf(pair.left), copy.roles[structuredRoleOf(pair.left)], leftInput),
              rightSnapshot: structuredSnapshotPayload(right, pair.right, structuredRoleOf(pair.right), copy.roles[structuredRoleOf(pair.right)], rightInput),
            }, null, 2),
          })
          const judge = extractJson(judgeOutcome.raw) as Record<string, unknown>
          return {
            pairKey: typeof judge.pairKey === 'string' ? judge.pairKey : pairKey,
            pairType: pair.pairType,
            verdict: typeof judge.verdict === 'string' ? judge.verdict : 'mixed',
            winner: typeof judge.winner === 'string' ? judge.winner : 'none',
            confidence: typeof judge.confidence === 'string' ? judge.confidence : 'low',
            pairSignal: typeof judge.pairSignal === 'string' ? judge.pairSignal : 'unclear',
            analysis: typeof judge.analysis === 'string' ? judge.analysis : '',
            evidence: normalizeStringList(judge.evidence),
            learnableSignals: normalizeStringList(judge.learnableSignals),
            overfitWarnings: normalizeStringList(judge.overfitWarnings),
          }
        })
        const judgeResults = pairSettled.map((outcome, index) => {
          const task = pairTasks[index]!
          if (outcome.status === 'fulfilled') return outcome.value
          console.error('[inkstone] prompt-optimizer pair evaluation failed', outcome.reason instanceof Error ? outcome.reason.name : 'unknown')
          return {
            pairKey: task.pairKey,
            pairType: task.pair.pairType,
            verdict: 'mixed',
            winner: 'none',
            confidence: 'low',
            pairSignal: 'unclear',
            analysis: '',
            evidence: [],
            learnableSignals: [],
            overfitWarnings: [],
            error: 'evaluation_failed',
          }
        })
        const signalSnapshot = {
          progress: judgeResults.find((item) => item.pairType === 'targetBaseline')?.pairSignal,
          gap: judgeResults.find((item) => item.pairType === 'targetReference')?.pairSignal,
          promptValidity: judgeResults.find((item) => item.pairType === 'referenceBaseline')?.pairSignal,
          stability: judgeResults.find((item) => item.pairType === 'targetReplica')?.pairSignal,
        }
        const progress = signalSnapshot.progress
        const derivedStopSignals = progress
          ? {
              targetVsBaseline: progress === 'improved' ? 'improved' : progress === 'regressed' ? 'regressed' : 'flat',
              stopRecommendation: progress === 'improved' ? 'continue' : 'review',
            }
          : undefined
        const synthesisPayload = {
          scenario: {
            language,
            roleName: copy.roleName,
            subjectLabel: copy.subjectLabel,
            sharedCompareInputs: ordered.every((entry) => (entry.input ?? request.testInput) === (ordered[0]!.input ?? request.testInput)),
            samePromptAcrossSnapshots: ordered.every((entry) => entry.prompt === ordered[0]!.prompt),
            crossModelComparison: ordered.some((entry) => Boolean(entry.modelLabel)),
            ...(request.focus ? { focusBrief: request.focus } : {}),
          },
          roleBindings,
          deterministicHints: {
            priorityOrder: ['targetBaseline', 'targetReference', 'referenceBaseline', 'targetReplica'],
            signalSnapshot: Object.fromEntries(Object.entries(signalSnapshot).filter(([, value]) => Boolean(value))),
            ...(derivedStopSignals ? { derivedStopSignals } : {}),
            learnableSignals: [...new Set(judgeResults.flatMap((item) => item.learnableSignals))].slice(0, 4),
            overfitWarnings: [...new Set(judgeResults.flatMap((item) => item.overfitWarnings))].slice(0, 4),
            conflictSignals: [],
          },
          judgeResults,
        }
        parsed = await runTemplate(synthesisTemplate, {
          roleName: copy.roleName,
          subjectLabel: copy.subjectLabel,
          compareJsonContract: COMPARE_JSON_CONTRACT,
          synthesisPayloadJson: JSON.stringify(synthesisPayload, null, 2),
        })
      } else {
        const compareTemplate = request.templateId
          ? findBuiltinTemplate(request.templateId, language)
          : evaluationTemplateFor(request.workspace, 'compare', language)
        const compareInputs = compare.map((item) => item.input || request.testInput)
        const context: Record<string, unknown> = {
          ...singleContext(request.testOutput, request.optimizedPrompt || request.originalPrompt),
          hasStructuredCompare: false,
          compareSnapshotCount: compare.length,
          compareSnapshots: compare.map((item, index) => ({
            id: `s${index + 1}`,
            label: item.label,
            hasRole: false,
            role: '',
            roleLabel: '',
            promptRefLabel: item.label,
            hasModelKey: Boolean(item.modelLabel),
            modelKey: item.modelLabel,
            hasVersionLabel: false,
            versionLabel: '',
            promptText: item.prompt,
            hasExecutionInput: Boolean(compareInputs[index]),
            executionInputLabel: 'Test case input',
            executionInputContent: compareInputs[index] ?? '',
            hasExecutionInputSummary: false,
            executionInputSummary: '',
            output: item.output,
            hasReasoning: false,
            reasoning: '',
          })),
          hasCompareTestCases: compareInputs.some(Boolean),
          hasSharedCompareInputs: compareInputs.every((value) => value === compareInputs[0]),
          compareTestCaseCount: new Set(compareInputs.filter(Boolean)).size,
          compareTestCases: compareInputs
            .filter(Boolean)
            .map((inputContent, index) => ({
              id: `t${index + 1}`,
              hasLabel: false,
              label: '',
              inputKind: 'text',
              inputLabel: 'Test case input',
              hasInputSummary: false,
              inputSummary: '',
              inputContent,
              hasSettingsSummary: false,
              settingsSummary: '',
            })),
          compareJsonContract: COMPARE_JSON_CONTRACT,
          hasCrossModelComparison: compare.some((entry) => Boolean(entry.modelLabel)),
          compareRoleBindings: [],
          hasFocus: Boolean(request.focus),
          focusBrief: request.focus,
          analysisStage: 'result',
        }
        parsed = await runTemplate(compareTemplate, context)
      }
      const scoredCandidates = candidateScores.filter((entry): entry is { label: string; score: number } => entry.score !== null)
      const best = scoredCandidates.reduce<{ label: string; score: number } | null>(
        (winner, entry) => (winner === null || entry.score > winner.score ? entry : winner),
        null,
      )
      const insufficient = best === null
      const tie = !insufficient && scoredCandidates.filter((entry) => entry.score === best.score).length > 1
      const winner = best ? best.label : ''
      return {
        score: parsed.overall,
        verdict: parsed.summary || (winner ? `Winner: ${winner}` : insufficient ? 'Insufficient scores' : ''),
        feedback: parsed.raw,
        strengths: parsed.dimensions.filter((dimension) => (dimension.score ?? 0) >= 70).map((dimension) => `${dimension.label}: ${dimension.score ?? '-'}`),
        weaknesses: parsed.dimensions.filter((dimension) => (dimension.score ?? 100) < 70).map((dimension) => `${dimension.label}: ${dimension.score ?? '-'}`),
        suggestions: parsed.improvements,
        comparison: { winner, scores: candidateScores, synthesis: parsed.summary, tie, insufficient },
        raw: parsed.raw,
        timing: { durationMs: Date.now() - startedAt, modelLabel: call.modelLabel, ...usage },
      }
    }

    const kind = request.type === 'prompt-only' ? 'prompt-only' : 'result'
    const template = request.templateId
      ? findBuiltinTemplate(request.templateId, language)
      : evaluationTemplateFor(request.workspace, kind, language)
    const parsed = await runTemplate(template, singleContext(request.testOutput, request.optimizedPrompt || request.originalPrompt))
    return {
      score: parsed.overall,
      verdict: parsed.summary,
      feedback: parsed.raw,
      strengths: parsed.dimensions.filter((dimension) => (dimension.score ?? 0) >= 70).map((dimension) => `${dimension.label}: ${dimension.score ?? '-'}`),
      weaknesses: parsed.dimensions.filter((dimension) => (dimension.score ?? 100) < 70).map((dimension) => `${dimension.label}: ${dimension.score ?? '-'}`),
      suggestions: parsed.improvements,
      raw: parsed.raw,
      timing: { durationMs: Date.now() - startedAt, modelLabel: call.modelLabel, ...usage },
    }
  } catch (error) {
    if (error instanceof ApiError) throw error
    aiErrorResponse(error)
  }
}

export async function rewriteFromEvaluation(input: {
  env: Env
  userId: string
  store: PromptOptimizerStore
  settings: PromptOptimizerSettings
  request: {
    workspace: Workspace
    originalPrompt: string
    optimizedPrompt: string
    feedback: string
    modelId?: string
    chainId?: string
    signal?: AbortSignal
  }
}): Promise<{ text: string; modelLabel: string; modelId: string; templateId: string; usage: { inputTokens: number; outputTokens: number; cachedInputTokens: number; cacheMissTokens: number } }> {
  const language = input.settings.builtinTemplateLanguage
  const template = selectRewriteTemplate(input.request.workspace, language)
  if (!template) throw new ApiError(500, 'internal', 'No evaluation rewrite template is available')
  const payload = buildRewritePayload(input.request, language)
  const assembled = buildMessages(template, { ...payload, rewritePayloadJson: JSON.stringify(payload, null, 2) }, '')
  const call = await resolveCall(input.env, input.userId, input.settings, input.request.modelId, 'evaluation')
  try {
    const result = await collectCall({
      call,
      system: assembled.system || 'You rewrite a prompt from an evaluation. Reply with the rewritten prompt only.',
      turns: assembled.turns,
      maxOutputTokens: Math.min(call.model.maxOutputTokens ?? 4096, 8192),
      temperature: 0.3,
      signal: input.request.signal,
    })
    return { text: result.text, modelLabel: call.modelLabel, modelId: call.model.id, templateId: template.id, usage: result.usage }
  } catch (error) {
    aiErrorResponse(error)
  }
}

/**
 * The workspace picks one of the five rewrite templates the reference project ships, each paired by
 * language; image workspaces and anything unrecognised use the generic edition.
 */
export function selectRewriteTemplate(workspace: Workspace, language: 'zh' | 'en'): PromptTemplate | null {
  const id = workspace === 'basic_system'
    ? 'evaluation-rewrite-basic-system'
    : workspace === 'basic_user'
      ? 'evaluation-rewrite-basic-user'
      : workspace === 'pro_multi'
        ? 'evaluation-rewrite-pro-multi'
        : workspace === 'pro_variable'
          ? 'evaluation-rewrite-pro-variable'
          : 'evaluation-rewrite-generic'
  return findBuiltinTemplate(id, language)
}

export function rewriteSubject(workspace: Workspace): string {
  // Payload labels are model-facing data, not interface copy: one English spelling keeps the rewrite
  // request language-neutral and still readable to a Chinese-language rewrite prompt.
  const labels = {
    basic_system: 'system prompt',
    basic_user: 'user prompt',
    pro_multi: 'multi-message system prompt',
    pro_variable: 'variable user prompt',
    image: 'image prompt',
  }
  if (workspace === 'basic_system') return labels.basic_system
  if (workspace === 'basic_user') return labels.basic_user
  if (workspace === 'pro_multi') return labels.pro_multi
  if (workspace === 'pro_variable') return labels.pro_variable
  return labels.image
}

export function rewriteMode(workspace: Workspace): { functionMode: string; subMode: string } {
  if (workspace === 'basic_system') return { functionMode: 'basic', subMode: 'system' }
  if (workspace === 'basic_user') return { functionMode: 'basic', subMode: 'user' }
  if (workspace === 'pro_multi') return { functionMode: 'pro', subMode: 'multi' }
  if (workspace === 'pro_variable') return { functionMode: 'pro', subMode: 'variable' }
  return { functionMode: 'image', subMode: workspace.replace('image_', '') }
}

export interface RewriteFeedbackDigest {
  overallScore: number | string
  summary: string
  dimensionScores: { key: string; label: string; score: number }[]
  improvements: string[]
  fallback?: boolean
}

/**
 * The stored evaluation is the model's strict JSON answer. Rewriting consumes it when it can be read
 * and otherwise treats the stored text as a plain summary, so a rewrite never fails because an older
 * evaluation was not JSON.
 */
export function digestRewriteFeedback(feedback: string): RewriteFeedbackDigest {
  try {
    const parsed = extractJson(feedback) as Record<string, unknown>
    const score = parsed.score as Record<string, unknown> | undefined
    const dimensions = Array.isArray(score?.dimensions) ? score.dimensions as Record<string, unknown>[] : []
    return {
      overallScore: typeof score?.overall === 'number' ? Math.round(score.overall) : typeof score?.overall === 'string' ? score.overall : 'N/A',
      summary: typeof parsed.summary === 'string' ? parsed.summary : '',
      dimensionScores: dimensions
        .filter((dimension) => typeof dimension.key === 'string')
        .map((dimension) => ({
          key: String(dimension.key),
          label: typeof dimension.label === 'string' ? dimension.label : String(dimension.key),
          score: normalizeScore(dimension.score) ?? 0,
        })),
      improvements: normalizeStringList(parsed.improvements),
    }
  } catch {
    // Older evaluations stored free-form feedback rather than strict JSON; keep the fallback explicit
    // so callers can tell a parsed digest from a truncated plain-text summary.
    return { overallScore: 'N/A', summary: feedback.trim().slice(0, 1200), dimensionScores: [], improvements: [], fallback: true }
  }
}

export function buildRewritePayload(
  request: { workspace: Workspace; originalPrompt: string; optimizedPrompt: string; feedback: string },
  language: 'zh' | 'en',
): Record<string, unknown> {
  const digest = digestRewriteFeedback(request.feedback)
  return {
    scenario: {
      language,
      evaluationType: 'result',
      evaluationTypeLabel: 'result evaluation',
      subjectLabel: rewriteSubject(request.workspace),
      mode: rewriteMode(request.workspace),
      overallScore: digest.overallScore,
    },
    sourcePrompts: {
      ...(request.originalPrompt.trim() ? { workspacePrompt: request.originalPrompt.trim() } : {}),
      ...(request.optimizedPrompt.trim() ? { referencePrompt: request.optimizedPrompt.trim() } : {}),
    },
    compressedEvaluation: {
      summary: digest.summary,
      dimensionScores: digest.dimensionScores,
      improvements: digest.improvements,
      fallback: Boolean(digest.fallback),
      patchPlan: [],
      rewriteGuidance: {
        recommendation: 'rewrite',
        reasons: [],
        focusAreas: [],
        priorityMoves: digest.improvements.slice(0, 8),
      },
      focusSummaryLines: [],
      conflictLines: [],
      learnableSignalLines: [],
      overfitWarningLines: [],
      supportEvidenceLines: [],
    },
  }
}

export async function extractVariables(input: {
  env: Env
  userId: string
  settings: PromptOptimizerSettings
  request: ExtractVariablesRequest
}): Promise<{ variables: { name: string; description: string; sampleValue: string }[]; summary: string }> {
  const template = findBuiltinTemplate('variable-extraction', input.settings.builtinTemplateLanguage) ??
    builtinTemplatesOfType('variable-extraction', input.settings.builtinTemplateLanguage)[0]
  if (!template) throw new ApiError(500, 'internal', 'No variable extraction template is available')
  const assembled = buildMessages(template, { promptContent: input.request.prompt, originalPrompt: input.request.prompt, hasExistingVariables: false, existingVariableNames: '' }, '')
  const call = await resolveCall(input.env, input.userId, input.settings, input.request.modelId, 'evaluation')
  try {
    const result = await collectCall({
      call,
      system: assembled.system,
      turns: assembled.turns,
      maxOutputTokens: Math.min(call.model.maxOutputTokens ?? 2048, 4096),
      temperature: 0.1,
      structured: true,
    })
    const parsed = extractJson(result.text) as { variables?: unknown; summary?: unknown }
    const rawVariables = Array.isArray(parsed.variables) ? parsed.variables : []
    const seen = new Set(variableNames(input.request.prompt))
    const variables = rawVariables
      .map((item) => {
        const record = item as Record<string, unknown>
        const name = typeof record.name === 'string' ? record.name.trim() : ''
        if (!name || validateVariableName(name) !== null || seen.has(name)) return null
        return {
          name,
          description: typeof record.description === 'string' ? record.description.trim().slice(0, 500) : '',
          sampleValue: typeof record.sampleValue === 'string' ? record.sampleValue.slice(0, 4000) : '',
        }
      })
      .filter((item): item is { name: string; description: string; sampleValue: string } => Boolean(item))
      .slice(0, 40)
    return { variables, summary: typeof parsed.summary === 'string' ? parsed.summary : '' }
  } catch (error) {
    if (error instanceof ApiError) throw error
    aiErrorResponse(error)
  }
}

export async function generateVariableValues(input: {
  env: Env
  userId: string
  settings: PromptOptimizerSettings
  request: GenerateVariablesRequest
}): Promise<{ values: Record<string, string>; warnings?: string[] }> {
  const template = findBuiltinTemplate('variable-value-generation', input.settings.builtinTemplateLanguage) ??
    builtinTemplatesOfType('variable-value-generation', input.settings.builtinTemplateLanguage)[0]
  if (!template) throw new ApiError(500, 'internal', 'No variable value generation template is available')
  const variablesText = input.request.variables
    .map((variable, index) => `${index + 1}. ${variable.name}${variable.description ? ` — ${variable.description}` : ''}`)
    .join('\n')
  const assembled = buildMessages(template, {
    promptContent: input.request.prompt,
    prompt: input.request.prompt,
    variables: input.request.variables,
    variablesJson: JSON.stringify(input.request.variables),
    variablesText,
    variableCount: input.request.variables.length,
    hasContextVariables: false,
    contextVariablesText: '',
    contextVariableCount: 0,
  }, '')
  const call = await resolveCall(input.env, input.userId, input.settings, input.request.modelId, 'evaluation')
  try {
    const result = await collectCall({
      call,
      system: assembled.system,
      turns: assembled.turns,
      maxOutputTokens: Math.min(call.model.maxOutputTokens ?? 2048, 4096),
      temperature: 0.4,
      structured: true,
    })
    const parsed = extractJson(result.text) as { variables?: unknown; values?: unknown }
    const source = Array.isArray(parsed.variables) ? parsed.variables : Array.isArray(parsed.values) ? parsed.values : []
    const values: Record<string, string> = {}
    const warnings: string[] = []
    for (const item of source) {
      const record = item as Record<string, unknown>
      const name = typeof record.name === 'string' ? record.name : ''
      const value = typeof record.value === 'string' ? record.value : typeof record.sampleValue === 'string' ? record.sampleValue : ''
      if (name && input.request.variables.some((variable) => variable.name === name)) {
        if (value.length > 20000) warnings.push(name)
        values[name] = value.slice(0, 20000)
      }
    }
    return warnings.length ? { values, warnings } : { values }
  } catch (error) {
    if (error instanceof ApiError) throw error
    aiErrorResponse(error)
  }
}


/** Scores one llm_rubric metric with the evaluation model; deterministic metrics stay local. */
export async function evaluateRubricMetric(input: {
  env: Env
  userId: string
  settings: PromptOptimizerSettings
  modelId?: string
  metric: MetricDefinition
  prompt: string
  output: string
  signal?: AbortSignal
}): Promise<{ result: MetricResult; modelLabel: string; usage: { inputTokens: number; outputTokens: number; cachedInputTokens: number; cacheMissTokens: number } }> {
  const name = input.metric.name?.trim() || 'rubric'
  const call = await resolveCall(input.env, input.userId, input.settings, input.modelId, 'evaluation')
  try {
    const result = await collectCall({
      call,
      system: 'You grade an AI output against a rubric. Reply with strict JSON only: {"score":1-5,"reason":"short reason"}.',
      turns: [{
        role: 'user',
        content: `Rubric: ${input.metric.rubric ?? ''}\n\nPrompt:\n${input.prompt.slice(0, 4000)}\n\nOutput:\n${input.output.slice(0, 8000)}\n\nReturn JSON.`,
      }],
      maxOutputTokens: 512,
      temperature: 0.1,
      structured: true,
      signal: input.signal,
    })
    const parsed = parseRubricScore(result.text)
    const score = parsed.score > 0 ? parsed.score / 5 : 0
    return {
      result: {
        id: input.metric.id,
        type: 'llm_rubric',
        name,
        passed: parsed.score >= 3,
        score,
        weight: input.metric.weight ?? 1,
        reason: parsed.reason || (parsed.score > 0 ? `score ${parsed.score}/5` : 'unparseable rubric score'),
      },
      modelLabel: call.modelLabel,
      usage: result.usage,
    }
  } catch (error) {
    aiErrorResponse(error)
  }
}

/** G7: turns failed cases + feedback + reference material into a structured optimization report. */
export async function optimizeFromFeedback(input: {
  env: Env
  userId: string
  settings: PromptOptimizerSettings
  request: {
    workspace: Workspace
    prompt: string
    badcases: { input: string; output: string; feedback: string; expected: string }[]
    referenceAnswer: string
    knowledge: string
    mode: 'quality' | 'cost'
    budgetHint: string
    modelId?: string
    signal?: AbortSignal
  }
}): Promise<{ report: OptimizationReport; modelLabel: string; modelId: string; templateId: string; usage: { inputTokens: number; outputTokens: number; cachedInputTokens: number; cacheMissTokens: number } }> {
  const language = input.settings.builtinTemplateLanguage
  const template = findBuiltinTemplate('optimize-from-feedback', language)
  if (!template) throw new ApiError(500, 'internal', 'No feedback optimization template is available')
  const feedbackPayload = JSON.stringify({
    badcases: input.request.badcases,
    referenceAnswer: input.request.referenceAnswer,
    mode: input.request.mode,
  }, null, 2)
  const assembled = buildMessages(template, {
    originalPrompt: input.request.prompt,
    feedbackPayload,
    knowledge: input.request.knowledge,
    mode: input.request.mode,
    budgetHint: input.request.budgetHint,
  }, '')
  const call = await resolveCall(input.env, input.userId, input.settings, input.request.modelId, 'evaluation')
  try {
    const result = await collectCall({
      call,
      system: assembled.system || 'You optimize prompts from feedback. Reply with strict JSON only.',
      turns: assembled.turns,
      maxOutputTokens: Math.min(call.model.maxOutputTokens ?? 4096, 8192),
      temperature: 0.2,
      structured: true,
      signal: input.request.signal,
    })
    let parsed: Record<string, unknown> = {}
    try {
      const value = extractJson(result.text)
      parsed = value && typeof value === 'object' ? value as Record<string, unknown> : {}
    } catch {
      // Model returned non-JSON prose; fall back to a minimal report that still surfaces the raw text.
      parsed = {}
    }
    const report: OptimizationReport = {
      summary: typeof parsed.summary === 'string' && parsed.summary.trim() ? parsed.summary.trim() : result.text.slice(0, 2000),
      rootCauses: Array.isArray(parsed.rootCauses) ? parsed.rootCauses.filter((item): item is string => typeof item === 'string').slice(0, 12) : [],
      suggestions: Array.isArray(parsed.suggestions) ? parsed.suggestions.filter((item): item is string => typeof item === 'string').slice(0, 12) : [],
      rewrittenPrompt: typeof parsed.rewrittenPrompt === 'string' ? parsed.rewrittenPrompt.slice(0, 30000) : '',
      estimatedCalls: typeof parsed.estimatedCalls === 'number' && parsed.estimatedCalls > 0 ? Math.round(parsed.estimatedCalls) : input.request.mode === 'cost' ? 1 : 3,
      budgetCalls: input.request.mode === 'cost' ? 1 : 3,
      mode: input.request.mode,
      modelLabel: call.modelLabel,
    }
    return { report, modelLabel: call.modelLabel, modelId: call.model.id, templateId: template.id, usage: result.usage }
  } catch (error) {
    aiErrorResponse(error)
  }
}
