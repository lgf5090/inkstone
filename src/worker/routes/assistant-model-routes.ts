/** Model configuration routes for the assistant API. */
import { Hono } from 'hono'
import { ASSISTANT_MODEL_KINDS, MAX_TOKEN_CEILING, parseModelModalities, ASSISTANT_MODEL_PURPOSES, ASSISTANT_PROTOCOLS, parseCustomParams, MAX_PRICE_PERIODS, type AssistantPricePeriod } from '@shared/assistant'
import { parsePricePeriods } from '@shared/price-periods'
import { parseAssistantIcon } from '@shared/assistant-icons'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { JSON_BODY_LIMITS, readJson } from '../lib/request'
import { isValidId } from '../lib/id'
import { AssistantStore } from '../assistant/store'
import { suggestActiveModel } from '../assistant/model-config'
import { reasoningValue } from '@shared/assistant'
import { contextBudgetValue, currencyValue, optionalText, requiredId, store, text } from './assistant-route-support'
export const modelRoutes = new Hono<AppBindings>()
// -------------------------------------------------------------------- models

modelRoutes.get('/models', async (c) => c.json({ models: await store(c).listModels() }))

modelRoutes.post('/models', async (c) => {
  const s = store(c)
  const body = await readJson<Record<string, unknown>>(c, JSON_BODY_LIMITS.profile)
  const providerId = requiredId(body.providerId)
  if (!(await s.getProvider(providerId))) throw ApiError.badRequest('That provider does not exist.')
  const model = text(body.model, 120).replace(/\s+/g, '')
  const created = await s.createModel({
    providerId,
    model,
    label: optionalText(body.label, 60) ?? model,
    icon: assistantIconValue(body.icon),
    // Absent or null is "no per-model sampling setting"; anything else has to be a number the field can
    // hold, because a model created without one must not be refused.
    temperature: body.temperature === undefined || body.temperature === null
      ? null
      : numberInRange(body.temperature, 0, 1.5),
    // The same range the patch above accepts: a model's own ceiling is not the account's, and the editor
    // offers presets well past 8192, so clamping here quietly stored something other than what was picked.
    maxOutputTokens: clampTokens(body.maxOutputTokens, 64, MAX_TOKEN_CEILING),
    reasoning: reasoningValue(body.reasoning),
    contextTokens: contextBudgetValue(body.contextTokens),
    // What the vendor's listing said, carried in from the picker so a synced row knows its own limits
    // rather than only what a bundled table guesses about its name. Null means unstated, which is not the
    // same as zero and must never be rounded up into a ceiling.
    vendorContextTokens: clampTokens(body.vendorContextTokens, 1, MAX_TOKEN_CEILING),
    vendorMaxOutputTokens: clampTokens(body.vendorMaxOutputTokens, 1, MAX_TOKEN_CEILING),
    vision: body.vision === undefined ? true : Boolean(body.vision),
    protocol: pickValue(body.protocol, ASSISTANT_PROTOCOLS) ?? null,
  })
  return c.json({ model: created }, 201)
})

/** A token count the reader typed: clamped into range, and null means "leave it unset". */
export function clampTokens(value: unknown, min: number, max: number): number | null {
  if (value === null || value === undefined || value === '') return null
  const numeric = Math.trunc(Number(value))
  if (!Number.isFinite(numeric)) return null
  return Math.min(max, Math.max(min, numeric))
}

/**
 * A number the reader typed, answered inside the range the field can hold.
 *
 * The clamps on their own could not fail: `Number('abc')` is NaN, and NaN survives both `Math.min` and
 * `Math.max`, so a sampling field the editor could not parse was stored as NaN and handed back to the
 * provider as one. A value the field cannot mean is refused, named for the request that carried it.
 */
export function numberInRange(value: unknown, min: number, max: number): number {
  const numeric = typeof value === 'number' || typeof value === 'string' ? Number(value) : Number.NaN
  if (!Number.isFinite(numeric)) throw ApiError.badRequest('A number is required for this field.')
  return Math.min(max, Math.max(min, numeric))
}

export function pickValue<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? value as T : undefined
}

/** A per-million-token price, or null for a model the reader has not priced. */
export function price(value: unknown): number | null {
  if (value === null || value === '') return null
  const numeric = Number(value)
  return Number.isFinite(numeric) && numeric >= 0 ? Math.min(numeric, 1_000_000) : null
}

/**
 * A model's pricing windows, validated before they reach the column.
 *
 * The read side is forgiving because a stored row may predate this field or have been hand-edited; an
 * edit is not, and a window silently disappearing from the saved model is worse than being told which
 * one was wrong. Ids are the usage buckets' only handle on a window, so a duplicate is resolved here
 * rather than left for two windows to share a price row.
 */
export function pricePeriodsValue(value: unknown): AssistantPricePeriod[] {
  if (!Array.isArray(value)) throw ApiError.badRequest('Price periods have to be a list.')
  if (value.length > MAX_PRICE_PERIODS) {
    throw ApiError.badRequest(`A model can have at most ${MAX_PRICE_PERIODS} price periods.`)
  }
  const periods = parsePricePeriods(value)
  if (periods.length !== value.length) {
    throw ApiError.badRequest('A price period needs a valid start and end time, and they cannot be the same.')
  }
  return periods
}

