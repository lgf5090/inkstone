/**
 * Deterministic evaluation metrics and prompt diff utilities shared by worker and client.
 *
 * Pure assertions (contains / not_contains / regex / is_json / max_length) never consume an AI
 * call. Only `llm_rubric` asks the evaluator model for a 1-5 score and a reason.
 */
import type { MetricDefinition, MetricResult } from './types'

export interface AssertionResult {
  results: MetricResult[]
  passed: boolean
  weightedScore: number
  hasLlmMetrics: boolean
}

export function evaluateDeterministicMetric(metric: MetricDefinition, output: string): MetricResult {
  const name = metric.name?.trim() || metric.type
  let passed = false
  let reason = ''
  switch (metric.type) {
    case 'contains':
      passed = output.includes(metric.value ?? '')
      reason = passed ? 'matched' : `missing: ${metric.value ?? ''}`
      break
    case 'not_contains':
      passed = !output.includes(metric.value ?? '')
      reason = passed ? 'not present' : `found: ${metric.value ?? ''}`
      break
    case 'regex': {
      try {
        passed = new RegExp(metric.value ?? '').test(output)
        reason = passed ? 'matched' : `does not match: ${metric.value ?? ''}`
      } catch {
        passed = false
        reason = 'invalid regex'
      }
      break
    }
    case 'is_json': {
      try {
        JSON.parse(output)
        passed = true
      } catch {
        passed = false
      }
      reason = passed ? 'valid json' : 'invalid json'
      break
    }
    case 'max_length': {
      const max = metric.maxLength ?? 1000
      passed = output.length <= max
      reason = passed ? `${output.length} <= ${max}` : `${output.length} > ${max}`
      break
    }
    case 'llm_rubric':
    default:
      passed = true
      reason = 'pending model rubric'
  }
  return {
    id: metric.id,
    type: metric.type,
    name,
    passed,
    score: passed ? 1 : 0,
    weight: metric.weight ?? 1,
    reason,
  }
}

export function summarizeMetrics(results: MetricResult[]): { passed: boolean; weightedScore: number } {
  if (!results.length) return { passed: true, weightedScore: 1 }
  const totalWeight = results.reduce((sum, item) => sum + (item.weight || 1), 0)
  const earned = results.reduce((sum, item) => sum + (item.score || 0) * (item.weight || 1), 0)
  return {
    passed: results.every((item) => item.passed),
    weightedScore: totalWeight > 0 ? Math.round((earned / totalWeight) * 1000) / 1000 : 0,
  }
}

export function parseRubricScore(raw: string): { score: number; reason: string } {
  const match = raw.match(/\b([1-5])\b/)
  const score = match ? Number(match[1]) : 0
  return { score, reason: raw.trim().slice(0, 1000) }
}