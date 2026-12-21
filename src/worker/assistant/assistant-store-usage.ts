
import { activePricePeriod, parsePricePeriods } from '@shared/price-periods'
import type { UsageFilter, UsageCounters } from '@shared/assistant'
import { EMPTY_USAGE } from '@shared/assistant'
import { newId } from '../lib/id'
import { USAGE_COLUMNS } from './assistant-store-constants'
import { parseJson } from './assistant-store-core'
import { startOfDayMillis, usageDay, usageStreaks } from './assistant-store-maintenance'
import type { ActivityRow } from './assistant-store-provider-rows'
import type { UsageSeriesRow } from './assistant-store-task-contracts'
import { AssistantStoreWorkspaces } from './assistant-store-workspaces'
export abstract class AssistantStoreUsage extends AssistantStoreWorkspaces {

  /** The day the usage counters are keyed by: `YYYY-MM-DD` where the reader lives. */
  async currentUsageDay(at = new Date()): Promise<string> {
    return usageDay(at, await this.usageZone())
  }

  async usageZone(): Promise<string> {
    this.zoneRequested ??= this.getSettings().then((settings) => settings.timezone)
    return await this.zoneRequested
  }

  /**
   * Adds to the day's counters.
   *
   * The record the caller holds is camelCase, the column it lands in is not, so the name is looked up
   * rather than written into the SQL: an unmapped key is dropped instead of becoming a column reference
   * that fails the statement — and a failing statement here would mark a finished answer as an error.
   *
   * `chargeDay` false is for the one counter a caller has already spent in its own statement: the daily
   * ceiling is enforced where the day's `requests` moves (`reserveRequests`), and charging it twice would
   * read back double.
   */
  async incrementUsage(
    counters: Partial<UsageCounters>,
    day?: string,
    modelLabel = '',
    keyRef?: { providerId: string, providerLabel: string, keyId?: string, keyLabel?: string },
    chargeDay = true,
    at = new Date(),
  ): Promise<void> {
    const today = day ?? await this.currentUsageDay()
    await this.write(`INSERT INTO chat_usage_daily (user_id, day) VALUES (?1, ?2) ON CONFLICT(user_id, day) DO NOTHING`, today)
    // The model row is opened before the counters are applied so the two are written the same way, and
    // only when a label was given: a scheduled embedding or a failed call belongs to the day's totals
    // without belonging to any model's.
    //
    // `model_id` is resolved from the label here rather than passed in, because the caller that holds the
    // model (the runner) files only the label. Resolving at write time captures the id while the label is
    // still the model's current one, so a later rename cannot detach this row; it is set only when exactly
    // one of the account's models carries that label, so a reused or already-renamed-away label leaves it
    // NULL and the read path falls back to matching by label rather than guessing an attribution.
    if (modelLabel) {
      await this.write(
        `INSERT INTO chat_usage_daily_model (user_id, day, model_label, model_id)
         VALUES (?1, ?2, ?3, CASE WHEN (
             SELECT COUNT(*) FROM chat_models m WHERE m.user_id = ?1 AND m.label = ?3
           ) = 1 THEN (
             SELECT m.id FROM chat_models m WHERE m.user_id = ?1 AND m.label = ?3
           ) ELSE NULL END)
         ON CONFLICT(user_id, day, model_label) DO NOTHING`,
        today, modelLabel.slice(0, 120),
      )
    }
    // A third row records which provider and key answered, so a reader rotating keys can see what each
    // one spent. It is opened only when a provider is known: a failed call that never resolved a model
    // has no key to charge.
    if (keyRef?.providerId) {
      await this.write(
        `INSERT INTO chat_usage_daily_key (user_id, day, model_label, provider_id, provider_label, key_id, key_label)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(user_id, day, model_label, provider_id, key_id) DO NOTHING`,
        today, modelLabel.slice(0, 120), keyRef.providerId.slice(0, 60), keyRef.providerLabel.slice(0, 120),
        (keyRef.keyId ?? '').slice(0, 60), (keyRef.keyLabel ?? '').slice(0, 120),
      )
    }
    const periodTokens = {
      input: Math.max(0, Math.round(counters.inputTokens ?? 0)),
      output: Math.max(0, Math.round(counters.outputTokens ?? 0)),
      cached: Math.max(0, Math.round(counters.cachedInputTokens ?? 0)),
    }
    if (modelLabel && (periodTokens.input || periodTokens.output || periodTokens.cached)) {
      // One model per label is the same condition the model row uses to claim an id. A label shared by
      // two rows has no single price schedule, so its tokens stay at the base rate instead of being
      // billed against whichever row happened to come back first.
      const priced = await this.db.prepare(
        `SELECT CASE WHEN COUNT(*) = 1 THEN MAX(id) END AS id,
                CASE WHEN COUNT(*) = 1 THEN MAX(price_periods) END AS periods
           FROM chat_models WHERE user_id = ?1 AND label = ?2`,
      ).bind(this.userId, modelLabel.slice(0, 120)).first<{ id: string | null, periods: string | null }>()
      const period = activePricePeriod(parsePricePeriods(parseJson(priced?.periods)), at, await this.usageZone())
      if (period && (period.inputPrice !== null || period.outputPrice !== null)) {
        const providerId = (keyRef?.providerId ?? '').slice(0, 60)
        const keyId = (keyRef?.keyId ?? '').slice(0, 60)
        await this.write(
          `INSERT INTO chat_usage_daily_period
             (user_id, day, model_label, model_id, period_id, provider_id, key_id)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
           ON CONFLICT(user_id, day, model_label, period_id, provider_id, key_id) DO NOTHING`,
          today, modelLabel.slice(0, 120), priced?.id ?? null, period.id, providerId, keyId,
        )
        await this.db.prepare(
          `UPDATE chat_usage_daily_period
              SET input_tokens = input_tokens + ?7, output_tokens = output_tokens + ?8,
                  cached_input_tokens = cached_input_tokens + ?9
            WHERE user_id = ?1 AND day = ?2 AND model_label = ?3 AND period_id = ?4
              AND provider_id = ?5 AND key_id = ?6`,
        ).bind(this.userId, today, modelLabel.slice(0, 120), period.id, providerId, keyId, periodTokens.input, periodTokens.output, periodTokens.cached).run()
      }
    }
    const targets: Array<{ table: string, guard: string, extra: unknown[] }> = []
    if (chargeDay) targets.push({ table: 'chat_usage_daily', guard: 'user_id = ?1 AND day = ?2', extra: [] })
    if (modelLabel) {
      targets.push({
        table: 'chat_usage_daily_model',
        guard: 'user_id = ?1 AND day = ?2 AND model_label = ?3',
        extra: [modelLabel.slice(0, 120)],
      })
    }
    if (keyRef?.providerId) {
      targets.push({
        table: 'chat_usage_daily_key',
        guard: 'user_id = ?1 AND day = ?2 AND model_label = ?3 AND provider_id = ?4 AND key_id = ?5',
        extra: [modelLabel.slice(0, 120), keyRef.providerId.slice(0, 60), (keyRef.keyId ?? '').slice(0, 60)],
      })
    }
    for (const { table, guard, extra } of targets) {
      const sets: string[] = []
      const binds: unknown[] = [this.userId, today, ...extra]
      for (const [key, amount] of Object.entries(counters) as [keyof UsageCounters, number][]) {
        const column = USAGE_COLUMNS[key]
        if (!column || !amount) continue
        binds.push(Math.round(amount))
        sets.push(`${column} = ${column} + ?${binds.length}`)
      }
      if (!sets.length) continue
      await this.db.prepare(`UPDATE ${table} SET ${sets.join(', ')} WHERE ${guard}`)
        .bind(...binds).run()
    }
  }

