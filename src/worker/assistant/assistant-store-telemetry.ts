/** Request log ingestion, cleanup, faceting and key statistics. */
import { LOG_BATCH_DELETE_LIMIT, LOG_MAX_PAGE_SIZE, LOG_MAX_ROWS_LIMIT, LOG_NOTE_MAX_CHARS, LOG_PAGE_SIZE, LOG_QUERY_MAX_CHARS, LOG_RETENTION_MAX_DAYS } from '@shared/assistant'
import type { AssistantKeyStats, AssistantRequestLog, AssistantLogQuery, AssistantLogPage, AssistantLogFacets, AssistantLogPatch, AssistantLogCleanup, AssistantLogCleanupResult, AssistantStatsQuery, AssistantStatsReport, AssistantStatsSummary, AssistantStatsBucket, AssistantStatsBreakdown, AssistantStatsScope, AssistantSettings } from '@shared/assistant'
import { newId } from '../lib/id'
import { REQUEST_LOG_COLUMNS } from './assistant-store-constants'
import { DAY_MS, HOUR_MS, LOG_SORT_COLUMNS, STATS_CACHE_TTL_MS, STATS_GROUP_COLUMNS, statsCache } from './assistant-store-core'
import { toRequestLog } from './assistant-store-provider-rows'
import type { RequestLogRow } from './assistant-store-provider-rows'
import { AssistantStoreProviders } from './assistant-store-providers'
export abstract class AssistantStoreTelemetry extends AssistantStoreProviders {

  /**
   * One line per attempt. A turn that retried writes several, tied together by conversation and attempt.
   *
   * Cleanup runs in the same call: the reader's retention, row ceiling and status condition are applied
   * before the table grows past what they chose, rather than by a timer that may never fire for an account
   * nobody opens. Starred rows are never taken by either rule.
   */
  async recordRequestLog(entry: {
    providerId: string, providerLabel: string, keyId: string, keyLabel: string, keyHint: string,
    modelLabel: string, operation: string, ok: boolean, httpStatus?: number | null,
    errorKind?: string | null, errorMessage?: string | null,
    inputTokens?: number, outputTokens?: number, cachedInputTokens?: number,
    latencyMs?: number | null, requestBody?: string | null,
    conversationId?: string, modelId?: string, attempt?: number,
  }): Promise<string> {
    const id = newId()
    await this.write(
      `INSERT INTO chat_request_logs
         (id, user_id, at, provider_id, provider_label, key_id, key_label, key_hint, model_label,
          operation, ok, http_status, error_kind, error_message, input_tokens, output_tokens,
          cached_input_tokens, latency_ms, request_body, conversation_id, model_id, attempt)
       VALUES (?2, ?1, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18,
               ?19, ?20, ?21, ?22)`,
      id, Date.now(), entry.providerId, entry.providerLabel.slice(0, 120), entry.keyId,
      entry.keyLabel.slice(0, 60), entry.keyHint.slice(0, 8), entry.modelLabel.slice(0, 120),
      entry.operation, entry.ok ? 1 : 0, entry.httpStatus ?? null,
      entry.errorKind ?? null, (entry.errorMessage ?? '').slice(0, 300) || null,
      entry.inputTokens ?? 0, entry.outputTokens ?? 0, entry.cachedInputTokens ?? 0,
      entry.latencyMs ?? null, entry.requestBody ?? null,
      (entry.conversationId ?? '').slice(0, 40), (entry.modelId ?? '').slice(0, 120),
      Math.max(1, Math.trunc(entry.attempt ?? 1)),
    )
    await this.sweepRequestLogs(await this.getSettings())
    // A new attempt invalidates every short-lived aggregate rather than risk a stale count.
    statsCache.clear()
    return id
  }

