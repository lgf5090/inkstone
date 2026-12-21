/** Assistant settings and web search key routes. */
import { Hono } from 'hono'
import { ASSISTANT_SETTING_KEYS, normalizeAssistantSettings, type AssistantSettings } from '@shared/assistant'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { JSON_BODY_LIMITS, readJson } from '../lib/request'
import { AssistantStore } from '../assistant/store'
import { AutomationService } from '../assistant/automations'
import { reindexMemoryEmbeddings, semanticModel } from '../assistant/semantic'
import { searchEndpointValue } from '@shared/assistant'
import { MAX_SEARCH_KEY_CHARS, isWebSearchEngineId, webSearchEngineFor } from '@shared/web-search-engines'
import { executionContext, store } from './assistant-route-support'
export const settingsRoutes = new Hono<AppBindings>()
// ------------------------------------------------------------------ settings

/**
 * Whether the engine in these settings can be asked, told back to the client beside the settings themselves.
 *
 * The composer's search chip has to name the dead end it hit, and one of them is "the engine you picked is
 * waiting for a key" — which no settings blob can say, because the key is deliberately not a setting. So the
 * server answers the one question the client must not guess at, and this rides out as a projection: never
 * stored, never read from a request, and never a credential.
 */
export async function webSearchKeyStored(s: AssistantStore, settings: AssistantSettings): Promise<boolean> {
  const engine = webSearchEngineFor(settings.webSearchEngine)
  if (!engine.requiresKey) return false
  return (await s.searchKeyEngines()).includes(engine.id)
}

settingsRoutes.get('/settings', async (c) => {
  const s = store(c)
  const [settings, models] = await Promise.all([s.getSettings(), s.listModels()])
  return c.json({
    settings: { ...settings, webSearchKeyStored: await webSearchKeyStored(s, settings) },
    models,
  })
})

settingsRoutes.patch('/settings', async (c) => {
  const s = store(c)
  const body = await readJson<Record<string, unknown>>(c, JSON_BODY_LIMITS.settings)
  const current = await s.getSettings()
  // Only the known keys are forwarded, and `normalizeAssistantSettings` validates each of them, so a
  // field cannot be left behind here: the list is derived from the settings object itself.
  const patch: Record<string, unknown> = {}
  for (const key of ASSISTANT_SETTING_KEYS) {
    if (body[key] !== undefined) patch[key] = body[key]
  }
  // The web-search address is fetched by the worker, on a model's say-so, so it is the same class of input
  // as a provider address and is refused here rather than stored and discovered later as a tool that only
  // ever fails. `searchEndpointValue` is the rule; a value it cannot keep is a value worth telling the
  // reader about, and blank means the search tool is simply not offered.
  if (patch.webSearchEndpoint !== undefined) {
    const wanted = typeof patch.webSearchEndpoint === 'string' ? patch.webSearchEndpoint.trim() : ''
    if (wanted && searchEndpointValue(wanted, '') !== wanted) {
      throw ApiError.badRequest('The web search endpoint must be a public http(s) address with no credentials in it.')
    }
  }
  // The engine is a name from a table this build owns, not an address the worker is asked to reach, so the
  // check is a whitelist rather than the relay guard above: an id that is not in it would leave the settings
  // holding a channel nothing can build a request for. The secret that engine may need is never here — it has
  // its own encrypted row under `/search-keys`, and a settings blob that could hold one would ride a backup.
  if (patch.webSearchEngine !== undefined && !isWebSearchEngineId(patch.webSearchEngine)) {
    throw ApiError.badRequest('The web search engine must be one the assistant knows how to query.')
  }
  const next = normalizeAssistantSettings({ ...current, ...patch })
  await s.saveSettings(next)
  if (next.timezone !== current.timezone) {
    // Wall-clock schedules have to move with the reader's clock, or a 07:30 digest arrives at 07:30 UTC.
    await new AutomationService(s, next).rearmAll()
  }
  const changedModel = next.semanticModel !== current.semanticModel
  if (changedModel) {
    // A vector from another encoder is not comparable with these, so the index starts over rather than
    // spending its daily budget on scores that would rank noise.
    await s.clearMemoryEmbeddings()
  }
  if (c.env.AI && (changedModel || (next.semanticMemory && !current.semanticMemory))) {
    // Turning the feature on, or pointing it at another model, embeds what is missing behind the reply.
    // A failed backfill leaves the count pending, which is what the settings card reads and shows.
    executionContext(c).waitUntil(
      reindexMemoryEmbeddings(s, c.env, next.limits.maxEmbeddingsPerDay, semanticModel(next)).catch(() => undefined),
    )
  }
  return c.json({ settings: { ...next, webSearchKeyStored: await webSearchKeyStored(s, next) } })
})

// ------------------------------------------------------------- search keys

/**
 * The key one hosted web-search engine is queried with.
 *
 * Deliberately not a settings field: `chat_settings` is a plaintext JSON blob that every surface reads and a
 * backup copies, and a vendor's API key belongs in neither. One encrypted row per engine holds it — the same
 * vault material a provider's key is — and these routes answer about it with only two facts: that one exists,
 * and what its last four characters are. Nothing here returns a key, and none of it is in a backup, so a
 * reader who restores their account onto another deployment picks their engine again and types its key again.
 */
settingsRoutes.get('/search-keys', async (c) => c.json({ keys: await store(c).listSearchKeys() }))

/** Writes one engine's key, or replaces it. The value that went in is never the value that comes back. */
settingsRoutes.put('/search-keys/:engine', async (c) => {
  const engine = searchEngineParam(c.req.param('engine'))
  const body = await readJson<{ apiKey?: unknown }>(c, JSON_BODY_LIMITS.small)
  const key = await store(c).putSearchKey(engine, searchEngineKeyValue(body.apiKey))
  return c.json({ key })
})

settingsRoutes.delete('/search-keys/:engine', async (c) => {
  const engine = searchEngineParam(c.req.param('engine'))
  // The account is bound into the statement, so an engine named here can only ever forget this reader's own
  // key. Nothing stored for it is answered as not found rather than as a deletion that did nothing.
  if (!await store(c).deleteSearchKey(engine)) throw ApiError.notFound('No key is stored for that search engine.')
  return c.json({ deleted: true })
})

/** An engine named in a path, checked against the table the assistant can build a request from. */
export function searchEngineParam(value: unknown): string {
  if (!isWebSearchEngineId(value)) throw ApiError.badRequest('That is not one of the search engines the assistant knows.')
  return value as string
}

/**
 * A key as it arrives: text, not blank, and short enough to store.
 *
 * Clipped rather than refused would be the worse silence — a vendor's token cut by four characters is a key
 * that answers 401 forever and reads as the reader having typed the wrong thing.
 */
export function searchEngineKeyValue(value: unknown): string {
  if (typeof value !== 'string') throw ApiError.badRequest('A search engine key is written as text.')
  const key = value.trim()
  if (!key) throw ApiError.badRequest('A search engine key cannot be empty.')
  if (key.length > MAX_SEARCH_KEY_CHARS) throw ApiError.badRequest('That search engine key is too long to store.')
  return key
}
