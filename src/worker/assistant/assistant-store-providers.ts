
import { parseAssistantIcon } from '@shared/assistant-icons'
import type { AssistantProvider, AssistantProviderKey, AssistantKeyProbe, AssistantKeyProbeOutcome, AssistantKeyProbeReason, AssistantSearchKey, AssistantSettings, ReasoningDialect } from '@shared/assistant'
import { reasoningDialectValue } from '@shared/assistant'
import { ASSISTANT_PROTOCOLS, DEFAULT_ASSISTANT_SETTINGS, normalizeAssistantSettings, type AssistantProtocol } from '@shared/assistant'
import { newId } from '../lib/id'
import { decryptAssistantKey, encryptAssistantKey } from '../lib/crypto'
import { KEY_COOLDOWN_CAP_MS, KEY_COOLDOWN_MS, KEY_COOLDOWN_STEPS, PROVIDER_COLUMNS, PROVIDER_KEY_COLUMNS, REVEAL_TICKET_TTL_MS, SEARCH_KEY_COLUMNS } from './assistant-store-constants'
import { parseJson, pickEnum } from './assistant-store-core'
import { toSearchKeyPresence } from './assistant-store-model-rows'
import { compatibleDialect, toProvider, toProviderKey } from './assistant-store-provider-rows'
import { unreadableStoredCredential } from './assistant-store-task-contracts'
import type { ProviderKeyRow, ProviderRow, SearchKeyRow } from './assistant-store-provider-rows'
import { AssistantStoreFoundation } from './assistant-store-foundation'
export abstract class AssistantStoreProviders extends AssistantStoreFoundation {

  // ---------------------------------------------------------------- settings

  /**
   * The account's settings, read from the row every time.
   *
   * No memo here on purpose. An instance is *not* reliably one request — the assistant's runner, a cron
   * fire and a test fixture all hold one across work that another writer changes underneath — and a copy
   * that only its own writer refreshes answers "what are this account's settings?" with what they were
   * when this instance first asked. The cost of the read is one round trip on the few paths that ask
   * twice in one call (the listing's zone), which is cheaper than a stale zone filing work under the
   * wrong date.
   */
  async getSettings(): Promise<AssistantSettings> {
    const stored = await this.one<{ config: string }>(
      `SELECT config FROM chat_settings WHERE user_id = ?1`,
      this.userId,
    )
    return stored
      ? normalizeAssistantSettings(parseJson(stored.config))
      : { ...DEFAULT_ASSISTANT_SETTINGS }
  }

  async saveSettings(settings: AssistantSettings): Promise<AssistantSettings> {
    const normalized = normalizeAssistantSettings(settings)
    await this.write(
      `INSERT INTO chat_settings (user_id, config, updated_at) VALUES (?1, ?2, ?3)
       ON CONFLICT(user_id) DO UPDATE SET config = excluded.config, updated_at = excluded.updated_at`,
      JSON.stringify(normalized), Date.now(),
    )
    return { ...normalized }
  }

  // --------------------------------------------------------------- providers

  async listProviders(): Promise<AssistantProvider[]> {
    const list = await this.rows<ProviderRow>(
      `SELECT ${PROVIDER_COLUMNS} FROM chat_providers WHERE user_id = ?1 ORDER BY created_at`,
      this.userId,
    )
    return list.map(toProvider)
  }

  /** Includes the ciphertext: only the worker may hold it, and only to sign one upstream request. */
  async providerRecord(id: string): Promise<ProviderRow | null> {
    const stored = await this.one<Omit<ProviderRow, 'protocol'> & { protocol: string }>(
      `SELECT id, label, protocol, base_url, endpoints, reasoning_dialect, key_ciphertext, key_hint, key_last_used_at, sticky, created_at, updated_at
         FROM chat_providers WHERE user_id = ?1 AND id = ?2`,
      this.userId, id,
    )
    if (!stored) return null
    return { ...stored, protocol: pickEnum(stored.protocol, ASSISTANT_PROTOCOLS, 'openai') }
  }

  async getProvider(id: string): Promise<AssistantProvider | null> {
    const r = await this.one<ProviderRow>(
      `SELECT ${PROVIDER_COLUMNS} FROM chat_providers WHERE user_id = ?1 AND id = ?2`,
      this.userId, id,
    )
    return r ? toProvider(r) : null
  }