  /**
   * Spends `count` of the reader's daily requests, and answers whether the ceiling had room for them.
   *
   * Reading the day's total and then writing it is what let two turns both pass: each saw one request left
   * and both charged it, so `maxRequestsPerDay` was a number the reader could not count on. Here the guard
   * is part of the UPDATE, so the database judges it against the row at the moment the write lands, and
   * the answer is whether the row moved — false spends nothing anywhere.
   *
   * The per-model and per-key breakdowns follow a charge that succeeded rather than leading it. A turn
   * that was refused never reached a model, so it belongs in no model's count; a day's counters are the
   * number the ceiling is judged against, so they are the one statement that has to be right on time.
   */
  async reserveRequests(
    count: number,
    maxPerDay: number,
    modelLabel = '',
    keyRef?: { providerId: string, providerLabel: string, keyId?: string, keyLabel?: string },
  ): Promise<boolean> {
    const request = Math.max(0, Math.round(count))
    const today = await this.currentUsageDay()
    // The day has to have a row before a guard can be read off it; opening it charges nothing.
    await this.write(`INSERT INTO chat_usage_daily (user_id, day) VALUES (?1, ?2) ON CONFLICT(user_id, day) DO NOTHING`, today)
    const charged = await this.db.prepare(
      `UPDATE chat_usage_daily SET requests = requests + ?3
        WHERE user_id = ?1 AND day = ?2 AND requests + ?3 <= ?4`,
    ).bind(this.userId, today, request, Math.max(0, Math.round(maxPerDay))).run()
    if ((charged.meta?.changes ?? 0) <= 0) return false
    await this.incrementUsage({ requests: request }, today, modelLabel, keyRef, false)
    return true
  }

