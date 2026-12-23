/** Provider, key, balance and key-probe routes for the assistant API. */
import { Hono, type Context } from 'hono'
import { endpointFieldState, ASSISTANT_PROTOCOLS, type AssistantProtocol } from '@shared/assistant'
import { assertRelayableEndpoint } from '@shared/ai-proxy-guard'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { requireCurrentPassword } from '../lib/reauth'
import { JSON_BODY_LIMITS, readJson } from '../lib/request'
import { fetchProviderBalance } from '../assistant/balance'
import { suggestActiveModel } from '../assistant/model-config'
import { listVendorModels } from '../assistant/vendor-models'
import { probeProviderKey } from '../assistant/key-probe'
import { MAX_PROVIDER_KEYS, MAX_PROVIDER_MODELS, parseProviderKeys, reasoningDialectValue } from '@shared/assistant'
import { balanceSpecFor } from '@shared/provider-balance'
import { assistantIconValue } from './assistant-model-routes'
import { auditContext, forgetProviderBalances, optionalText, requiredId, store, text, throttle } from './assistant-route-support'
export const providerRoutes = new Hono<AppBindings>()
// ----------------------------------------------------------------- providers

providerRoutes.get('/providers', async (c) => c.json({ providers: await store(c).listProviders() }))

providerRoutes.post('/providers', async (c) => {
  const s = store(c)
  const body = await readJson<Record<string, unknown>>(c, JSON_BODY_LIMITS.profile)
  const protocol = asProtocol(body.protocol)
  const baseUrl = vetBaseUrl(body.baseUrl)
  const label = text(body.label, 60)
  const keys = providerKeys(body.apiKey)
  const provider = await s.createProvider({
    label, icon: assistantIconValue(body.icon), protocol, baseUrl, apiKey: keys[0] ?? '', endpoints: vetEndpoints(body.endpoints),
    reasoningDialect: reasoningDialectValue(body.reasoningDialect),
    sticky: body.sticky === true,
  })
  // The first key belongs to the provider row; the rest are the ring the next turns rotate through.
  for (const key of keys.slice(1)) await s.createProviderKey(provider.id, { label: '', apiKey: key })
  const models = Array.isArray(body.models) ? body.models : []
  for (const entry of models.slice(0, MAX_PROVIDER_MODELS)) {
    const model = typeof entry === 'string' ? entry : (entry as { model?: unknown })?.model
    if (typeof model !== 'string' || !model.trim()) continue
    await s.createModel({ providerId: provider.id, model: model.trim().slice(0, 120) })
  }
  const settings = await s.getSettings()
  const suggested = await suggestActiveModel(s, settings)
  if (suggested && !settings.activeModelId) await s.saveSettings({ ...settings, activeModelId: suggested })
  return c.json({ provider }, 201)
})

providerRoutes.patch('/providers/:id', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const body = await readJson<Record<string, unknown>>(c, JSON_BODY_LIMITS.profile)
  // A filled box replaces the whole ring: the first key goes on the provider row and every extra key
  // row is rebuilt from the rest. A blank box sends nothing at all and leaves the stored ring alone.
  const keys = typeof body.apiKey === 'string' ? providerKeys(body.apiKey) : null
  const provider = await s.updateProvider(id, {
    ...(body.label !== undefined ? { label: text(body.label, 60, 'A provider name is required.') } : {}),
    ...(body.icon !== undefined ? { icon: assistantIconValue(body.icon) } : {}),
    ...(body.protocol !== undefined ? { protocol: asProtocol(body.protocol) } : {}),
    ...(body.baseUrl !== undefined ? { baseUrl: vetBaseUrl(body.baseUrl) } : {}),
    ...(body.apiKey === null ? { apiKey: null } : keys?.length ? { apiKey: keys[0] } : {}),
    ...(body.endpoints !== undefined ? { endpoints: vetEndpoints(body.endpoints) } : {}),
    ...(body.reasoningDialect !== undefined ? { reasoningDialect: reasoningDialectValue(body.reasoningDialect) } : {}),
    ...(body.sticky !== undefined ? { sticky: body.sticky === true } : {}),
  })
  if (!provider) throw ApiError.notFound('Provider not found')
  if (keys?.length || body.apiKey === null) {
    if (keys?.length) {
      for (const extra of await s.listProviderKeys(id)) await s.deleteProviderKey(extra.id)
      for (const key of keys.slice(1)) await s.createProviderKey(id, { label: '', apiKey: key })
    }
    forgetProviderBalances(c, id)
  }
  return c.json({ provider })
})