  async createProvider(input: {
    label: string, icon?: string, protocol: AssistantProtocol, baseUrl: string, apiKey: string,
    endpoints?: Partial<Record<AssistantProtocol, string>>,
    reasoningDialect?: ReasoningDialect | null,
    sticky?: boolean,
  }): Promise<AssistantProvider> {
    const id = newId()
    const at = Date.now()
    const key = input.apiKey.trim()
    const icon = parseAssistantIcon(input.icon)
    const ciphertext = key ? await encryptAssistantKey(this.env, this.userId, key) : ''
    const dialect = compatibleDialect(input.protocol, input.reasoningDialect)
    // The hint is stored rather than recomputed later: a listing never decrypts a key, so its last four
    // characters have to travel with the row the way an extra key's already do.
    const hint = key ? key.slice(-4) : ''
    await this.write(
      `INSERT INTO chat_providers (id, user_id, label, icon, protocol, base_url, endpoints, reasoning_dialect, key_ciphertext, key_hint, sticky, created_at, updated_at)
       VALUES (?2, ?1, ?3, ?12, ?4, ?5, ?9, ?10, ?6, ?11, ?13, ?7, ?8)`,
      id, input.label, input.protocol, input.baseUrl, ciphertext, at, at,
      // A database created by an earlier migration made this column NOT NULL DEFAULT '' while the
      // current DDL lets it be null. Both read back as "no pin" through `reasoningDialectValue`, so the
      // empty string is written here as the value both shapes accept.
      JSON.stringify(input.endpoints ?? {}), dialect ?? '', hint, icon, input.sticky ? 1 : 0,
    )
    return {
      id,
      label: input.label,
      icon,
      protocol: input.protocol,
      baseUrl: input.baseUrl,
      endpoints: input.endpoints ?? {},
      reasoningDialect: dialect,
      sticky: Boolean(input.sticky),
      hasKey: Boolean(ciphertext),
      keyHint: hint,
      keyLastUsedAt: null,
      createdAt: at,
      updatedAt: at,
    }
  }

  async updateProvider(
    id: string,
    patch: {
      label?: string, icon?: string, protocol?: AssistantProtocol, baseUrl?: string, apiKey?: string | null,
      endpoints?: Partial<Record<AssistantProtocol, string>>,
      reasoningDialect?: ReasoningDialect | null,
      sticky?: boolean,
    },
  ): Promise<AssistantProvider | null> {
    const existing = await this.providerRecord(id)
    if (!existing) return null
    const fields: (readonly [string, unknown])[] = []
    const set = (column: string, value: unknown): void => { fields.push([column, value]) }
    // An edit that names one field must not restamp the rest of the row from a snapshot taken before it:
    // a blank label is "say nothing", which is what the whole-row write used to mean by falling back to
    // the stored one.
    const label = patch.label?.trim().slice(0, 60)
    if (label) set('label', label)
    if (patch.icon !== undefined) set('icon', parseAssistantIcon(patch.icon))
    const protocol = patch.protocol ?? pickEnum(existing.protocol, ASSISTANT_PROTOCOLS, 'openai')
    if (patch.protocol !== undefined) set('protocol', patch.protocol)
    const baseUrl = patch.baseUrl?.trim()
    if (baseUrl) set('base_url', baseUrl)
    if (patch.endpoints !== undefined) set('endpoints', JSON.stringify(patch.endpoints))
    // A pin survives an edit that does not mention it, and is re-checked against a newly chosen protocol:
    // a Claude effort dialect left on a provider switched to the OpenAI wire would build a body nothing
    // there reads. So the column is written when either half of that decision moved.
    const dialect = compatibleDialect(
      protocol,
      patch.reasoningDialect !== undefined ? patch.reasoningDialect : reasoningDialectValue(existing.reasoning_dialect),
    )
    // Same reason as the insert above: an older database's column is NOT NULL, and '' is what both
    // shapes read as "no pin".
    if (patch.reasoningDialect !== undefined || patch.protocol !== undefined) set('reasoning_dialect', dialect ?? '')
    // A patch that says nothing about the key keeps the stored ciphertext and its hint: the row still
    // holds that key, and clearing the hint would make a saved key look missing on the next listing.
    if (patch.apiKey === null) {
      set('key_ciphertext', '')
      set('key_hint', '')
    } else if (typeof patch.apiKey === 'string' && patch.apiKey.trim()) {
      set('key_ciphertext', await encryptAssistantKey(this.env, this.userId, patch.apiKey))
      set('key_hint', patch.apiKey.trim().slice(-4))
    }
    if (patch.sticky !== undefined) set('sticky', patch.sticky ? 1 : 0)
    set('updated_at', Date.now())
    await this.partialUpdate('chat_providers', id, fields)
    return await this.getProvider(id)
  }