  /**
   * Heal the per-model dimension for usage written before it existed.
   *
   * The by-model rows arrived after readers already had history, so everything recorded before that lives
   * only in the plain day counters — a day's tokens are there and its model is not, which reads as a chart
   * of zeros. The message rows are the truth those counters were computed from, so a missing (day, model)
   * pair is rebuilt from them once: `INSERT OR IGNORE` makes a second pass a no-op rather than a second
   * charge, and a day that already has a row for that model keeps the live counters.
   *
   * Only days before today are healed. Today's row can be half-written while this runs — a turn inserts
   * the day and its model row before the counters are applied — and mixing that live row with a
   * message-derived one would count the same turn twice.
   *
   * What is rebuilt is what the messages can prove: `requests` counts assistant turns rather than the
   * reserve() calls a multi-step turn makes, and tool calls are read from the tools each turn stored. A
   * turn that failed before resolving a model has no model to be filed under and stays in the day's
   * totals alone, which is the honest reading: it belonged to no model.
   */
  async backfillModelUsage(today = usageDay()): Promise<number> {
    const result = await this.db.prepare(
      `INSERT OR IGNORE INTO chat_usage_daily_model
         (user_id, day, model_label, requests, input_tokens, output_tokens, cached_input_tokens, tool_calls, errors)
       SELECT m.user_id, m.day, m.model_label, COUNT(*),
              COALESCE(SUM(m.input_tokens), 0), COALESCE(SUM(m.output_tokens), 0),
              COALESCE(SUM(m.cached_input_tokens), 0),
              COALESCE(SUM(CASE WHEN json_valid(m.tools) THEN json_array_length(m.tools) ELSE 0 END), 0),
              COALESCE(SUM(CASE WHEN m.status = 'error' THEN 1 ELSE 0 END), 0)
         FROM (
           SELECT user_id, model_label, input_tokens, output_tokens, cached_input_tokens, tools, status,
                  strftime('%Y-%m-%d', created_at / 1000, 'unixepoch') AS day
             FROM chat_messages
            WHERE user_id = ?1 AND role = 'assistant' AND model_label <> ''
         ) m
         JOIN chat_usage_daily d ON d.user_id = m.user_id AND d.day = m.day
        WHERE d.day < ?2
        GROUP BY m.user_id, m.day, m.model_label`,
    ).bind(this.userId, today).run()
    return result.meta?.changes ?? 0
  }

  /**
   * The per-provider-and-key rows between two days, most used first.
   *
   * One row per (model, provider, key), so a key that ran two models is summed here rather than losing
   * one of them. Rows written before the key dimension existed are absent, which is the honest reading:
   * their key was never recorded.
   */
  async keyUsageRange(from: string, to: string): Promise<Array<{
    providerId: string
    providerLabel: string
    keyId: string
    keyLabel: string
    modelLabel: string
  } & UsageCounters>> {
    const { results } = await this.db.prepare(
      `SELECT provider_id, provider_label, key_id, key_label, model_label,
              SUM(requests) AS requests, SUM(input_tokens) AS input_tokens,
              SUM(output_tokens) AS output_tokens, SUM(cached_input_tokens) AS cached_input_tokens,
              SUM(tool_calls) AS tool_calls, SUM(errors) AS errors
         FROM chat_usage_daily_key
        WHERE user_id = ?1 AND day >= ?2 AND day <= ?3
        GROUP BY provider_id, provider_label, key_id, key_label, model_label
        ORDER BY (SUM(input_tokens) + SUM(output_tokens)) DESC, provider_label ASC`,
    ).bind(this.userId, from, to).all<Record<string, number | string>>()
    return (results ?? []).map((row) => ({
      providerId: String(row.provider_id ?? ''),
      providerLabel: String(row.provider_label ?? ''),
      keyId: String(row.key_id ?? ''),
      keyLabel: String(row.key_label ?? ''),
      modelLabel: String(row.model_label ?? ''),
      requests: Number(row.requests ?? 0),
      inputTokens: Number(row.input_tokens ?? 0),
      outputTokens: Number(row.output_tokens ?? 0),
      cachedInputTokens: Number(row.cached_input_tokens ?? 0),
      toolCalls: Number(row.tool_calls ?? 0),
      scheduledRuns: 0,
      embeddings: 0,
      errors: Number(row.errors ?? 0),
    }))
  }