/**
 * The extra keys a provider rotates through, beside the one on the provider's own row.
 *
 * The plaintext never comes back out: a key is written once and only its last four characters are ever
 * readable again, which is the same bargain the provider's own key already makes.
 */
providerRoutes.get('/providers/:id/keys', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const record = await s.providerRecord(id)
  if (!record) throw ApiError.notFound('Provider not found')
  // The ring's first key has no row of its own, so its last use travels with this answer rather than
  // with the provider listing: a panel that reads only the ring would say "never used" about the key
  // that answered the last turn.
  return c.json({
    keys: await s.listProviderKeys(id),
    probes: await s.listKeyProbes(id),
    primaryLastUsedAt: record.key_last_used_at ?? null,
  })
})

/** The ring in walking order, so a screen can say who goes next and who is resting. */
providerRoutes.get('/providers/:id/rotation', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const model = c.req.query('model')
  return c.json({ order: await s.keyRingOrder(id, model || undefined) })
})

/**
 * Hands the plaintext of one stored key to the reader who owns it.
 *
 * New callers take a single-use ticket first. The old one-call shape still answers for a deprecation
 * window and is marked as such, so a client that has not migrated is visible rather than broken. Both
 * paths require the current account password and write the independent security audit line before a key
 * is returned, and neither is cacheable.
 */
export async function revealWithTicket(c: Context, providerId: string, keyId: string): Promise<Response> {
  const s = store(c)
  const body = await readJson<{ ticket?: unknown, password?: unknown }>(c, JSON_BODY_LIMITS.small)
  const ticket = typeof body.ticket === 'string' ? body.ticket : ''
  await requireCurrentPassword(c.env.DB, c.get('userId'), body.password)
  const context = await auditContext(c)
  const legacy = !ticket
  if (!legacy && !(await s.redeemRevealTicket(ticket, providerId, keyId, context.sessionId))) {
    await s.recordSecurityAudit('key.reveal_denied', `${providerId}/${keyId}`, context)
    throw ApiError.badRequest('That reveal ticket is no longer valid.')
  }
  await throttle(c, 'key.reveal', 30, 60_000)
  const revealed = await s.revealProviderKey(providerId, keyId, context)
  if (!revealed) throw ApiError.notFound('Key not found')
  c.header('Cache-Control', 'no-store')
  if (legacy) {
    c.header('Deprecation', 'true')
    c.header('Sunset', 'Wed, 31 Mar 2027 00:00:00 GMT')
  }
  return c.json(revealed)
}

providerRoutes.post('/providers/:id/reveal', async (c) =>
  await revealWithTicket(c, requiredId(c.req.param('id')), ''))

providerRoutes.post('/providers/:id/keys/:keyId/reveal', async (c) =>
  await revealWithTicket(c, requiredId(c.req.param('id')), requiredId(c.req.param('keyId'))))

/** Issues the single-use ticket a reveal must redeem; this answer never holds a credential. */
export async function issueTicket(c: Context, providerId: string, keyId: string): Promise<Response> {
  const s = store(c)
  if (!(await s.getProvider(providerId))) throw ApiError.notFound('Provider not found')
  if (keyId && !(await s.listProviderKeys(providerId)).some((key) => key.id === keyId)) {
    throw ApiError.notFound('Key not found')
  }
  await throttle(c, 'key.reveal_ticket', 30, 60_000)
  const context = await auditContext(c)
  await s.recordSecurityAudit('key.reveal_ticket', `${providerId}/${keyId}`, context)
  c.header('Cache-Control', 'no-store')
  return c.json(await s.issueRevealTicket(providerId, keyId, context.sessionId))
}

providerRoutes.post('/providers/:id/reveal-ticket', async (c) =>
  await issueTicket(c, requiredId(c.req.param('id')), ''))

providerRoutes.post('/providers/:id/keys/:keyId/reveal-ticket', async (c) =>
  await issueTicket(c, requiredId(c.req.param('id')), requiredId(c.req.param('keyId'))))

/**
 * Ask the provider about keys the reader has typed but not saved.
 *
 * The form is where a reader decides to trust a key, so the test has to be available there rather than
 * only after a save. Nothing is written: the keys arrive in the body, are tried once, and are answered
 * with the same three outcomes a stored ring gets — a draft has no row to hang a probe result on.
 */