  async deleteProvider(id: string): Promise<void> {
    await this.write(`DELETE FROM chat_models WHERE user_id = ?1 AND provider_id = ?2`, id)
    // The extra keys go with the provider: a key with no address to reach is not something to keep.
    await this.write(`DELETE FROM chat_provider_keys WHERE user_id = ?1 AND provider_id = ?2`, id)
    await this.write(`DELETE FROM chat_providers WHERE user_id = ?1 AND id = ?2`, id)
  }

  /** The extra keys on a provider, oldest first, without their ciphertext. */
  async listProviderKeys(providerId: string): Promise<AssistantProviderKey[]> {
    const rows = await this.rows<ProviderKeyRow>(
      `SELECT ${PROVIDER_KEY_COLUMNS} FROM chat_provider_keys
        WHERE user_id = ?1 AND provider_id = ?2 ORDER BY created_at`,
      this.userId, providerId,
    )
    return rows.map(toProviderKey)
  }

  async createProviderKey(providerId: string, input: { label: string, apiKey: string }): Promise<AssistantProviderKey> {
    const id = newId()
    const at = Date.now()
    const label = input.label.trim().slice(0, 60)
    const key = input.apiKey.trim()
    const ciphertext = await encryptAssistantKey(this.env, this.userId, key)
    await this.write(
      `INSERT INTO chat_provider_keys
         (id, user_id, provider_id, label, key_ciphertext, key_hint, enabled, created_at, updated_at)
       VALUES (?2, ?1, ?3, ?4, ?5, ?6, 1, ?7, ?8)`,
      id, providerId, label, ciphertext, key.slice(-4), at, at,
    )
    return {
      id, providerId, label, hasKey: true, keyHint: key.slice(-4), enabled: true,
      lastUsedAt: null, errorCount: 0, lastError: null, coolingUntil: null, createdAt: at, updatedAt: at,
    }
  }

  async updateProviderKey(
    id: string,
    patch: { label?: string, enabled?: boolean, apiKey?: string | null },
  ): Promise<AssistantProviderKey | null> {
    const existing = await this.one<ProviderKeyRow>(
      `SELECT ${PROVIDER_KEY_COLUMNS} FROM chat_provider_keys WHERE user_id = ?1 AND id = ?2`,
      this.userId, id,
    )
    if (!existing) return null
    const label = patch.label !== undefined ? patch.label.trim().slice(0, 60) : existing.label
    const enabled = patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : existing.enabled
    let ciphertext = existing.key_ciphertext ?? ''
    let hint = existing.key_hint ?? ''
    if (patch.apiKey === null) {
      ciphertext = ''
      hint = ''
    } else if (typeof patch.apiKey === 'string' && patch.apiKey.trim()) {
      const key = patch.apiKey.trim()
      ciphertext = await encryptAssistantKey(this.env, this.userId, key)
      hint = key.slice(-4)
    }
    const at = Date.now()
    await this.write(
      `UPDATE chat_provider_keys SET label = ?2, enabled = ?3, key_ciphertext = ?4, key_hint = ?5, updated_at = ?6
         WHERE user_id = ?1 AND id = ?7`,
      label, enabled, ciphertext, hint, at, id,
    )
    return { ...toProviderKey(existing), label, enabled: Boolean(enabled), hasKey: Boolean(ciphertext), keyHint: hint, updatedAt: at }
  }

  async deleteProviderKey(id: string): Promise<void> {
    await this.write(`DELETE FROM chat_provider_keys WHERE user_id = ?1 AND id = ?2`, id)
  }

  // ----------------------------------------------------------- search keys
  //
  // One credential per hosted web-search engine, kept in vault ciphertext. What a settings screen may learn
  // about one is `hasKey` and its last four characters; what the search call may learn is the plaintext, and
  // only in the isolate that is about to sign a request with it.

  /**
   * Which engines this reader has a key for.
   *
   * Ids only — not even the hint — because the only question the search tool's gate asks is whether the
   * chosen engine has something to send, and a turn has no business learning what the other engines hold.
   */
  async searchKeyEngines(): Promise<string[]> {
    const rows = await this.rows<{ engine: string }>(
      `SELECT engine FROM chat_search_keys WHERE user_id = ?1 AND length(key_ciphertext) > 0`,
      this.userId,
    )
    return rows.map((row) => row.engine)
  }