  /** The per-model rows between two days, most used first. */
  async modelUsageRange(from: string, to: string): Promise<Array<{ modelLabel: string, modelId: string } & UsageCounters>> {
    const { results } = await this.db.prepare(
      `SELECT model_label, MAX(model_id) AS model_id, SUM(requests) AS requests, SUM(input_tokens) AS input_tokens,
              SUM(output_tokens) AS output_tokens, SUM(cached_input_tokens) AS cached_input_tokens,
              SUM(tool_calls) AS tool_calls, SUM(errors) AS errors
         FROM chat_usage_daily_model
        WHERE user_id = ?1 AND day >= ?2 AND day <= ?3
        GROUP BY model_label
        ORDER BY (SUM(input_tokens) + SUM(output_tokens)) DESC, model_label ASC`,
    ).bind(this.userId, from, to).all<Record<string, number | string>>()
    return (results ?? []).map((row) => ({
      modelLabel: String(row.model_label ?? ''),
      modelId: String(row.model_id ?? ''),
      requests: Number(row.requests ?? 0),
      inputTokens: Number(row.input_tokens ?? 0),
      outputTokens: Number(row.output_tokens ?? 0),
      cachedInputTokens: Number(row.cached_input_tokens ?? 0),
      toolCalls: Number(row.tool_calls ?? 0),
      scheduledRuns: 0,
      embeddings: 0,
      errors: Number(row.errors ?? 0),
    }))
  }

  /**
   * Tokens filed under a pricing window, one row per day, model, window and key.
   *
   * The daily totals already carry these tokens; this is the split that says which rate they were under.
   * A day with no row for a model's tokens is not missing data — it is the base-rate remainder.
   */
  async periodUsageRange(from: string, to: string): Promise<Array<{
    day: string
    modelLabel: string
    modelId: string | null
    periodId: string
    providerId: string
    keyId: string
    inputTokens: number
    outputTokens: number
    cachedInputTokens: number
  }>> {
    const { results } = await this.db.prepare(
      `SELECT day, model_label, MAX(model_id) AS model_id, period_id, provider_id, key_id,
              SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens,
              SUM(cached_input_tokens) AS cached_input_tokens
         FROM chat_usage_daily_period
        WHERE user_id = ?1 AND day >= ?2 AND day <= ?3
        GROUP BY day, model_label, period_id, provider_id, key_id
        ORDER BY day ASC, model_label ASC`,
    ).bind(this.userId, from, to).all<Record<string, number | string | null>>()
    return (results ?? []).map((row) => ({
      day: String(row.day ?? ''),
      modelLabel: String(row.model_label ?? ''),
      modelId: typeof row.model_id === 'string' ? row.model_id : null,
      periodId: String(row.period_id ?? ''),
      providerId: String(row.provider_id ?? ''),
      keyId: String(row.key_id ?? ''),
      inputTokens: Number(row.input_tokens ?? 0),
      outputTokens: Number(row.output_tokens ?? 0),
      cachedInputTokens: Number(row.cached_input_tokens ?? 0),
    }))
  }

  /** The `AND` suffix a stats filter adds to a dimension-table query, binding its values as it goes. */
  dimensionWhere(filter: UsageFilter, binds: unknown[]): string {
    const clauses: string[] = []
    if (filter.model) {
      binds.push(filter.model)
      clauses.push(`model_label = ?${binds.length}`)
    }
    if (filter.providerId) {
      binds.push(filter.providerId)
      clauses.push(`provider_id = ?${binds.length}`)
    }
    if (filter.keyId !== undefined) {
      binds.push(filter.keyId)
      clauses.push(`key_id = ?${binds.length}`)
    }
    return clauses.length ? ` AND ${clauses.join(' AND ')}` : ''
  }

  /** Whether a filter can be answered from the model dimension alone: no provider or key was named. */
  modelDimensionOnly(filter: UsageFilter): boolean {
    return !filter.providerId && filter.keyId === undefined
  }

  /** The counters one dimension-table aggregate holds, read the same way whichever dimension answered. */
  dimensionCounters(row: Record<string, number | string | null> | null | undefined): UsageCounters {
    if (!row) return { ...EMPTY_USAGE }
    return {
      requests: Number(row.requests ?? 0),
      inputTokens: Number(row.input_tokens ?? 0),
      outputTokens: Number(row.output_tokens ?? 0),
      cachedInputTokens: Number(row.cached_input_tokens ?? 0),
      toolCalls: Number(row.tool_calls ?? 0),
      scheduledRuns: 0,
      embeddings: 0,
      errors: Number(row.errors ?? 0),
    }
  }

  /** Day rows from either dimension table, as the API's own counters. */
  dimensionDays(rows: Array<Record<string, number | string>> | null | undefined): Array<{ day: string } & UsageCounters> {
    return (rows ?? []).map((row) => ({ day: String(row.day ?? ''), ...this.dimensionCounters(row) }))
  }

  /** Per-model rows from either dimension table, most-used labels kept by the caller's own ordering. */
  dimensionModels(rows: Array<Record<string, number | string>> | null | undefined): Array<{ modelLabel: string, modelId: string } & UsageCounters> {
    return (rows ?? []).map((row) => ({ modelLabel: String(row.model_label ?? ''), modelId: String(row.model_id ?? ''), ...this.dimensionCounters(row) }))
  }