providerRoutes.post('/providers/probe', async (c) => {
  const s = store(c)
  await throttle(c, 'key.probe', 10, 60_000)
  const body = await readJson<{ protocol?: unknown, baseUrl?: unknown, apiKeys?: unknown, providerId?: unknown }>(c, JSON_BODY_LIMITS.small)
  const protocol = asProtocol(body.protocol)
  const saved = await s.listProviders()
  // A credential typed into a form is still a credential: do not send it to an address this account
  // never saved, or the form becomes a batch blind-SSRF primitive against arbitrary hosts. Naming a
  // saved provider is the editing case — the address then comes from the row, not from the request.
  const named = typeof body.providerId === 'string' ? saved.find((provider) => provider.id === body.providerId) : undefined
  const baseUrl = named ? vetBaseUrl(named.baseUrl) : vetBaseUrl(body.baseUrl)
  if (!saved.some((provider) => provider.baseUrl === baseUrl)) {
    throw ApiError.badRequest('Draft probes are limited to an address already saved on this account.')
  }
  const keys = (Array.isArray(body.apiKeys) ? body.apiKeys : [])
    .filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
    .slice(0, MAX_PROVIDER_KEYS)
  if (!keys.length) throw ApiError.badRequest('Nothing to test.')
  const settled = await Promise.allSettled(
    keys.map(async (key) => await probeProviderKey(protocol, baseUrl, key.slice(0, 4096))),
  )
  return c.json({
    results: settled.map((outcome, index) => ({
      keyHint: keys[index]!.trim().slice(-4),
      ...(outcome.status === 'fulfilled'
        ? outcome.value
        : { outcome: 'inconclusive' as const, reason: 'unknown' as const, latencyMs: null }),
    })),
  })
})

/**
 * Ask the provider whether each stored key still works.
 *
 * One free request per key, against the model listing every supported protocol publishes. The answer is
 * three outcomes rather than two, because a 429 or a timeout says nothing about the credential and a
 * screen that called those "invalid" would send the reader to delete a working key.
 *
 * Nothing here changes the rotation: this is a diagnosis the reader asked for, and acting on it is a
 * separate decision. A key that comes back `failed` is shown as such, and the reader may disable it.
 */
providerRoutes.post('/providers/:id/keys/probe', async (c) => {
  await throttle(c, 'provider.keys_probe', 10, 60_000)
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const provider = await s.providerRecord(id)
  if (!provider) throw ApiError.notFound('Provider not found')
  const ring = await s.providerKeySecrets(id, { skipUnreadable: true })
  if (!ring.keys.length) throw ApiError.badRequest('This provider has no key to test.')
  const protocol = asProtocol(provider.protocol)
  const settled = await Promise.allSettled(
    ring.keys.map(async (entry) => await probeProviderKey(protocol, ring.baseUrl, entry.key)),
  )
  const results = await Promise.allSettled(ring.keys.map(async (entry, index) => {
    const outcome = settled[index]
    const result = outcome?.status === 'fulfilled'
      ? outcome.value
      // A probe that threw is not evidence about the key: the same three-outcome rule applies to the
      // probe's own failure, so it is recorded as "cannot tell" and never as "invalid".
      : { outcome: 'inconclusive' as const, reason: 'unknown' as const, latencyMs: null }
    const saved = await s.recordKeyProbe(id, {
      keyId: entry.keyId, outcome: result.outcome, reason: result.reason, latencyMs: result.latencyMs,
    })
    return { ...entry, ...saved }
  }))
  return c.json({
    results: results.map((outcome, index) => outcome.status === 'fulfilled'
      ? outcome.value
      : {
        ...ring.keys[index], outcome: 'inconclusive' as const, reason: 'unknown' as const,
        latencyMs: null, probedAt: Date.now(),
      }),
  })
})

providerRoutes.post('/providers/:id/keys', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  if (!(await s.getProvider(id))) throw ApiError.notFound('Provider not found')
  const body = await readJson<{ label?: unknown, apiKey?: unknown }>(c, JSON_BODY_LIMITS.small)
  const apiKey = text(body.apiKey, 4096)
  return c.json({ key: await s.createProviderKey(id, { label: optionalText(body.label, 60) ?? '', apiKey }) }, 201)
})