  /** Applies the standing cleanup rules. Both are best-effort: a failed sweep must not lose the line. */
  async sweepRequestLogs(settings: AssistantSettings): Promise<void> {
    const days = settings.logRetentionDays
    if (days > 0) {
      const clauses = ['user_id = ?1', 'starred = 0', 'at < ?2']
      const binds: unknown[] = [Date.now() - days * 86_400_000]
      if (settings.logCleanupStatus !== 'all') {
        binds.push(settings.logCleanupStatus === 'ok' ? 1 : 0)
        clauses.push(`ok = ?${binds.length + 1}`)
      }
      await this.write(`DELETE FROM chat_request_logs WHERE ${clauses.join(' AND ')}`, ...binds)
    }
    const rows = settings.logMaxRows
    if (rows > 0) {
      const status = settings.logCleanupStatus === 'ok' ? ' AND ok = 1'
        : settings.logCleanupStatus === 'failed' ? ' AND ok = 0' : ''
      // The offset delete sorts the whole table. Most writes leave the table under the ceiling, so ask
      // for the count first and only pay for the sort on the write that actually crosses it.
      const held = (await this.one<{ total: number }>(
        `SELECT COUNT(*) AS total FROM chat_request_logs WHERE user_id = ?1 AND starred = 0${status}`, this.userId,
      ))?.total ?? 0
      if (held > rows) {
        await this.write(
          `DELETE FROM chat_request_logs WHERE user_id = ?1 AND starred = 0${status} AND id IN (
             SELECT id FROM chat_request_logs WHERE user_id = ?1 AND starred = 0${status}
              ORDER BY at DESC LIMIT -1 OFFSET ?2)`,
          rows,
        )
      }
    }
  }

  /** Fills in the tokens an attempt only learns once the provider has finished answering. */
  async finishRequestLog(id: string, usage: {
    inputTokens: number, outputTokens: number, cachedInputTokens?: number, latencyMs?: number | null,
  }): Promise<void> {
    await this.write(
      // `COALESCE` keeps the round-trip the attempt already measured: this call only fills in tokens, and
      // writing null over a known latency is how a log loses the number it exists to show.
      `UPDATE chat_request_logs SET input_tokens = ?2, output_tokens = ?3, cached_input_tokens = ?4,
              latency_ms = COALESCE(?5, latency_ms)
         WHERE user_id = ?1 AND id = ?6`,
      usage.inputTokens, usage.outputTokens, usage.cachedInputTokens ?? 0, usage.latencyMs ?? null, id,
    )
    statsCache.clear()
  }

  /**
   * The WHERE half of every log read, delete and aggregation.
   *
   * Only columns named here can be reached from a query; the values all travel as binds and `instr` gives
   * a literal substring search, so a `%` typed by the reader stays a `%` rather than becoming a wildcard.
   */
  logClauses(filter: AssistantLogQuery): { where: string, binds: unknown[] } {
    const clauses = ['user_id = ?1']
    const binds: unknown[] = []
    const add = (clause: string, value: unknown) => {
      binds.push(value)
      clauses.push(clause.replaceAll('?n', `?${binds.length + 1}`))
    }
    const q = (filter.q ?? '').trim().slice(0, LOG_QUERY_MAX_CHARS).toLowerCase()
    if (q) {
      binds.push(q)
      const p = `?${binds.length + 1}`
      clauses.push(`(instr(lower(provider_label), ${p}) > 0 OR instr(lower(model_label), ${p}) > 0
        OR instr(lower(model_id), ${p}) > 0 OR instr(lower(key_hint), ${p}) > 0
        OR instr(lower(operation), ${p}) > 0 OR instr(lower(COALESCE(error_message, '')), ${p}) > 0
        OR instr(lower(COALESCE(note, '')), ${p}) > 0 OR instr(lower(COALESCE(request_body, '')), ${p}) > 0)`)
    }
    if (filter.providerId) add('provider_id = ?n', filter.providerId)
    if (filter.keyId) add('key_id = ?n', filter.keyId)
    if (filter.model) add('(model_label = ?n OR model_id = ?n)', filter.model)
    if (filter.operation) add('operation = ?n', filter.operation)
    if (filter.errorKind) add('error_kind = ?n', filter.errorKind)
    if (filter.status === 'ok') clauses.push('ok = 1')
    if (filter.status === 'failed') clauses.push('ok = 0')
    if (filter.starred) clauses.push('starred = 1')
    if (filter.from) add('at >= ?n', filter.from)
    if (filter.to) add('at <= ?n', filter.to)
    if (filter.sinceMs && filter.sinceMs > 0) add('at >= ?n', Date.now() - filter.sinceMs)
    if (filter.minLatencyMs) add('latency_ms >= ?n', filter.minLatencyMs)
    if (filter.minInputTokens) add('input_tokens >= ?n', filter.minInputTokens)
    return { where: clauses.join(' AND '), binds }
  }