  /** One day-and-model slice of the usage series, whichever dimension table answered it. */
  dimensionSeries(rows: Array<Record<string, number | string>> | null | undefined, keyed: boolean): UsageSeriesRow[] {
    return (rows ?? []).map((row) => ({
      day: String(row.day ?? ''),
      modelLabel: String(row.model_label ?? ''),
      modelId: String(row.model_id ?? ''),
      providerId: keyed ? String(row.provider_id ?? '') : '',
      providerLabel: keyed ? String(row.provider_label ?? '') : '',
      keyId: keyed ? String(row.key_id ?? '') : '',
      keyLabel: keyed ? String(row.key_label ?? '') : '',
      ...this.dimensionCounters(row),
    }))
  }

  /**
   * The day totals for one slice of the key dimension.
   *
   * Read from `chat_usage_daily_key` rather than the plain day table because only that table knows which
   * model or key a token came from. Rows written before the dimension existed are absent, so a filtered
   * view starts from the day it was added — the unfiltered view stays the whole history.
   */
  async usageRangeIn(from: string, to: string, filter: UsageFilter): Promise<UsageCounters> {
    // A model-only filter is answered from the model dimension: it holds every labelled call, including
    // the history `backfillModelUsage` rebuilt, while the key table only starts on the day a key was
    // recorded. A provider or key filter still reads the key table, because only it knows who paid.
    if (this.modelDimensionOnly(filter)) {
      const binds: unknown[] = [this.userId, from, to]
      const where = filter.model ? ' AND model_label = ?4' : ''
      if (filter.model) binds.push(filter.model)
      return this.dimensionCounters(await this.one<Record<string, number | null>>(
        `SELECT COALESCE(SUM(requests),0) AS requests, COALESCE(SUM(input_tokens),0) AS input_tokens,
                COALESCE(SUM(output_tokens),0) AS output_tokens, COALESCE(SUM(cached_input_tokens),0) AS cached_input_tokens,
                COALESCE(SUM(tool_calls),0) AS tool_calls,
                COALESCE(SUM(errors),0) AS errors
           FROM chat_usage_daily_model WHERE user_id = ?1 AND day >= ?2 AND day <= ?3${where}`,
        ...binds,
      ))
    }
    const binds: unknown[] = [this.userId, from, to]
    const where = this.dimensionWhere(filter, binds)
    return this.dimensionCounters(await this.one<Record<string, number | null>>(
      `SELECT COALESCE(SUM(requests),0) AS requests, COALESCE(SUM(input_tokens),0) AS input_tokens,
              COALESCE(SUM(output_tokens),0) AS output_tokens, COALESCE(SUM(cached_input_tokens),0) AS cached_input_tokens,
              COALESCE(SUM(tool_calls),0) AS tool_calls,
              COALESCE(SUM(errors),0) AS errors
         FROM chat_usage_daily_key WHERE user_id = ?1 AND day >= ?2 AND day <= ?3${where}`,
      ...binds,
    ))
  }

  /** The day rows for one slice of either dimension, for the trend and the heat map. */
  async usageDaysIn(from: string, to: string, filter: UsageFilter): Promise<Array<{ day: string } & UsageCounters>> {
    if (this.modelDimensionOnly(filter)) {
      const binds: unknown[] = [this.userId, from, to]
      const where = filter.model ? ' AND model_label = ?4' : ''
      if (filter.model) binds.push(filter.model)
      const { results } = await this.db.prepare(
        `SELECT day, SUM(requests) AS requests, SUM(input_tokens) AS input_tokens,
                SUM(output_tokens) AS output_tokens, SUM(cached_input_tokens) AS cached_input_tokens,
                SUM(tool_calls) AS tool_calls, SUM(errors) AS errors
           FROM chat_usage_daily_model WHERE user_id = ?1 AND day >= ?2 AND day <= ?3${where}
          GROUP BY day ORDER BY day ASC`,
      ).bind(...binds).all<Record<string, number | string>>()
      return this.dimensionDays(results)
    }
    const binds: unknown[] = [this.userId, from, to]
    const where = this.dimensionWhere(filter, binds)
    const { results } = await this.db.prepare(
      `SELECT day, SUM(requests) AS requests, SUM(input_tokens) AS input_tokens,
              SUM(output_tokens) AS output_tokens, SUM(cached_input_tokens) AS cached_input_tokens,
              SUM(tool_calls) AS tool_calls, SUM(errors) AS errors
         FROM chat_usage_daily_key WHERE user_id = ?1 AND day >= ?2 AND day <= ?3${where}
        GROUP BY day ORDER BY day ASC`,
    ).bind(...binds).all<Record<string, number | string>>()
    return this.dimensionDays(results)
  }