  /** Every engine's key state, newest written last: the settings screen's own listing. */
  async listSearchKeys(): Promise<AssistantSearchKey[]> {
    const rows = await this.rows<{ engine: string, has_key?: unknown, key_hint?: string | null, updated_at: number }>(
      `SELECT engine, key_hint, length(key_ciphertext) > 0 AS has_key, updated_at
         FROM chat_search_keys WHERE user_id = ?1 ORDER BY updated_at`,
      this.userId,
    )
    return rows.map(toSearchKeyPresence)
  }

  /**
   * The plaintext key one engine is searched with, or an empty string when none is stored.
   *
   * The one read of the ciphertext in this table, and it is not a listing: a route that answered with this
   * would be handing a credential back to a browser that already proved it owns the account, which is not
   * the same thing as needing the key.
   */
  async searchApiKey(engine: string): Promise<string> {
    const row = await this.one<SearchKeyRow>(
      `SELECT ${SEARCH_KEY_COLUMNS} FROM chat_search_keys WHERE user_id = ?1 AND engine = ?2`,
      this.userId, engine,
    )
    if (!row?.key_ciphertext) return ''
    const key = await decryptAssistantKey(this.env, this.userId, row.key_ciphertext)
    if (!key) throw unreadableStoredCredential()
    return key
  }

  /** Stores, or replaces, the key one engine is searched with. */
  async putSearchKey(engine: string, apiKey: string): Promise<AssistantSearchKey> {
    const key = apiKey.trim()
    // `encryptAssistantKey` refuses an empty or over-long key, but only after the vault round trip; refused
    // here first, so the row a reader was told about is the row that changed.
    if (!key) throw new Error('invalid_search_credential')
    const at = Date.now()
    const ciphertext = await encryptAssistantKey(this.env, this.userId, key)
    await this.write(
      `INSERT INTO chat_search_keys (user_id, engine, key_ciphertext, key_hint, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?5)
       ON CONFLICT(user_id, engine) DO UPDATE SET
         key_ciphertext = excluded.key_ciphertext, key_hint = excluded.key_hint, updated_at = excluded.updated_at`,
      engine, ciphertext, key.slice(-4), at,
    )
    return { engine, hasKey: true, keyHint: key.slice(-4), updatedAt: at }
  }

  /** Forgets one engine's key. False when there was nothing to forget, which the route answers as not found. */
  async deleteSearchKey(engine: string): Promise<boolean> {
    return await this.write(
      `DELETE FROM chat_search_keys WHERE user_id = ?1 AND engine = ?2 AND length(key_ciphertext) > 0`,
      engine,
    ) > 0
  }

  /**
   * The key this call should sign with, chosen from everything the provider has.
   *
   * The provider's own key is one of the ring rather than a separate path: a reader who added two more
   * expects all three to be used. The least recently used one goes first, which spreads turns without a
   * cursor to keep — a key never used sorts ahead of one used a minute ago, and `created_at` breaks the
   * tie so the order is stable rather than whichever row the database happened to return.
   */
  async pickProviderKey(
    record: ProviderRow,
    model?: string,
    refused?: ReadonlySet<string>,
  ): Promise<{ keyId: string, key: string, label: string } | null> {
    // Which keys cannot serve *this* model, as distinct from which keys are resting for their own reasons.
    // Callers that are not about a model (a balance reading, a voice session) pass nothing and see none.
    const blocked = new Set<string>()
    if (model) {
      const rows = await this.rows<{ key_id: string }>(
        `SELECT key_id FROM chat_provider_key_model_cooldowns
          WHERE user_id = ?1 AND provider_id = ?2 AND model = ?3 AND cooling_until > ?4`,
        this.userId, record.id, model, Date.now(),
      )
      for (const row of rows) blocked.add(row.key_id)
    }
    const ring: Array<{ keyId: string, ciphertext: string, lastUsedAt: number, order: number, label: string, cooling: boolean }> = []
    if (record.key_ciphertext) {
      ring.push({
        keyId: '',
        ciphertext: record.key_ciphertext,
        lastUsedAt: record.key_last_used_at ?? 0,
        order: -1,
        label: record.label,
        // The provider's own row has no place to keep a key-level refusal, so it cannot rest for one. A
        // model it could not serve is a different fact and is kept here like any other key's. A refusal
        // from this turn is held by the caller and rests the key for the turn only.
        cooling: blocked.has('') || Boolean(refused?.has('')),
      })
    }
    const extras = await this.rows<ProviderKeyRow>(
      `SELECT ${PROVIDER_KEY_COLUMNS} FROM chat_provider_keys
        WHERE user_id = ?1 AND provider_id = ?2 AND enabled = 1 ORDER BY created_at`,
      this.userId, record.id,
    )
    for (const row of extras) {
      if (!row.key_ciphertext) continue
      ring.push({
        keyId: row.id, ciphertext: row.key_ciphertext,
        lastUsedAt: row.last_used_at ?? 0, order: row.created_at, label: row.label,
        cooling: (row.cooling_until ?? 0) > Date.now() || blocked.has(row.id) || Boolean(refused?.has(row.id)),
      })
    }
    if (!ring.length) return null
    ring.sort((left, right) => {
      const resting = Number(left.cooling) - Number(right.cooling)
      if (resting !== 0) return resting
      // Sticky keeps the ring's own order: the same key answers every turn, which is what a vendor's
      // prompt cache keys on. Rotation is the default because it spreads a rate limit across keys, and a
      // reader who chose sticky chose the other trade.
      if (record.sticky) return left.order - right.order
      return (left.lastUsedAt - right.lastUsedAt) || (left.order - right.order)
    })
    for (const candidate of ring) {
      const key = await this.decryptKey(candidate.ciphertext)
      if (key) return { keyId: candidate.keyId, key, label: candidate.label }
    }
    return null
  }

