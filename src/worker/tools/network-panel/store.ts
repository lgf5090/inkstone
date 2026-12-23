/**
 * D1 storage for the network panel, scoped by `user_id` on every statement.
 *
 * Settings are one row per reader, written on every change and read with the defaults applied; the
 * node list is bounded and the ledger is pruned on write, so neither can grow without a ceiling the
 * reader did not ask for.
 */
import {
  BUILTIN_NODE_ID,
  NETWORK_PANEL_LIMITS,
  type NetworkPanelHistory,
  type NetworkPanelNode,
  type NetworkPanelRun,
  type NetworkPanelRunInput,
  type NetworkPanelRunSummary,
  type NetworkPanelSettings,
  type StopReason,
  type TransferDirection,
} from '@shared/tools/network-panel/types'
import { settingsFromRow, type SettingsPatch } from '@shared/tools/network-panel/schemas'
import { newId } from '../../lib/id'

interface SettingsRow {
  threads: number
  auto_start: number
  background: number
  show_chart: number
  save_history: number
  auto_refresh_info: number
  max_data_bytes: number
  max_speed_bps: number
  duration_sec: number
  direction: string
  node_id: string
}

interface NodeRow {
  id: string
  label: string
  url: string
  created_at: number
}

interface RunRow {
  id: string
  node_label: string
  node_url: string
  bytes_used: number
  avg_speed_bps: number
  duration_ms: number
  threads: number
  stop_reason: StopReason
  direction: string
  latency_ms: number
  jitter_ms: number
  loaded_latency_ms: number
  quality_score: number
  created_at: number
}

export interface RunListOptions {
  cursor?: string | null
  direction?: TransferDirection
  node?: string
}

const SETTINGS_COLUMNS = `threads, auto_start, background, show_chart, save_history, auto_refresh_info,
  max_data_bytes, max_speed_bps, duration_sec, direction, node_id`

const RUN_COLUMNS = `id, node_label, node_url, bytes_used, avg_speed_bps, duration_ms, threads,
  stop_reason, direction, latency_ms, jitter_ms, loaded_latency_ms, quality_score, created_at`

const toSettings = (row: SettingsRow | null): NetworkPanelSettings =>
  settingsFromRow(row
    ? {
        threads: row.threads,
        autoStart: row.auto_start,
        background: row.background,
        showChart: row.show_chart,
        saveHistory: row.save_history,
        autoRefreshInfo: row.auto_refresh_info,
        maxDataBytes: row.max_data_bytes,
        maxSpeedBps: row.max_speed_bps,
        durationSec: row.duration_sec,
        direction: row.direction,
        nodeId: row.node_id,
      }
    : null)

const toNode = (row: NodeRow): NetworkPanelNode => ({
  id: row.id,
  label: row.label,
  url: row.url,
  created_at: row.created_at,
})

const toRun = (row: RunRow): NetworkPanelRun => ({
  id: row.id,
  node_label: row.node_label,
  node_url: row.node_url,
  bytes_used: row.bytes_used,
  avg_speed_bps: row.avg_speed_bps,
  duration_ms: row.duration_ms,
  threads: row.threads,
  stop_reason: row.stop_reason,
  direction: row.direction === 'upload' ? 'upload' : 'download',
  latency_ms: row.latency_ms ?? 0,
  jitter_ms: row.jitter_ms ?? 0,
  loaded_latency_ms: row.loaded_latency_ms ?? 0,
  quality_score: row.quality_score ?? 0,
  created_at: row.created_at,
})

const EMPTY_SUMMARY: NetworkPanelRunSummary = { count: 0, bytes: 0, best_speed_bps: 0, avg_speed_bps: 0 }

export class NetworkPanelStore {
  constructor(
    private readonly db: D1Database,
    private readonly userId: string,
  ) {}

  async getSettings(): Promise<NetworkPanelSettings> {
    const row = await this.db
      .prepare(
        `SELECT ${SETTINGS_COLUMNS}
           FROM tools_NetworkPanel_settings WHERE user_id = ?`,
      )
      .bind(this.userId)
      .first<SettingsRow>()
    const settings = toSettings(row)
    if (settings.nodeId !== BUILTIN_NODE_ID) {
      const exists = await this.db
        .prepare(`SELECT 1 AS present FROM tools_NetworkPanel_nodes WHERE user_id = ? AND id = ?`)
        .bind(this.userId, settings.nodeId)
        .first<{ present: number }>()
      if (!exists) return { ...settings, nodeId: BUILTIN_NODE_ID }
    }
    return settings
  }