  /** The per-model rows for one slice of either dimension, most used first. */
  async modelUsageRangeIn(from: string, to: string, filter: UsageFilter): Promise<Array<{ modelLabel: string, modelId: string } & UsageCounters>> {
    if (this.modelDimensionOnly(filter)) {
      const binds: unknown[] = [this.userId, from, to]
      const where = filter.model ? ' AND model_label = ?4' : ''
      if (filter.model) binds.push(filter.model)
      const { results } = await this.db.prepare(
        `SELECT model_label, MAX(model_id) AS model_id, SUM(requests) AS requests, SUM(input_tokens) AS input_tokens,
                SUM(output_tokens) AS output_tokens, SUM(cached_input_tokens) AS cached_input_tokens,
                SUM(tool_calls) AS tool_calls, SUM(errors) AS errors
           FROM chat_usage_daily_model WHERE user_id = ?1 AND day >= ?2 AND day <= ?3${where}
          GROUP BY model_label
          ORDER BY (SUM(input_tokens) + SUM(output_tokens)) DESC, model_label ASC`,
      ).bind(...binds).all<Record<string, number | string>>()
      return this.dimensionModels(results)
    }
    const binds: unknown[] = [this.userId, from, to]
    const where = this.dimensionWhere(filter, binds)
    const { results } = await this.db.prepare(
      `SELECT model_label, SUM(requests) AS requests, SUM(input_tokens) AS input_tokens,
              SUM(output_tokens) AS output_tokens, SUM(cached_input_tokens) AS cached_input_tokens,
              SUM(tool_calls) AS tool_calls, SUM(errors) AS errors
         FROM chat_usage_daily_key WHERE user_id = ?1 AND day >= ?2 AND day <= ?3${where}
        GROUP BY model_label
        ORDER BY (SUM(input_tokens) + SUM(output_tokens)) DESC, model_label ASC`,
    ).bind(...binds).all<Record<string, number | string>>()
    return this.dimensionModels(results)
  }

  /**
   * The window broken down by day *and* by what paid for it.
   *
   * The charts need the same rows read two ways — a bar per day grouped by model, or the same bars grouped
   * by key — and the per-model cards need them a third time, per model across days. The key dimension is
   * asked when a provider or key is named, because only it knows who paid.
   *
   * A model filter is answered from the model dimension instead: it holds every labelled call, including
   * the history `backfillModelUsage` rebuilt, while asking the key table would drop every rebuilt day for
   * having no key to name. The unfiltered chart reads both and adds the rebuilt days the key table has
   * never heard of, so history does not draw as a gap.
   */
  async usageSeries(from: string, to: string, filter: UsageFilter): Promise<UsageSeriesRow[]> {
    const keyed = Boolean(filter.providerId) || filter.keyId !== undefined
    if (!keyed && filter.model) return this.dimensionSeries(await this.keylessSeries(from, to, filter.model), false)
    const keyedRows = await this.keyedSeries(from, to, filter)
    if (keyed) return keyedRows
    const rebuilt = await this.keylessSeries(from, to, undefined, true)
    return [...keyedRows, ...this.dimensionSeries(rebuilt, false)]
      .sort((left, right) => left.day.localeCompare(right.day))
  }

  /** The key dimension's rows, filtered the way the caller asked. */
  async keyedSeries(from: string, to: string, filter: UsageFilter): Promise<UsageSeriesRow[]> {
    const binds: unknown[] = [this.userId, from, to]
    const where = this.dimensionWhere(filter, binds)
    const { results } = await this.db.prepare(
      `SELECT day, model_label, provider_id, provider_label, key_id, key_label,
              SUM(requests) AS requests, SUM(input_tokens) AS input_tokens,
              SUM(output_tokens) AS output_tokens, SUM(cached_input_tokens) AS cached_input_tokens,
              SUM(tool_calls) AS tool_calls, SUM(errors) AS errors
         FROM chat_usage_daily_key WHERE user_id = ?1 AND day >= ?2 AND day <= ?3${where}
        GROUP BY day, model_label, provider_id, provider_label, key_id, key_label
        ORDER BY day ASC`,
    ).bind(...binds).all<Record<string, number | string>>()
    return this.dimensionSeries(results, true)
  }