  /**
   * Every credential one provider holds, decrypted, for the screen that asks each of them the same question.
   *
   * `pickProviderKey` hands out one key because a turn signs with one. A balance is asked of all of them,
   * because a reader with three keys has three wallets and wants three numbers — and a reading that covered
   * only the least recently used key would be a number ascribed to the wrong row. The plaintext leaves this
   * method and no route returns it: what reaches the browser is the last four characters the row already
   * shows, plus what the vendor said about what is left.
   */
  async providerKeySecrets(providerId: string, options: { skipUnreadable?: boolean } = {}): Promise<{ baseUrl: string, keys: Array<{ keyId: string, key: string, label: string, keyHint: string }> }> {
    const record = await this.providerRecord(providerId)
    if (!record) return { baseUrl: '', keys: [] }
    const out: Array<{ keyId: string, key: string, label: string, keyHint: string }> = []
    if (record.key_ciphertext) {
      const key = await decryptAssistantKey(this.env, this.userId, record.key_ciphertext)
      if (!key && !options.skipUnreadable) throw unreadableStoredCredential()
      // The provider's own key carries no label of its own: its row is the provider, and the screen calls it
      // the primary one. `keyId: ''` is how every other surface already names that same key.
      if (key) out.push({ keyId: '', key, label: '', keyHint: record.key_hint ?? '' })
    }
    const extras = await this.rows<ProviderKeyRow>(
      `SELECT ${PROVIDER_KEY_COLUMNS} FROM chat_provider_keys
        WHERE user_id = ?1 AND provider_id = ?2 AND enabled = 1 ORDER BY created_at`,
      this.userId, providerId,
    )
    for (const row of extras) {
      if (!row.key_ciphertext) continue
      const key = await decryptAssistantKey(this.env, this.userId, row.key_ciphertext)
      if (!key) {
        if (options.skipUnreadable) continue
        throw unreadableStoredCredential()
      }
      out.push({ keyId: row.id, key, label: row.label, keyHint: row.key_hint ?? '' })
    }
    return { baseUrl: record.base_url, keys: out }
  }

  /** Records that a key just answered, so the next turn starts from a different one. */
  async markProviderKeyUsed(providerId: string, keyId: string): Promise<void> {
    const at = Date.now()
    if (keyId) {
      await this.write(`UPDATE chat_provider_keys SET last_used_at = ?2 WHERE user_id = ?1 AND id = ?3`, at, keyId)
      return
    }
    await this.write(`UPDATE chat_providers SET key_last_used_at = ?2 WHERE user_id = ?1 AND id = ?3`, at, providerId)
  }