/**
 * What is left in each of one provider's wallets.
 *
 * A reading per stored key, because that is how the reader divided the budget: three keys are three wallets,
 * and a single number beside the provider would be one of them chosen by an order nobody can see. The answer
 * holds no credential — the row's id, the label the reader gave it, its last four characters, and whatever
 * the vendor said about what is left.
 *
 * A provider whose address is not one of the vendors this build knows how to ask is answered as
 * `supported: false`, not as a failure: "this provider does not tell" is information, and an error beside a
 * key that is working fine is a lie about the reader's account.
 */
providerRoutes.get('/providers/:id/balance', async (c) => {
  await throttle(c, 'provider.balance', 20, 60_000)
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const targets = await s.providerKeySecrets(id)
  if (!targets.baseUrl) throw ApiError.notFound('Provider not found')
  const spec = balanceSpecFor(targets.baseUrl)
  if (!spec) return c.json({ supported: false, readings: [] })
  const readings = await Promise.all(targets.keys.map(async (entry) => ({
    keyId: entry.keyId,
    label: entry.label,
    keyHint: entry.keyHint,
    ...await fetchProviderBalance(spec, targets.baseUrl, entry.key, `${c.get('userId')}:${id}:${entry.keyId}`),
  })))
  return c.json({ supported: true, readings })
})

providerRoutes.patch('/providers/:id/keys/:keyId', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const keyId = requiredId(c.req.param('keyId'))
  const body = await readJson<Record<string, unknown>>(c, JSON_BODY_LIMITS.small)
  // Checked before the write: the update matches on id alone, so a key from another provider would
  // otherwise be changed and only then reported as not found.
  if (!(await s.listProviderKeys(id)).some((key) => key.id === keyId)) throw ApiError.notFound('Key not found')
  const updated = await s.updateProviderKey(keyId, {
    ...(body.label !== undefined ? { label: optionalText(body.label, 60) ?? '' } : {}),
    ...(body.enabled !== undefined ? { enabled: body.enabled === true } : {}),
    ...(body.apiKey === null ? { apiKey: null } : typeof body.apiKey === 'string' ? { apiKey: text(body.apiKey, 4096) } : {}),
  })
  if (!updated) throw ApiError.notFound('Key not found')
  if (body.apiKey !== undefined) forgetProviderBalances(c, id)
  return c.json({ key: updated })
})

providerRoutes.delete('/providers/:id/keys/:keyId', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const keyId = requiredId(c.req.param('keyId'))
  if (!(await s.listProviderKeys(id)).some((key) => key.id === keyId)) throw ApiError.notFound('Key not found')
  await s.deleteProviderKey(keyId)
  forgetProviderBalances(c, id)
  return c.json({ deleted: true })
})

providerRoutes.post('/providers/:id/keys/:keyId/reset', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const keyId = requiredId(c.req.param('keyId'))
  if (!(await s.listProviderKeys(id)).some((key) => key.id === keyId)) throw ApiError.notFound('Key not found')
  await s.clearProviderKeyFailure(keyId, id)
  return c.json({ ok: true })
})

/**
 * What the reader's key can actually call, straight from the vendor.
 *
 * The picker offers these ids rather than a bundled list, so a model that is not on this account never
 * looks like a bug. A failure is reported in the body rather than as a status the client has to
 * special-case: the screen still has to open, with the manual entry as the way forward.
 */
providerRoutes.get('/providers/:id/vendor-models', async (c) => {
  await throttle(c, 'provider.vendor_models', 20, 60_000)
  const access = await store(c).vendorAccess(requiredId(c.req.param('id')))
  if (!access) throw ApiError.notFound('Provider not found')
  return c.json(await listVendorModels(access.protocol, access.baseUrl, access.apiKey))
})

/**
 * The same listing for a provider the form has not saved yet.
 *
 * The reader is holding the address and the key in the add form, and the only way to learn what that key
 * can call used to be saving the provider first and asking afterwards — which left a half-configured row
 * behind whenever the answer was "those ids do not exist". Nothing is stored here: the two values arrive
 * in the body, are used for one outbound request, and are not written anywhere.
 *
 * The address is vetted here and again inside `listVendorModels`, which is the layer that decides whether
 * a key may leave the isolate at all — the same double check the stored-provider route gets from
 * `vendorAccess`, since neither the form nor the database is a trust boundary.
 */