  /**
   * The model dimension's rows for one label or for every label.
   *
   * `rebuiltOnly` keeps the days the key table has no row for: those are the days the backfill healed,
   * and they are exactly what the unfiltered chart would otherwise leave as a gap. It never runs beside a
   * keyed day, so a day with both dimensions is counted by the keyed query alone.
   */
  async keylessSeries(
    from: string,
    to: string,
    modelLabel: string | undefined,
    rebuiltOnly = false,
  ): Promise<Array<Record<string, number | string>>> {
    const binds: unknown[] = [this.userId, from, to]
    const where = modelLabel ? ' AND model_label = ?4' : ''
    if (modelLabel) binds.push(modelLabel)
    const unkeyed = rebuiltOnly
      ? ` AND NOT EXISTS (
           SELECT 1 FROM chat_usage_daily_key k
            WHERE k.user_id = chat_usage_daily_model.user_id AND k.day = chat_usage_daily_model.day
         )`
      : ''
    const { results } = await this.db.prepare(
      `SELECT day, model_label, MAX(model_id) AS model_id, SUM(requests) AS requests, SUM(input_tokens) AS input_tokens,
              SUM(output_tokens) AS output_tokens, SUM(cached_input_tokens) AS cached_input_tokens,
              SUM(tool_calls) AS tool_calls, SUM(errors) AS errors
         FROM chat_usage_daily_model WHERE user_id = ?1 AND day >= ?2 AND day <= ?3${where}${unkeyed}
        GROUP BY day, model_label ORDER BY day ASC`,
    ).bind(...binds).all<Record<string, number | string>>()
    return results ?? []
  }

  /**
   * The account's own numbers, over its whole life rather than a window.
   *
   * The activity map is every day the reader has ever spent anything on and the streaks are runs of those
   * days, so none of this can be answered from a range the reader picked — the panel's range control belongs
   * to the trend below these, not to them. `chat_usage_daily` is the table to ask, because it is the one
   * that holds the whole history rather than only the days the key dimension has existed for.
   */
  async usageOverview(): Promise<{
    totalTokens: number
    peakDay: string | null
    peakTokens: number
    longestTurnMs: number
    currentStreak: number
    longestStreak: number
    activity: Array<{ day: string, tokens: number }>
  }> {
    const [total, peak, longest, rows] = await Promise.all([
      this.one<{ tokens: number | null }>(
        `SELECT COALESCE(SUM(input_tokens + output_tokens), 0) AS tokens FROM chat_usage_daily WHERE user_id = ?1`,
        this.userId,
      ),
      this.one<{ day: string, tokens: number }>(
        `SELECT day, (input_tokens + output_tokens) AS tokens FROM chat_usage_daily
          WHERE user_id = ?1 ORDER BY tokens DESC, day ASC LIMIT 1`,
        this.userId,
      ),
      // Only the assistant's own turns: a reader's message is filed with no duration, and the number this
      // answers is how long a turn took rather than how long the row sat there.
      this.one<{ ms: number | null }>(
        `SELECT MAX(duration_ms) AS ms FROM chat_messages WHERE user_id = ?1 AND role = 'assistant'`,
        this.userId,
      ),
      this.db.prepare(
        `SELECT day, (input_tokens + output_tokens) AS tokens FROM chat_usage_daily
          WHERE user_id = ?1 AND (input_tokens + output_tokens) > 0 ORDER BY day ASC`,
      ).bind(this.userId).all<Record<string, number | string>>(),
    ])
    const activity = (rows.results ?? []).map((row) => ({ day: String(row.day ?? ''), tokens: Number(row.tokens ?? 0) }))
    return {
      totalTokens: Number(total?.tokens ?? 0),
      peakDay: peak?.day ?? null,
      peakTokens: Number(peak?.tokens ?? 0),
      longestTurnMs: Number(longest?.ms ?? 0),
      ...usageStreaks(activity.map((entry) => entry.day), await this.currentUsageDay()),
      activity,
    }
  }

  /** The first day this account has any usage on, so "all" has somewhere to start. */
  async firstUsageDay(): Promise<string | null> {
    const row = await this.one<{ day: string | null }>(
      `SELECT MIN(day) AS day FROM chat_usage_daily WHERE user_id = ?1`,
      this.userId,
    )
    return row?.day ?? null
  }

  /**
   * The conversations that spent the most in a window, by the turns they hold.
   *
   * Counted from the messages rather than from a per-conversation counter, because a message is what
   * actually cost anything and a counter would have to be kept in step with every delete and every
   * restored backup — the rows are the truth, so they are what is read.
   */
  async usageByConversation(from: string, to: string, limit = 8): Promise<Array<{
    id: string
    title: string
    requests: number
    inputTokens: number
    outputTokens: number
    updatedAt: number
  }>> {
    // The window is in the reader's days, and their turns are stored in real milliseconds: bounded at UTC
    // midnight the first hours of the oldest day would fall outside a list that says it covers them.
    const zone = await this.usageZone()
    const { results } = await this.db.prepare(
      `SELECT c.id AS id, c.title AS title, c.updated_at AS updated_at,
              COUNT(m.id) AS requests,
              COALESCE(SUM(m.input_tokens), 0) AS input_tokens,
              COALESCE(SUM(m.output_tokens), 0) AS output_tokens
         FROM chat_messages m
         JOIN chat_conversations c ON c.user_id = m.user_id AND c.id = m.conversation_id
        WHERE m.user_id = ?1 AND m.created_at >= ?2 AND m.created_at < ?3
        GROUP BY c.id, c.title, c.updated_at
        ORDER BY (COALESCE(SUM(m.input_tokens), 0) + COALESCE(SUM(m.output_tokens), 0)) DESC, c.updated_at DESC
        LIMIT ?4`,
    ).bind(this.userId, startOfDayMillis(from, zone), startOfDayMillis(to, zone) + 86_400_000, Math.max(1, Math.min(50, limit)))
      .all<Record<string, number | string>>()
    return (results ?? []).map((row) => ({
      id: String(row.id ?? ''),
      title: String(row.title ?? ''),
      requests: Number(row.requests ?? 0),
      inputTokens: Number(row.input_tokens ?? 0),
      outputTokens: Number(row.output_tokens ?? 0),
      updatedAt: Number(row.updated_at ?? 0),
    }))
  }