  /** One page of attempts behind the current filters, newest first, with the total behind the pager. */
  async listRequestLogs(filter: AssistantLogQuery = {}): Promise<AssistantLogPage> {
    const { where, binds } = this.logClauses(filter)
    const pageSize = Math.min(Math.max(Math.trunc(filter.pageSize ?? LOG_PAGE_SIZE), 1), LOG_MAX_PAGE_SIZE)
    const page = Math.max(Math.trunc(filter.page ?? 1), 1)
    const sortColumn = filter.sortBy ? LOG_SORT_COLUMNS[filter.sortBy] : undefined
    const direction = filter.sortDir === 'asc' ? 'ASC' : 'DESC'
    const orderBy = sortColumn && filter.sortDir && filter.sortDir !== 'none'
      ? `${sortColumn} ${direction}, at DESC, id DESC`
      : `at ${filter.order === 'asc' ? 'ASC' : 'DESC'}, id ${filter.order === 'asc' ? 'ASC' : 'DESC'}`
    const rows = await this.rows<RequestLogRow & { total_count?: number }>(
      `SELECT ${REQUEST_LOG_COLUMNS}, COUNT(*) OVER() AS total_count FROM chat_request_logs WHERE ${where}
        ORDER BY ${orderBy} LIMIT ?${binds.length + 2} OFFSET ?${binds.length + 3}`,
      this.userId, ...binds, pageSize, (page - 1) * pageSize,
    )
    // A page past the end has no window row to read the total from, but the pager still needs it.
    const total = rows.length
      ? Number(rows[0]?.total_count ?? 0)
      : (await this.one<{ total: number }>(
        `SELECT COUNT(*) AS total FROM chat_request_logs WHERE ${where}`, this.userId, ...binds,
      ))?.total ?? 0
    return { logs: rows.map(toRequestLog), total, page, pageSize }
  }

  async getRequestLog(id: string): Promise<AssistantRequestLog | null> {
    const row = await this.one<RequestLogRow>(
      `SELECT ${REQUEST_LOG_COLUMNS} FROM chat_request_logs WHERE user_id = ?1 AND id = ?2`,
      this.userId, id,
    )
    return row ? toRequestLog(row) : null
  }

  /** The only two fields a reader may write on an attempt: a note and a bookmark. */
  async patchRequestLog(id: string, patch: AssistantLogPatch): Promise<AssistantRequestLog | null> {
    const fields: string[] = []
    const binds: unknown[] = [id]
    if (patch.note !== undefined) {
      binds.push(patch.note.slice(0, LOG_NOTE_MAX_CHARS))
      fields.push(`note = ?${binds.length + 1}`)
    }
    if (patch.starred !== undefined) {
      binds.push(patch.starred ? 1 : 0)
      fields.push(`starred = ?${binds.length + 1}`)
    }
    if (fields.length) {
      await this.write(
        `UPDATE chat_request_logs SET ${fields.join(', ')} WHERE user_id = ?1 AND id = ?2`,
        ...binds,
      )
    }
    return await this.getRequestLog(id)
  }