providerRoutes.post('/providers/model-list', async (c) => {
  await throttle(c, 'provider.model_list', 20, 60_000)
  const body = await readJson<Record<string, unknown>>(c, JSON_BODY_LIMITS.small)
  const protocol = asProtocol(body.protocol)
  const baseUrl = vetBaseUrl(body.baseUrl)
  const rawKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : ''
  if (rawKey.length > 4096) throw ApiError.badRequest('That API key is too long to send.')
  // Only one credential can sign a listing; the ring's first key is the one the form would have stored.
  const apiKey = parseProviderKeys(rawKey)[0] ?? ''
  return c.json(await listVendorModels(protocol, baseUrl, apiKey))
})

providerRoutes.delete('/providers/:id', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  if (!(await s.getProvider(id))) throw ApiError.notFound('Provider not found')
  const settings = await s.getSettings()
  // Which model the reader answers with, read before the provider's rows go: the models are deleted
  // with it, so the question "did this provider carry the active one" can only be asked now.
  const active = settings.activeModelId ? await s.getModel(settings.activeModelId) : null
  await s.deleteProvider(id)
  forgetProviderBalances(c, id)
  // Only a provider that carried the active model takes the default down with it. Recomputing for
  // every deletion replaced a default the reader had chosen with the first suggestion, which made
  // removing an unrelated provider an edit of a setting nobody asked to change.
  if (active?.providerId === id) {
    await s.saveSettings({ ...settings, activeModelId: await suggestActiveModel(s, { ...settings, activeModelId: null }) })
  }
  return c.json({ deleted: true })
})

/**
 * The keys a create or edit actually named, before any of them reaches the vault.
 *
 * A comma-separated box is one ring, so the byte ceiling and the cap are checked here rather than in the
 * store: an edit that says "replace" must write all of the keys the form counted, or refuse the request.
 */
export function providerKeys(value: unknown): string[] {
  const raw = typeof value === 'string' ? value : ''
  if (raw.length > 4096) throw ApiError.badRequest('That API key list is too long to store.')
  const keys = parseProviderKeys(raw)
  if (keys.length > MAX_PROVIDER_KEYS) {
    throw ApiError.badRequest(`A provider may hold at most ${MAX_PROVIDER_KEYS} keys.`)
  }
  return keys
}

export function asProtocol(value: unknown): AssistantProtocol {
  if (typeof value === 'string' && (ASSISTANT_PROTOCOLS as readonly string[]).includes(value)) return value as AssistantProtocol
  throw ApiError.badRequest('Unknown provider protocol.')
}

/**
 * The reader types the address, so it is vetted the same way the existing AI relay vets one: a private
 * or link-local target would let the worker be pointed at whatever the deployment itself can reach.
 */
/**
 * The extra addresses a provider answers on, each vetted exactly like the primary one.
 *
 * A gateway that speaks three wires still may not be pointed inside the network, so an entry that fails
 * the guard fails the save rather than being dropped in silence.
 */
export function vetEndpoints(value: unknown): Partial<Record<AssistantProtocol, string>> {
  if (typeof value !== 'object' || value === null) return {}
  const out: Partial<Record<AssistantProtocol, string>> = {}
  for (const [protocol, url] of Object.entries(value as Record<string, unknown>)) {
    if (!(ASSISTANT_PROTOCOLS as readonly string[]).includes(protocol)) continue
    if (typeof url !== 'string') continue
    // These fields are optional, and two ordinary things land in them: the preset's bare `https://` and
    // whatever the browser autocompleted. Neither is an address, and neither may refuse the save the
    // reader is actually asking for.
    if (endpointFieldState(url) === 'empty') continue
    try {
      out[protocol as AssistantProtocol] = vetBaseUrl(url)
    } catch (error) {
      // Name the box that failed: a bare 400 for a field the reader never meant to fill reads as
      // "adding a provider is broken".
      const reason = error instanceof Error ? error.message : 'not a usable address'
      throw ApiError.badRequest(`The ${protocol} endpoint address is not usable: ${reason}`)
    }
  }
  return out
}

export function vetBaseUrl(value: unknown): string {
  if (typeof value !== 'string') throw ApiError.badRequest('A provider address is required.')
  const trimmed = value.trim()
  try {
    assertRelayableEndpoint(trimmed)
  } catch (error) {
    throw ApiError.badRequest(error instanceof Error ? error.message : 'That provider address is not allowed.')
  }
  return trimmed.slice(0, 300)
}