  /** Every day in the range that has a number on it, for the trend and the heat map. */
  async usageDays(from: string, to: string): Promise<Array<{ day: string } & UsageCounters>> {
    const { results } = await this.db.prepare(
      `SELECT day, requests, input_tokens, output_tokens, cached_input_tokens, tool_calls, scheduled_runs, embeddings, errors
         FROM chat_usage_daily WHERE user_id = ?1 AND day >= ?2 AND day <= ?3 ORDER BY day ASC`,
    ).bind(this.userId, from, to).all<Record<string, number | string>>()
    return (results ?? []).map((row) => ({
      day: String(row.day ?? ''),
      requests: Number(row.requests ?? 0),
      inputTokens: Number(row.input_tokens ?? 0),
      outputTokens: Number(row.output_tokens ?? 0),
      cachedInputTokens: Number(row.cached_input_tokens ?? 0),
      toolCalls: Number(row.tool_calls ?? 0),
      scheduledRuns: Number(row.scheduled_runs ?? 0),
      embeddings: Number(row.embeddings ?? 0),
      errors: Number(row.errors ?? 0),
    }))
  }

  async usageRange(from: string, to: string): Promise<UsageCounters> {
    const r = await this.one<Record<string, number | null>>(
      `SELECT COALESCE(SUM(requests),0) AS requests, COALESCE(SUM(input_tokens),0) AS input_tokens,
              COALESCE(SUM(output_tokens),0) AS output_tokens, COALESCE(SUM(cached_input_tokens),0) AS cached_input_tokens,
              COALESCE(SUM(tool_calls),0) AS tool_calls,
              COALESCE(SUM(scheduled_runs),0) AS scheduled_runs, COALESCE(SUM(embeddings),0) AS embeddings,
              COALESCE(SUM(errors),0) AS errors
         FROM chat_usage_daily WHERE user_id = ?1 AND day >= ?2 AND day <= ?3`,
      this.userId, from, to,
    )
    if (!r) return { ...EMPTY_USAGE }
    return {
      requests: r.requests ?? 0,
      inputTokens: r.input_tokens ?? 0,
      outputTokens: r.output_tokens ?? 0,
      cachedInputTokens: r.cached_input_tokens ?? 0,
      toolCalls: r.tool_calls ?? 0,
      scheduledRuns: r.scheduled_runs ?? 0,
      embeddings: r.embeddings ?? 0,
      errors: r.errors ?? 0,
    }
  }

  async todayUsage(): Promise<UsageCounters> {
    const day = await this.currentUsageDay()
    return this.usageRange(day, day)
  }

  // ---------------------------------------------------------------- activity

  async recordActivity(type: string, summary: string): Promise<void> {
    await this.write(
      `INSERT INTO chat_activity (id, user_id, type, summary, created_at) VALUES (?2, ?1, ?3, ?4, ?5)`,
      newId(), type.slice(0, 60), summary.slice(0, 500), Date.now(),
    )
    await this.write(
      `DELETE FROM chat_activity WHERE user_id = ?1 AND id NOT IN (
         SELECT id FROM chat_activity WHERE user_id = ?1 ORDER BY created_at DESC LIMIT 500
       )`,
    )
  }

  async listActivity(limit = 100): Promise<ActivityRow[]> {
    return this.rows<ActivityRow>(
      `SELECT id, type, summary, created_at FROM chat_activity WHERE user_id = ?1
        ORDER BY created_at DESC LIMIT ?2`,
      this.userId, limit,
    )
  }

  /**
   * Removes the log line that quoted a memory, when the memory itself is forgotten.
   *
   * The activity list shows what the assistant did and why; a line that survives the thing it names
   * would keep the fact readable after the reader asked to be forgotten.
   */
  async deleteActivityQuoting(type: string, summary: string): Promise<void> {
    await this.write(
      `DELETE FROM chat_activity WHERE user_id = ?1 AND type = ?2 AND summary = ?3`,
      type, summary.slice(0, 500),
    )
  }
}