  /** Removes one line, a batch of ids, a slice, or the whole log. Returns how many rows went. */
  async deleteRequestLogs(filter: {
    id?: string, ids?: string[], providerId?: string, keyId?: string, all?: boolean,
    /** Starring a row means "keep it"; only a caller that says so may delete one. */
    includeStarred?: boolean,
  }): Promise<number> {
    const keepStarred = filter.includeStarred ? '' : ' AND starred = 0'
    if (filter.id) {
      return await this.write(`DELETE FROM chat_request_logs WHERE user_id = ?1 AND id = ?2${keepStarred}`, filter.id)
    }
    if (filter.ids?.length) {
      const ids = filter.ids.slice(0, LOG_BATCH_DELETE_LIMIT)
      const holes = ids.map((_, index) => `?${index + 2}`).join(', ')
      return await this.write(`DELETE FROM chat_request_logs WHERE user_id = ?1 AND id IN (${holes})${keepStarred}`, ...ids)
    }
    if (filter.all) {
      return await this.write(`DELETE FROM chat_request_logs WHERE user_id = ?1${keepStarred}`)
    }
    if (filter.providerId === undefined && filter.keyId === undefined) {
      throw new Error('A log deletion needs an explicit scope or all.')
    }
    const clauses = ['user_id = ?1']
    const binds: unknown[] = []
    if (filter.providerId !== undefined) {
      binds.push(filter.providerId)
      clauses.push(`provider_id = ?${binds.length + 1}`)
    }
    if (filter.keyId !== undefined) {
      binds.push(filter.keyId)
      clauses.push(`key_id = ?${binds.length + 1}`)
    }
    return await this.write(`DELETE FROM chat_request_logs WHERE ${clauses.join(' AND ')}${keepStarred}`, ...binds)
  }

  /**
   * A cleanup limited by the reader's current filters, by age, by how many rows to keep, or any mix.
   *
   * At least one of age or row count is required: a cleanup with neither would mean "delete everything
   * matching", which is what the separate clear action is for. Starred rows are kept, and `dryRun`
   * answers how many would go so the dialog can say the number before anything is removed.
   */
  async cleanupRequestLogs(options: AssistantLogCleanup & AssistantLogQuery): Promise<AssistantLogCleanupResult> {
    const days = Math.min(Math.max(Math.trunc(options.days ?? 0), 0), LOG_RETENTION_MAX_DAYS)
    const rows = Math.min(Math.max(Math.trunc(options.rows ?? 0), 0), LOG_MAX_ROWS_LIMIT)
    const cutoff = typeof options.cutoff === 'number' && Number.isFinite(options.cutoff)
      ? Math.trunc(options.cutoff) : Date.now()
    if (days <= 0 && rows <= 0) return { matched: 0, deleted: 0, cutoff }
    const { where, binds } = this.logClauses(options)
    const clauses = [where, 'starred = 0']
    const ors: string[] = []
    if (days > 0) {
      binds.push(cutoff - days * DAY_MS)
      ors.push(`at < ?${binds.length + 1}`)
    }
    if (rows > 0) {
      binds.push(rows)
      // "Keep N" ranks the rows the reader is looking at, not the whole account behind their back.
      ors.push(`id IN (SELECT id FROM chat_request_logs WHERE ${where} AND starred = 0
        ORDER BY at DESC LIMIT -1 OFFSET ?${binds.length + 1})`)
    }
    clauses.push(`(${ors.join(' OR ')})`)
    const filter = clauses.join(' AND ')
    const matched = (await this.one<{ total: number }>(
      `SELECT COUNT(*) AS total FROM chat_request_logs WHERE ${filter}`, this.userId, ...binds,
    ))?.total ?? 0
    if (options.dryRun) return { matched, deleted: 0, cutoff }
    return { matched, deleted: await this.write(`DELETE FROM chat_request_logs WHERE ${filter}`, ...binds), cutoff }
  }

  /** The values the filter menus can offer, drawn from rows the account actually has. */
  async logFacets(): Promise<AssistantLogFacets> {
    const providers = await this.rows<{ id: string, label: string }>(
      `SELECT provider_id AS id, MAX(provider_label) AS label FROM chat_request_logs
        WHERE user_id = ?1 AND provider_id <> '' GROUP BY provider_id ORDER BY label`, this.userId,
    )
    const keys = await this.rows<{ id: string, label: string, provider_id: string, key_hint: string }>(
      `SELECT key_id AS id, MAX(key_label) AS label, MAX(provider_id) AS provider_id, MAX(key_hint) AS key_hint
         FROM chat_request_logs WHERE user_id = ?1 AND key_id <> '' GROUP BY key_id ORDER BY label`, this.userId,
    )
    const models = await this.rows<{ value: string }>(
      `SELECT DISTINCT COALESCE(NULLIF(model_label, ''), model_id) AS value FROM chat_request_logs
        WHERE user_id = ?1 AND COALESCE(NULLIF(model_label, ''), model_id) <> '' ORDER BY value`, this.userId,
    )
    const operations = await this.rows<{ value: string }>(
      `SELECT DISTINCT operation AS value FROM chat_request_logs WHERE user_id = ?1 ORDER BY value`, this.userId,
    )
    const errorKinds = await this.rows<{ value: string }>(
      `SELECT DISTINCT error_kind AS value FROM chat_request_logs
        WHERE user_id = ?1 AND error_kind IS NOT NULL AND error_kind <> '' ORDER BY value`, this.userId,
    )
    return {
      providers,
      keys: keys.map((row) => ({ id: row.id, label: row.label, providerId: row.provider_id, keyHint: row.key_hint })),
      models: models.map((row) => row.value),
      operations: operations.map((row) => row.value),
      errorKinds: errorKinds.map((row) => row.value),
    }
  }

