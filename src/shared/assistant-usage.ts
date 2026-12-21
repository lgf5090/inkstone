/** Usage counter and statistics breakdown contracts. */
import type { AssistantLimits } from './assistant-models'
/** One model's share of a window, with what it cost when the reader has priced it. */
export interface AssistantModelUsage {
  label: string
  requests: number
  inputTokens: number
  outputTokens: number
  toolCalls: number
  errors: number
  /** Empty when the model is unpriced, which `cost: null` then says out loud. */
  currency: string
  cost: number | null
}

export interface AssistantConversationUsage {
  id: string
  title: string
  requests: number
  inputTokens: number
  outputTokens: number
  updatedAt: number
}

/**
 * What the usage screen is drawn from.
 *
 * One window, its days, its models and its most expensive conversations, so the three panels on that
 * screen cannot disagree about which range they are describing: they are all read from one answer.
 */
/** Which slice of the usage dimension tables a stats query is restricted to. */
export interface UsageFilter {
  /** A model label, as the transcript spells it. */
  model?: string
  /** A provider id, optionally narrowed to one of its keys by `keyId`. */
  providerId?: string
  keyId?: string
}

export interface AssistantStats {
  range: '7' | '30' | 'all'
  from: string
  to: string
  total: AssistantUsage
  days: Array<{ day: string } & AssistantUsage>
  models: AssistantModelUsage[]
  keys: AssistantKeyUsage[]
  /**
   * The window day by day, each day already split by model and by key.
   *
   * One series rather than three because the same days are read three ways — a bar per day grouped by model,
   * the same bars grouped by key, and one model's own line across the window — and three queries would be
   * three chances to describe a different window.
   */
  series: AssistantUsageDay[]
  /** Every model label seen in the window, unfiltered, so the model picker keeps all its choices. */
  modelOptions: string[]
  conversations: AssistantConversationUsage[]
  /** One entry per currency the reader's prices are in, never summed across them. */
  spend: Array<{ currency: string, amount: number }>
  /** How many of the models used in this window have no price, so a total can say what it left out. */
  unpricedModels: number
  generatedAt: number
  limits: AssistantLimits
}

/** One day of the window, with what it cost and what paid for it. */
export interface AssistantUsageDay {
  day: string
  requests: number
  inputTokens: number
  outputTokens: number
  /** Empty when nothing that day was priced: "no price" is not the same claim as "cost nothing". */
  costs: Array<{ currency: string, amount: number }>
  models: AssistantUsageSlice[]
  keys: AssistantUsageSlice[]
}

/** One bar of a day: what a single model, or a single key, contributed to it. */
export interface AssistantUsageSlice {
  /** The model label, or `providerId:keyId` when the day is split by key. */
  id: string
  label: string
  requests: number
  inputTokens: number
  outputTokens: number
  costs: Array<{ currency: string, amount: number }>
  /** True when this slice names a model the reader has not priced, so a chart can say what it left out. */
  unpriced: boolean
}

/**
 * The account's own numbers, over its whole life rather than a window.
 *
 * These are the figures a reader checks to see what the assistant has cost them in total, so none of them
 * is scoped to the range the usage screen is showing: a cumulative total that reset when the range changed
 * would not be cumulative.
 */
export interface AssistantUsageOverview {
  /** Every token the assistant has ever been charged for. */
  totalTokens: number
  /** The busiest single day, and what it spent. Null until there is a day to name. */
  peakDay: string | null
  peakTokens: number
  /** The longest a single turn has ever taken, in ms. Zero until one has been timed. */
  longestTurnMs: number
  /**
   * Consecutive days ending today.
   *
   * A day not yet spent on does not break the run — otherwise the number would read zero every morning
   * until the reader's first question of the day.
   */
  currentStreak: number
  longestStreak: number
  /** Every day with usage, oldest first. The activity map draws from this rather than from any range. */
  activity: Array<{ day: string, tokens: number }>
}

/** One provider key's share of the window, folded across whatever models it paid for. */
export interface AssistantKeyUsage {
  providerId: string
  providerLabel: string
  /** Empty until a provider carries more than one key; the row is the provider's own key when so. */
  keyId: string
  keyLabel: string
  requests: number
  inputTokens: number
  outputTokens: number
  toolCalls: number
  errors: number
  /** One entry per currency the key's models are priced in; empty when they are all unpriced. */
  costs: Array<{ currency: string, amount: number }>
  unpriced: boolean
}

export interface UsageCounters {
  requests: number
  inputTokens: number
  outputTokens: number
  /** The share of `inputTokens` a vendor reported it served from its own prompt cache. */
  cachedInputTokens: number
  toolCalls: number
  scheduledRuns: number
  embeddings: number
  errors: number
}

export type AssistantUsage = UsageCounters

export const EMPTY_USAGE: UsageCounters = {
  requests: 0,
  inputTokens: 0,
  outputTokens: 0,
  cachedInputTokens: 0,
  toolCalls: 0,
  scheduledRuns: 0,
  embeddings: 0,
  errors: 0,
}