  /**
   * What a key last said when it failed, and how long that keeps it out of the rotation.
   *
   * The deadline is stored rather than derived from `updated_at`, because that column is also touched by
   * a rename or a switch — a cooldown a name change can extend is not a cooldown. Each consecutive failure
   * doubles the window; `clearProviderKeyFailure` puts it back to zero the moment the key answers again,
   * which is the only evidence that beats a guess.
   */
  async recordProviderKeyError(keyId: string, message: string, baseCoolingMs = KEY_COOLDOWN_MS): Promise<void> {
    if (!keyId) return
    const row = await this.one<{ error_count: number }>(
      `SELECT error_count FROM chat_provider_keys WHERE user_id = ?1 AND id = ?2`,
      this.userId, keyId,
    )
    if (!row) return
    const at = Date.now()
    const window = Math.min(
      Math.max(baseCoolingMs, 1_000) * 2 ** Math.min(row.error_count ?? 0, KEY_COOLDOWN_STEPS),
      KEY_COOLDOWN_CAP_MS,
    )
    await this.write(
      `UPDATE chat_provider_keys SET error_count = error_count + 1, last_error = ?2, cooling_until = ?3, updated_at = ?4
         WHERE user_id = ?1 AND id = ?5`,
      message.slice(0, 300), at + window, at, keyId,
    )
  }

  /**
   * A key that just answered is a key that works.
   *
   * The failure count and the cooldown are cleared together: keeping the count would make the next
   * unrelated slip double a window the reader had already recovered from. `model` clears that model's own
   * narrower cooldown in the same pass, because both facts were proved by the same answer. A manual
   * reset names no model, so every narrower cooldown the key earned goes with it.
   */
  async clearProviderKeyFailure(keyId: string, providerId?: string, model?: string): Promise<void> {
    if (!keyId) return
    await this.write(
      `UPDATE chat_provider_keys SET error_count = 0, last_error = NULL, cooling_until = NULL
         WHERE user_id = ?1 AND id = ?2 AND (error_count > 0 OR cooling_until IS NOT NULL)`,
      keyId,
    )
    if (providerId && model) {
      await this.write(
        `DELETE FROM chat_provider_key_model_cooldowns
          WHERE user_id = ?1 AND provider_id = ?2 AND key_id = ?3 AND model = ?4`,
        providerId, keyId, model,
      )
    } else if (providerId) {
      await this.write(
        `DELETE FROM chat_provider_key_model_cooldowns
          WHERE user_id = ?1 AND provider_id = ?2 AND key_id = ?3`,
        providerId, keyId,
      )
    }
  }

  /**
   * Records that one key could not serve one model, without touching the key's own health.
   *
   * Written by the failures that name the request rather than the credential — a model this key has no
   * access to. Cooling the whole key for it would take a working credential out of every other turn, which
   * is exactly the confusion multi-key rings exist to avoid.
   */
  async recordKeyModelCooldown(keyId: string, providerId: string, model: string, coolingMs: number): Promise<void> {
    const until = Date.now() + Math.max(coolingMs, 1_000)
    await this.write(
      `INSERT INTO chat_provider_key_model_cooldowns (user_id, provider_id, key_id, model, cooling_until)
       VALUES (?1, ?2, ?3, ?4, ?5)
       ON CONFLICT(user_id, provider_id, key_id, model) DO UPDATE SET cooling_until = excluded.cooling_until`,
      providerId, keyId, model, until,
    )
  }

  /** Replaces this key's last probe result: one row per key, because a history would be a log nobody reads. */
  async recordKeyProbe(
    providerId: string,
    probe: { keyId: string, outcome: AssistantKeyProbeOutcome, reason: AssistantKeyProbeReason | null, latencyMs: number | null },
  ): Promise<AssistantKeyProbe> {
    const at = Date.now()
    await this.write(
      `INSERT INTO chat_provider_key_probes (user_id, provider_id, key_id, outcome, reason, latency_ms, probed_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
       ON CONFLICT(user_id, provider_id, key_id) DO UPDATE SET
         outcome = excluded.outcome, reason = excluded.reason,
         latency_ms = excluded.latency_ms, probed_at = excluded.probed_at`,
      providerId, probe.keyId, probe.outcome, probe.reason, probe.latencyMs, at,
    )
    return { ...probe, probedAt: at }
  }

  /** What the last probe concluded about each of this provider's keys, keyed by the empty string for its own. */
  async listKeyProbes(providerId: string): Promise<AssistantKeyProbe[]> {
    const rows = await this.rows<{ key_id: string, outcome: string, reason: string | null, latency_ms: number | null, probed_at: number }>(
      `SELECT key_id, outcome, reason, latency_ms, probed_at FROM chat_provider_key_probes
        WHERE user_id = ?1 AND provider_id = ?2`,
      this.userId, providerId,
    )
    return rows.map((row) => ({
      keyId: row.key_id,
      outcome: row.outcome as AssistantKeyProbeOutcome,
      reason: (row.reason as AssistantKeyProbeReason | null) ?? null,
      latencyMs: row.latency_ms,
      probedAt: row.probed_at,
    }))
  }