  /**
   * The three answers the statistics screen needs from one filtered slice: totals, a trend and a ranking.
   *
   * All of them read the attempt log rather than the daily rollups. The rollups cannot answer a question
   * about a model, a provider or a status, and an attempt that failed before a token was counted is
   * exactly the row this screen exists to explain.
   */
  async logStats(query: AssistantStatsQuery): Promise<AssistantStatsReport> {
    const cacheKey = JSON.stringify([this.userId, query])
    const cached = statsCache.get(cacheKey)
    // COUNT plus MAX(at) is a cheap indexed fingerprint: two writes inside the same millisecond still
    // change the count, so a cached aggregate can never outlive the attempt that made it stale.
    const marker = await this.one<{ total: number, latest: number | null }>(
      `SELECT COUNT(*) AS total, MAX(at) AS latest FROM chat_request_logs WHERE user_id = ?1`,
      this.userId,
    )
    const signature = `${marker?.total ?? 0}:${marker?.latest ?? 0}`
    if (cached && cached.signature === signature && Date.now() - cached.at < STATS_CACHE_TTL_MS) return cached.report
    const { where, binds } = this.logClauses(query)
    const totals = await this.one<{
      requests: number, succeeded: number, input_tokens: number, output_tokens: number,
      cached_input_tokens: number, avg_ms: number | null, timed: number, last_at: number | null,
    }>(
      `SELECT COUNT(*) AS requests, COALESCE(SUM(ok), 0) AS succeeded,
              COALESCE(SUM(input_tokens), 0) AS input_tokens, COALESCE(SUM(output_tokens), 0) AS output_tokens,
              COALESCE(SUM(cached_input_tokens), 0) AS cached_input_tokens,
              AVG(latency_ms) AS avg_ms, COUNT(latency_ms) AS timed, MAX(at) AS last_at
         FROM chat_request_logs WHERE ${where}`, this.userId, ...binds,
    )
    const requests = totals?.requests ?? 0
    const succeeded = totals?.succeeded ?? 0
    let p95: number | null = null
    if (totals?.timed) {
      const rank = Math.min(totals.timed - 1, Math.floor(totals.timed * 0.95))
      p95 = (await this.one<{ latency_ms: number }>(
        `SELECT latency_ms FROM chat_request_logs WHERE ${where} AND latency_ms IS NOT NULL
          ORDER BY latency_ms LIMIT 1 OFFSET ?${binds.length + 2}`,
        this.userId, ...binds, rank,
      ))?.latency_ms ?? null
    }
    const summary: AssistantStatsSummary = {
      requests, succeeded, failed: requests - succeeded,
      successRate: requests ? succeeded / requests : 0,
      inputTokens: totals?.input_tokens ?? 0,
      outputTokens: totals?.output_tokens ?? 0,
      cachedInputTokens: totals?.cached_input_tokens ?? 0,
      avgLatencyMs: totals?.avg_ms ?? null,
      p95LatencyMs: p95,
      lastAt: totals?.last_at ?? null,
    }
    const from = query.from ?? (query.sinceMs && query.sinceMs > 0 ? Date.now() - query.sinceMs : 0)
    const to = query.to ?? Date.now()
    const bucket = to - from <= 2 * DAY_MS ? HOUR_MS : DAY_MS
    const series = (await this.rows<{
      bucket: number, requests: number, failed: number, input_tokens: number, output_tokens: number, avg_ms: number | null,
    }>(
      `SELECT (at / ${bucket}) * ${bucket} AS bucket, COUNT(*) AS requests,
              COALESCE(SUM(1 - ok), 0) AS failed, COALESCE(SUM(input_tokens), 0) AS input_tokens,
              COALESCE(SUM(output_tokens), 0) AS output_tokens, AVG(latency_ms) AS avg_ms
         FROM chat_request_logs WHERE ${where} GROUP BY bucket ORDER BY bucket`, this.userId, ...binds,
    )).map((row): AssistantStatsBucket => ({
      at: row.bucket, requests: row.requests, failed: row.failed,
      inputTokens: row.input_tokens, outputTokens: row.output_tokens, avgLatencyMs: row.avg_ms,
    }))
    const dimension = query.dimension ?? 'provider'
    const groups = await this.rows<{
      id: string, requests: number, succeeded: number, failed: number,
      input_tokens: number, output_tokens: number, avg_ms: number | null,
    }>(
      `SELECT ${STATS_GROUP_COLUMNS[dimension]} AS id, COUNT(*) AS requests,
              COALESCE(SUM(ok), 0) AS succeeded, COALESCE(SUM(1 - ok), 0) AS failed,
              COALESCE(SUM(input_tokens), 0) AS input_tokens, COALESCE(SUM(output_tokens), 0) AS output_tokens,
              AVG(latency_ms) AS avg_ms
         FROM chat_request_logs WHERE ${where} GROUP BY 1 ORDER BY requests DESC LIMIT 50`,
      this.userId, ...binds,
    )
    const breakdown: AssistantStatsBreakdown[] = groups.map((row) => ({
      id: row.id, label: row.id, requests: row.requests, succeeded: row.succeeded, failed: row.failed,
      inputTokens: row.input_tokens, outputTokens: row.output_tokens, avgLatencyMs: row.avg_ms,
    }))
    const report = { summary, series, breakdown }
    statsCache.set(cacheKey, { at: Date.now(), signature, report })
    return report
  }