  async saveSettings(patch: SettingsPatch): Promise<NetworkPanelSettings> {
    if (patch.nodeId && patch.nodeId !== BUILTIN_NODE_ID) {
      const exists = await this.db
        .prepare(`SELECT 1 AS present FROM tools_NetworkPanel_nodes WHERE user_id = ? AND id = ?`)
        .bind(this.userId, patch.nodeId)
        .first<{ present: number }>()
      if (!exists) throw new Error('unknown_node')
    }
    const updatedAt = nowSeconds()
    await this.db
      .prepare(
        `INSERT INTO tools_NetworkPanel_settings
           (user_id, ${SETTINGS_COLUMNS}, updated_at)
         VALUES (?1, COALESCE(?2, 8), COALESCE(?3, 0), COALESCE(?4, 0), COALESCE(?5, 0),
                 COALESCE(?6, 1), COALESCE(?7, 1), COALESCE(?8, 0), COALESCE(?9, 0),
                 COALESCE(?10, 15), COALESCE(?11, 'download'), COALESCE(?12, 'builtin'), ?13)
         ON CONFLICT(user_id) DO UPDATE SET
           threads = COALESCE(?2, tools_NetworkPanel_settings.threads),
           auto_start = COALESCE(?3, tools_NetworkPanel_settings.auto_start),
           background = COALESCE(?4, tools_NetworkPanel_settings.background),
           show_chart = COALESCE(?5, tools_NetworkPanel_settings.show_chart),
           save_history = COALESCE(?6, tools_NetworkPanel_settings.save_history),
           auto_refresh_info = COALESCE(?7, tools_NetworkPanel_settings.auto_refresh_info),
           max_data_bytes = COALESCE(?8, tools_NetworkPanel_settings.max_data_bytes),
           max_speed_bps = COALESCE(?9, tools_NetworkPanel_settings.max_speed_bps),
           duration_sec = COALESCE(?10, tools_NetworkPanel_settings.duration_sec),
           direction = COALESCE(?11, tools_NetworkPanel_settings.direction),
           node_id = COALESCE(?12, tools_NetworkPanel_settings.node_id),
           updated_at = ?13`,
      )
      .bind(
        this.userId,
        patch.threads ?? null,
        patch.autoStart === undefined ? null : patch.autoStart ? 1 : 0,
        patch.background === undefined ? null : patch.background ? 1 : 0,
        patch.showChart === undefined ? null : patch.showChart ? 1 : 0,
        patch.saveHistory === undefined ? null : patch.saveHistory ? 1 : 0,
        patch.autoRefreshInfo === undefined ? null : patch.autoRefreshInfo ? 1 : 0,
        patch.maxDataBytes ?? null,
        patch.maxSpeedBps ?? null,
        patch.durationSec ?? null,
        patch.direction ?? null,
        patch.nodeId ?? null,
        updatedAt,
      )
      .run()
    return this.getSettings()
  }

  async listNodes(): Promise<NetworkPanelNode[]> {
    const { results } = await this.db
      .prepare(
        `SELECT id, label, url, created_at FROM tools_NetworkPanel_nodes
          WHERE user_id = ? ORDER BY created_at DESC, rowid DESC`,
      )
      .bind(this.userId)
      .all<NodeRow>()
    return (results ?? []).map(toNode)
  }

  async createNode(input: { id: string; label: string; url: string }): Promise<NetworkPanelNode> {
    const createdAt = nowSeconds()
    const result = await this.db
      .prepare(
        `INSERT INTO tools_NetworkPanel_nodes (user_id, id, label, url, created_at)
         SELECT ?1, ?2, ?3, ?4, ?5
          WHERE (SELECT COUNT(*) FROM tools_NetworkPanel_nodes WHERE user_id = ?1) < ?6`,
      )
      .bind(this.userId, input.id, input.label, input.url, createdAt, NETWORK_PANEL_LIMITS.maxNodes)
      .run()
    if ((result.meta?.changes ?? 0) === 0) throw new Error('node_limit')
    return { id: input.id, label: input.label, url: input.url, created_at: createdAt }
  }

  async deleteNode(id: string): Promise<boolean> {
    const [deleted] = await this.db.batch([
      this.db
        .prepare(`DELETE FROM tools_NetworkPanel_nodes WHERE user_id = ? AND id = ?`)
        .bind(this.userId, id),
      this.db
        .prepare(
          `UPDATE tools_NetworkPanel_settings SET node_id = ?1
            WHERE user_id = ?2 AND node_id = ?3`,
        )
        .bind(BUILTIN_NODE_ID, this.userId, id),
    ])
    return (deleted?.meta?.changes ?? 0) > 0
  }