  /**
   * Decrypts one stored key for the reader who asked to see it.
   *
   * Every other door hands out four characters. This is the only one that returns the plaintext, and it
   * writes an activity line before it does: a credential that can be read is a credential whose readings
   * are worth counting. `keyId` `''` is the provider's own key, the same way every surface names it.
   */
  async revealProviderKey(
    providerId: string, keyId: string,
    context: { sessionId?: string, ip?: string, userAgent?: string } = {},
  ): Promise<{ key: string, keyHint: string } | null> {
    const record = await this.providerRecord(providerId)
    if (!record) return null
    const row = keyId
      ? await this.one<ProviderKeyRow>(
        `SELECT ${PROVIDER_KEY_COLUMNS} FROM chat_provider_keys
           WHERE user_id = ?1 AND id = ?2 AND provider_id = ?3`,
        this.userId, keyId, providerId,
      )
      : null
    if (keyId && !row?.key_ciphertext) return null
    const ciphertext = keyId ? (row?.key_ciphertext ?? '') : (record.key_ciphertext ?? '')
    if (!ciphertext) return null
    const key = await decryptAssistantKey(this.env, this.userId, ciphertext)
    if (!key) throw unreadableStoredCredential()
    if (!key) return null
    const hint = keyId ? (row?.key_hint ?? '') : (record.key_hint ?? '')
    await this.recordActivity('key.revealed', `${record.label} ····${hint}`)
    // The capped activity feed answers "what happened recently"; the audit table answers "who read a
    // credential", and must not lose that line to the next few hundred ordinary turns.
    await this.recordSecurityAudit('key.revealed', `${record.label} ····${hint}`, context)
    return { key, keyHint: hint }
  }

  /** Security events live in their own table, outside the activity feed's 500-row ceiling. */
  async recordSecurityAudit(
    kind: string, summary: string,
    context: { sessionId?: string, ip?: string, userAgent?: string } = {},
  ): Promise<void> {
    await this.write(
      `INSERT INTO chat_security_audit (id, user_id, kind, summary, session_id, ip, user_agent, created_at)
         VALUES (?2, ?1, ?3, ?4, ?5, ?6, ?7, ?8)`,
      newId(), kind.slice(0, 60), summary.slice(0, 500),
      (context.sessionId ?? '').slice(0, 64), (context.ip ?? '').slice(0, 64),
      (context.userAgent ?? '').slice(0, 200), Date.now(),
    )
  }

  /** The long-retained history behind the settings' security timeline. */
  async listSecurityAudit(limit = 100): Promise<Array<{
    id: string, kind: string, summary: string, sessionId: string, ip: string, userAgent: string, createdAt: number,
  }>> {
    const rows = await this.rows<{
      id: string, kind: string, summary: string, session_id: string, ip: string, user_agent: string, created_at: number,
    }>(
      `SELECT id, kind, summary, session_id, ip, user_agent, created_at FROM chat_security_audit
         WHERE user_id = ?1 ORDER BY created_at DESC LIMIT ?2`,
      this.userId, Math.min(Math.max(Math.trunc(limit), 1), 500),
    )
    return rows.map((row) => ({
      id: row.id, kind: row.kind, summary: row.summary, sessionId: row.session_id,
      ip: row.ip, userAgent: row.user_agent, createdAt: row.created_at,
    }))
  }

  /** One atomic counter per account, scope and fixed window; false means the caller is over its limit. */
  async consumeRateLimit(scope: string, limit: number, windowMs: number): Promise<boolean> {
    const windowStart = Math.floor(Date.now() / windowMs) * windowMs
    await this.write(
      `INSERT INTO chat_rate_limits (user_id, scope, window_start, count) VALUES (?1, ?2, ?3, 1)
         ON CONFLICT(user_id, scope, window_start) DO UPDATE SET count = count + 1`,
      scope, windowStart,
    )
    const row = await this.one<{ count: number }>(
      `SELECT count FROM chat_rate_limits WHERE user_id = ?1 AND scope = ?2 AND window_start = ?3`,
      this.userId, scope, windowStart,
    )
    return (row?.count ?? 0) <= limit
  }