  /**
   * Totals for one scope, read from the daily rollups and joined with the log's own latencies.
   *
   * The rollups answer the counts and the tokens; only the log knows how long an attempt took or when the
   * last one happened. A slice with no rollup row but with log rows is still reported, because an attempt
   * that failed before any token was counted is exactly the line a reader is looking for.
   */
  async keyStats(filter: {
    scope: AssistantStatsScope, providerId?: string, keyId?: string, sinceDay?: string,
  }): Promise<AssistantKeyStats[]> {
    const clauses = ['user_id = ?1']
    const binds: unknown[] = [this.userId]
    if (filter.sinceDay) {
      binds.push(filter.sinceDay)
      clauses.push(`day >= ?${binds.length}`)
    }
    if (filter.providerId !== undefined) {
      binds.push(filter.providerId)
      clauses.push(`provider_id = ?${binds.length}`)
    }
    if (filter.keyId !== undefined) {
      binds.push(filter.keyId)
      clauses.push(`key_id = ?${binds.length}`)
    }
    const rows = await this.rows<{
      provider_id: string, provider_label: string, key_id: string, key_label: string,
      requests: number, errors: number, input_tokens: number, output_tokens: number,
      cached_input_tokens: number, tool_calls: number,
    }>(
      `SELECT provider_id, MAX(provider_label) AS provider_label, key_id, MAX(key_label) AS key_label,
              SUM(requests) AS requests, SUM(errors) AS errors, SUM(input_tokens) AS input_tokens,
              SUM(output_tokens) AS output_tokens, SUM(cached_input_tokens) AS cached_input_tokens,
              SUM(tool_calls) AS tool_calls
         FROM chat_usage_daily_key WHERE ${clauses.join(' AND ')}
        GROUP BY provider_id, key_id`,
      ...binds,
    )
    // Latency and last-use come from the attempt log: the rollup has a count, not a clock.
    const logClauses = ['user_id = ?1']
    const logBinds: unknown[] = [this.userId]
    if (filter.providerId !== undefined) {
      logBinds.push(filter.providerId)
      logClauses.push(`provider_id = ?${logBinds.length}`)
    }
    if (filter.keyId !== undefined) {
      logBinds.push(filter.keyId)
      logClauses.push(`key_id = ?${logBinds.length}`)
    }
    const measured = await this.rows<{
      provider_id: string, key_id: string, provider_label: string, key_label: string, key_hint: string,
      requests: number, failed: number, input_tokens: number, output_tokens: number,
      cached_input_tokens: number, avg_ms: number | null, last_at: number | null,
    }>(
      `SELECT provider_id, key_id,
              MAX(provider_label) AS provider_label, MAX(key_label) AS key_label, MAX(key_hint) AS key_hint,
              COUNT(*) AS requests, COALESCE(SUM(1 - ok), 0) AS failed,
              COALESCE(SUM(input_tokens), 0) AS input_tokens, COALESCE(SUM(output_tokens), 0) AS output_tokens,
              COALESCE(SUM(cached_input_tokens), 0) AS cached_input_tokens,
              AVG(latency_ms) AS avg_ms, MAX(at) AS last_at
         FROM chat_request_logs WHERE ${logClauses.join(' AND ')} GROUP BY provider_id, key_id`,
      ...logBinds,
    )
    const pair = (providerId: string, keyId: string): string => `${providerId}/${keyId}`
    const timing = new Map(measured.map((row) => [pair(row.provider_id, row.key_id), row]))
    const rollups = new Map(rows.map((row) => [pair(row.provider_id, row.key_id), row]))
    // The union is what a reader means by "this key": a failed attempt never reaches a daily rollup,
    // but it is the one row the insights panel exists to explain.
    const merged = [...new Set([...rollups.keys(), ...timing.keys()])].map((pairKey) => {
      const row = rollups.get(pairKey)
      const clock = timing.get(pairKey)
      const [providerId, keyId] = pairKey.split('/')
      const requests = row?.requests ?? clock?.requests ?? 0
      const failed = row?.errors ?? clock?.failed ?? 0
      return {
        id: filter.scope === 'all' ? 'all' : filter.scope === 'provider' ? providerId : keyId,
        label: filter.scope === 'all' ? ''
          : filter.scope === 'provider' ? (row?.provider_label ?? clock?.provider_label ?? '')
            : (row?.key_label ?? clock?.key_label ?? ''),
        keyHint: clock?.key_hint ?? '',
        providerId,
        requests,
        succeeded: requests - failed,
        failed,
        inputTokens: row?.input_tokens ?? clock?.input_tokens ?? 0,
        outputTokens: row?.output_tokens ?? clock?.output_tokens ?? 0,
        cachedInputTokens: row?.cached_input_tokens ?? clock?.cached_input_tokens ?? 0,
        toolCalls: row?.tool_calls ?? 0,
        avgLatencyMs: clock?.avg_ms ?? null,
        lastAttemptAt: clock?.last_at ?? null,
      }
    })
    if (filter.scope !== 'key') {
      // One row per provider (or one row for everything) is what the two outer levels ask for.
      const grouped = new Map<string, AssistantKeyStats>()
      for (const row of merged) {
        const key = filter.scope === 'all' ? 'all' : row.providerId
        const held = grouped.get(key)
        if (!held) {
          grouped.set(key, { ...row, id: key })
          continue
        }
        held.requests += row.requests
        held.succeeded += row.succeeded
        held.failed += row.failed
        held.inputTokens += row.inputTokens
        held.outputTokens += row.outputTokens
        held.cachedInputTokens += row.cachedInputTokens
        held.toolCalls += row.toolCalls
        held.avgLatencyMs = held.avgLatencyMs === null || row.avgLatencyMs === null
          ? (held.avgLatencyMs ?? row.avgLatencyMs)
          : Math.round((held.avgLatencyMs + row.avgLatencyMs) / 2)
        held.lastAttemptAt = Math.max(held.lastAttemptAt ?? 0, row.lastAttemptAt ?? 0) || null
      }
      return [...grouped.values()]
    }
    return merged
  }
}