/**
 * A provider or model mark from an edit, or the empty string for "infer one".
 *
 * Unlike the read side, an edit is refused rather than silently cleared: a mark the picker offered but
 * this build no longer knows, or an upload over the ceiling, is something the reader can fix, and a save
 * that dropped it would look like it worked.
 */
export function assistantIconValue(value: unknown): string {
  if (value === undefined || value === null || value === '') return ''
  if (typeof value !== 'string') throw ApiError.badRequest('An icon has to be text.')
  const parsed = parseAssistantIcon(value)
  if (!parsed) throw ApiError.badRequest('That icon could not be used.')
  return parsed
}

/**
 * The model a reader named as this one's spare, or null for none.
 *
 * A self-reference is refused because it is a chain of one that can never answer; an id that is not one of
 * the reader's own models is refused because the turn could not resolve it. Both are answered rather than
 * stored, since a spare that silently does nothing is worse than being told the pick was wrong.
 */
export async function spareModelFor(s: AssistantStore, selfId: string, value: unknown): Promise<string | null> {
  if (value === null || value === '') return null
  if (!isValidId(value)) throw ApiError.badRequest('That fallback model does not exist.')
  if (value === selfId) throw ApiError.badRequest('A model cannot fall back to itself.')
  if (!(await s.getModel(value))) throw ApiError.badRequest('That fallback model does not exist.')
  return value
}

modelRoutes.patch('/models/:id', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const body = await readJson<Record<string, unknown>>(c, JSON_BODY_LIMITS.profile)
  const updated = await s.updateModel(id, {
    ...(body.label !== undefined ? { label: text(body.label, 60, 'A model name is required.') } : {}),
    ...(body.icon !== undefined ? { icon: assistantIconValue(body.icon) } : {}),
    ...(body.model !== undefined ? { model: text(body.model, 120).replace(/\s+/g, '') } : {}),
    ...(body.temperature !== undefined
      ? { temperature: body.temperature === null ? null : numberInRange(body.temperature, 0, 1.5) }
      : {}),
    ...(body.maxOutputTokens !== undefined
      ? { maxOutputTokens: body.maxOutputTokens === null ? null : clampTokens(body.maxOutputTokens, 64, MAX_TOKEN_CEILING) }
      : {}),
    // An unrecognised value is dropped rather than defaulted: falling back here would quietly reset
    // what the reader had already chosen.
    ...(pickValue(body.purpose, ASSISTANT_MODEL_PURPOSES) !== undefined ? { purpose: pickValue(body.purpose, ASSISTANT_MODEL_PURPOSES) } : {}),
    ...(pickValue(body.kind, ASSISTANT_MODEL_KINDS) !== undefined ? { kind: pickValue(body.kind, ASSISTANT_MODEL_KINDS) } : {}),
    // Null is a value here: it is the reader putting the model back on the provider's own protocol.
    ...(body.protocol !== undefined ? { protocol: pickValue(body.protocol, ASSISTANT_PROTOCOLS) ?? null } : {}),
    ...(body.fallbackModelId !== undefined ? { fallbackModelId: await spareModelFor(s, id, body.fallbackModelId) } : {}),
    ...(body.supportsTools !== undefined ? { supportsTools: Boolean(body.supportsTools) } : {}),
    ...(body.noTools !== undefined ? { noTools: Boolean(body.noTools) } : {}),
    ...(body.maxInputTokens !== undefined ? { maxInputTokens: clampTokens(body.maxInputTokens, 1, MAX_TOKEN_CEILING) } : {}),
    // An unknown modality is dropped, not defaulted: a list of one typo must not silently reset the
    // whole set the reader had already picked.
    ...(Array.isArray(body.modalities) ? { modalities: parseModelModalities(body.modalities) } : {}),
    ...(body.topP !== undefined
      ? { topP: body.topP === null ? null : numberInRange(body.topP, 0, 1) }
      : {}),
    ...(body.customParams !== undefined ? { customParams: parseCustomParams(body.customParams) } : {}),
    ...(body.reasoning !== undefined ? { reasoning: reasoningValue(body.reasoning) } : {}),
    ...(body.contextTokens !== undefined ? { contextTokens: contextBudgetValue(body.contextTokens) } : {}),
    ...(body.vision !== undefined ? { vision: Boolean(body.vision) } : {}),
    ...(body.enabled !== undefined ? { enabled: Boolean(body.enabled) } : {}),
    // A price is a number the reader read off a bill or a pricing page, so it is taken as given and only
    // kept out of the negatives. Null clears it, which is how a model stops being counted into a total.
    ...(body.inputPrice !== undefined ? { inputPrice: price(body.inputPrice) } : {}),
    ...(body.outputPrice !== undefined ? { outputPrice: price(body.outputPrice) } : {}),
    ...(body.priceCurrency !== undefined ? { priceCurrency: currencyValue(body.priceCurrency) } : {}),
    ...(body.pricePeriods !== undefined ? { pricePeriods: pricePeriodsValue(body.pricePeriods) } : {}),
  })
  if (!updated) throw ApiError.notFound('Model not found')
  return c.json({ model: updated })
})

modelRoutes.delete('/models/:id', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  if (!(await s.getModel(id))) throw ApiError.notFound('Model not found')
  await s.deleteModel(id)
  const settings = await s.getSettings()
  if (settings.activeModelId === id) {
    await s.saveSettings({ ...settings, activeModelId: await suggestActiveModel(s, { ...settings, activeModelId: null }) })
  }
  return c.json({ deleted: true })
})