  /** A reveal ticket is single-use, session-bound and short-lived; the plaintext itself is never stored. */
  async issueRevealTicket(
    providerId: string, keyId: string, sessionId: string,
  ): Promise<{ ticket: string, expiresAt: number }> {
    if (!(await this.providerRecord(providerId))) throw new Error('Provider not found')
    if (keyId && !(await this.one<{ id: string }>(
      `SELECT id FROM chat_provider_keys WHERE user_id = ?1 AND id = ?2 AND provider_id = ?3`,
      this.userId, keyId, providerId,
    ))) throw new Error('Key not found')
    const ticket = newId() + newId()
    const expiresAt = Date.now() + REVEAL_TICKET_TTL_MS
    await this.write(
      `INSERT INTO chat_reveal_tickets (id, user_id, provider_id, key_id, session_id, expires_at, created_at)
         VALUES (?2, ?1, ?3, ?4, ?5, ?6, ?7)`,
      ticket, providerId, keyId, sessionId, expiresAt, Date.now(),
    )
    await this.write(`DELETE FROM chat_reveal_tickets WHERE user_id = ?1 AND expires_at < ?2`, Date.now())
    return { ticket, expiresAt }
  }

  /** Atomically redeems a ticket; a second use, an expired one or another session all fail. */
  async redeemRevealTicket(
    ticket: string, providerId: string, keyId: string, sessionId: string,
  ): Promise<boolean> {
    if (!ticket || ticket.length > 64) return false
    const redeemed = await this.write(
      `UPDATE chat_reveal_tickets SET consumed_at = ?2
         WHERE user_id = ?1 AND id = ?3 AND provider_id = ?4 AND key_id = ?5
           AND session_id = ?6 AND consumed_at IS NULL AND expires_at > ?7`,
      Date.now(), ticket, providerId, keyId, sessionId, Date.now(),
    )
    return redeemed > 0
  }

  /**
   * The ring in the order the next turn would walk it, including the keys it would skip.
   *
   * `pickProviderKey` hands out one key and says nothing about the rest, which leaves a reader unable to
   * answer "who goes next, and why is that one resting". This is the same ordering, published: position
   * one is the key a turn takes, and every row carries the reason it sits where it does.
   */
  async keyRingOrder(providerId: string, model?: string): Promise<Array<{
    keyId: string, label: string, keyHint: string, position: number,
    lastUsedAt: number | null, coolingUntil: number | null, cooling: boolean, modelBlocked: boolean,
  }>> {
    const record = await this.providerRecord(providerId)
    if (!record) return []
    const blocked = new Set<string>()
    if (model) {
      const rows = await this.rows<{ key_id: string }>(
        `SELECT key_id FROM chat_provider_key_model_cooldowns
          WHERE user_id = ?1 AND provider_id = ?2 AND model = ?3 AND cooling_until > ?4`,
        this.userId, record.id, model, Date.now(),
      )
      for (const row of rows) blocked.add(row.key_id)
    }
    const entries: Array<{
      keyId: string, label: string, keyHint: string, lastUsedAt: number | null,
      coolingUntil: number | null, cooling: boolean, modelBlocked: boolean, order: number,
    }> = []
    if (record.key_ciphertext) {
      entries.push({
        keyId: '', label: record.label, keyHint: record.key_hint ?? '',
        lastUsedAt: record.key_last_used_at ?? null, coolingUntil: null,
        cooling: blocked.has(''), modelBlocked: blocked.has(''), order: -1,
      })
    }
    const extras = await this.rows<ProviderKeyRow>(
      `SELECT ${PROVIDER_KEY_COLUMNS} FROM chat_provider_keys
        WHERE user_id = ?1 AND provider_id = ?2 AND enabled = 1 ORDER BY created_at`,
      this.userId, record.id,
    )
    for (const row of extras) {
      if (!row.key_ciphertext) continue
      const coolingUntil = row.cooling_until ?? null
      entries.push({
        keyId: row.id, label: row.label, keyHint: row.key_hint ?? '',
        lastUsedAt: row.last_used_at ?? null, coolingUntil,
        cooling: (coolingUntil ?? 0) > Date.now() || blocked.has(row.id),
        modelBlocked: blocked.has(row.id), order: row.created_at,
      })
    }
    entries.sort((left, right) => {
      const resting = Number(left.cooling) - Number(right.cooling)
      if (resting !== 0) return resting
      if (record.sticky) return left.order - right.order
      return ((left.lastUsedAt ?? 0) - (right.lastUsedAt ?? 0)) || (left.order - right.order)
    })
    return entries.map((entry, index) => ({
      keyId: entry.keyId,
      label: entry.label,
      keyHint: entry.keyHint,
      position: index + 1,
      lastUsedAt: entry.lastUsedAt,
      coolingUntil: entry.coolingUntil,
      cooling: entry.cooling,
      modelBlocked: entry.modelBlocked,
    }))
  }
}