  async recordRun(input: NetworkPanelRunInput): Promise<NetworkPanelRun> {
    const createdAt = nowSeconds()
    const id = newId()
    const run: NetworkPanelRun = {
      id,
      node_label: input.node_label,
      node_url: input.node_url,
      bytes_used: input.bytes_used,
      avg_speed_bps: input.avg_speed_bps,
      duration_ms: input.duration_ms,
      threads: input.threads,
      stop_reason: input.stop_reason,
      direction: input.direction === 'upload' ? 'upload' : 'download',
      latency_ms: input.latency_ms ?? 0,
      jitter_ms: input.jitter_ms ?? 0,
      loaded_latency_ms: input.loaded_latency_ms ?? 0,
      quality_score: input.quality_score ?? 0,
      created_at: createdAt,
    }
    await this.db
      .prepare(
        `INSERT INTO tools_NetworkPanel_runs
           (user_id, ${RUN_COLUMNS})
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        this.userId,
        run.id,
        run.node_label,
        run.node_url,
        run.bytes_used,
        run.avg_speed_bps,
        run.duration_ms,
        run.threads,
        run.stop_reason,
        run.direction,
        run.latency_ms,
        run.jitter_ms,
        run.loaded_latency_ms,
        run.quality_score,
        run.created_at,
      )
      .run()
    await this.db
      .prepare(
        `DELETE FROM tools_NetworkPanel_runs
          WHERE user_id = ?
            AND id NOT IN (
              SELECT id FROM tools_NetworkPanel_runs
               WHERE user_id = ?
               ORDER BY created_at DESC, id DESC
               LIMIT ?
            )`,
      )
      .bind(this.userId, this.userId, NETWORK_PANEL_LIMITS.runRetention)
      .run()
    return run
  }

  async listRuns(limit: number, offset = 0, options: RunListOptions = {}): Promise<NetworkPanelHistory> {
    const filters: string[] = ['user_id = ?']
    const filterParams: unknown[] = [this.userId]
    if (options.direction) {
      filters.push('direction = ?')
      filterParams.push(options.direction)
    }
    if (options.node) {
      filters.push('node_label = ?')
      filterParams.push(options.node)
    }
    const where = filters.join(' AND ')
    const pageFilters = [...filters]
    const pageParams = [...filterParams]
    let pageOffset = offset
    if (options.cursor) {
      const parsed = parseCursor(options.cursor)
      if (!parsed) return { items: [], total: 0, summary: { ...EMPTY_SUMMARY }, next_cursor: null }
      pageFilters.push('(created_at < ? OR (created_at = ? AND id < ?))')
      pageParams.push(parsed.createdAt, parsed.createdAt, parsed.id)
      pageOffset = 0
    }
    const { results } = await this.db
      .prepare(
        `SELECT ${RUN_COLUMNS}
           FROM tools_NetworkPanel_runs
          WHERE ${pageFilters.join(' AND ')}
          ORDER BY created_at DESC, id DESC
          LIMIT ? OFFSET ?`,
      )
      .bind(...pageParams, limit, pageOffset)
      .all<RunRow>()
    const summary = await this.runSummary(where, filterParams)
    const items = (results ?? []).map(toRun)
    const last = items[items.length - 1]
    return {
      items,
      total: summary.count,
      summary,
      next_cursor: items.length === limit && last ? `${last.created_at}:${last.id}` : null,
    }
  }

  async getRunSummary(): Promise<NetworkPanelRunSummary> {
    return this.runSummary('user_id = ?', [this.userId])
  }

  private async runSummary(where: string, params: unknown[]): Promise<NetworkPanelRunSummary> {
    const counted = await this.db
      .prepare(
        `SELECT COUNT(*) AS count,
                COALESCE(SUM(bytes_used), 0) AS bytes,
                COALESCE(MAX(avg_speed_bps), 0) AS best,
                COALESCE(AVG(avg_speed_bps), 0) AS average
           FROM tools_NetworkPanel_runs WHERE ${where}`,
      )
      .bind(...params)
      .first<{ count: number; bytes: number; best: number; average: number }>()
    return {
      count: counted?.count ?? 0,
      bytes: counted?.bytes ?? 0,
      best_speed_bps: counted?.best ?? 0,
      avg_speed_bps: counted?.average ?? 0,
    }
  }

  async deleteRun(id: string): Promise<boolean> {
    const result = await this.db
      .prepare(`DELETE FROM tools_NetworkPanel_runs WHERE user_id = ? AND id = ?`)
      .bind(this.userId, id)
      .run()
    return (result.meta?.changes ?? 0) > 0
  }

  async clearRuns(): Promise<number> {
    const result = await this.db
      .prepare(`DELETE FROM tools_NetworkPanel_runs WHERE user_id = ?`)
      .bind(this.userId)
      .run()
    return result.meta?.changes ?? 0
  }
}

function parseCursor(cursor: string): { createdAt: number; id: string } | null {
  const separator = cursor.indexOf(':')
  if (separator <= 0) return null
  const createdAt = Number(cursor.slice(0, separator))
  const id = cursor.slice(separator + 1)
  if (!Number.isFinite(createdAt) || !id) return null
  return { createdAt, id }
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000)
}