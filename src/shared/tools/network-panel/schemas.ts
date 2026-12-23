/**
 * Zod schemas for `/api/tools/network-panel/*`, shared with the client so both ends read the same
 * field names and the same bounds.
 */
import { z } from 'zod'
import { parseNodeUrl } from './engine'
import {
  DEFAULT_NETWORK_PANEL_SETTINGS,
  DURATION_OPTIONS,
  NETWORK_PANEL_LIMITS,
  STOP_REASONS,
  TRANSFER_DIRECTIONS,
  type NetworkPanelSettings,
} from './types'

const threadSchema = z.number().int().min(NETWORK_PANEL_LIMITS.minThreads).max(NETWORK_PANEL_LIMITS.maxThreads)
const capBytesSchema = z.number().int().min(0).max(NETWORK_PANEL_LIMITS.maxDataBytes)
const capSpeedSchema = z.number().int().min(0).max(NETWORK_PANEL_LIMITS.maxSpeedBps)
const latencySchema = z.number().min(0).max(NETWORK_PANEL_LIMITS.maxLatencyMs)

/** The settings a reader may change; every field is optional so a toggle sends one key. */
export const SettingsPatchSchema = z.object({
  threads: threadSchema.optional(),
  autoStart: z.boolean().optional(),
  background: z.boolean().optional(),
  showChart: z.boolean().optional(),
  saveHistory: z.boolean().optional(),
  autoRefreshInfo: z.boolean().optional(),
  maxDataBytes: capBytesSchema.optional(),
  maxSpeedBps: capSpeedSchema.optional(),
  durationSec: z
    .number()
    .int()
    .refine((value) => (DURATION_OPTIONS as readonly number[]).includes(value), {
      message: 'Unsupported test duration',
    })
    .optional(),
  direction: z.enum(TRANSFER_DIRECTIONS).optional(),
  nodeId: z.string().min(1).max(40).optional(),
})

export type SettingsPatch = z.infer<typeof SettingsPatchSchema>

export const NodeInputSchema = z.object({
  label: z.string().trim().min(1).max(NETWORK_PANEL_LIMITS.maxLabel),
  url: z
    .string()
    .trim()
    .min(1)
    .max(NETWORK_PANEL_LIMITS.maxUrl)
    .refine((value) => parseNodeUrl(value).ok, { message: 'The address is not a usable http(s) URL or a same-origin path' }),
})

export const RunInputSchema = z.object({
  node_label: z.string().trim().min(1).max(NETWORK_PANEL_LIMITS.maxLabel),
  node_url: z
    .string()
    .trim()
    .min(1)
    .max(NETWORK_PANEL_LIMITS.maxUrl)
    .refine((value) => parseNodeUrl(value).ok, { message: 'The address is not a usable http(s) URL or a same-origin path' }),
  bytes_used: z.number().int().min(0).max(NETWORK_PANEL_LIMITS.maxRunBytes),
  avg_speed_bps: z.number().min(0).max(NETWORK_PANEL_LIMITS.maxSpeedBps),
  duration_ms: z.number().int().min(0).max(NETWORK_PANEL_LIMITS.maxRunDurationMs),
  threads: threadSchema,
  stop_reason: z.enum(STOP_REASONS),
  direction: z.enum(TRANSFER_DIRECTIONS).optional(),
  latency_ms: latencySchema.optional(),
  jitter_ms: latencySchema.optional(),
  loaded_latency_ms: latencySchema.optional(),
  quality_score: z.number().int().min(0).max(100).optional(),
})

export const RunsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(NETWORK_PANEL_LIMITS.runPageMax).optional(),
  offset: z.coerce.number().int().min(0).optional(),
  cursor: z
    .string()
    .regex(/^\d{1,15}:[^\s:]{1,80}$/, 'Invalid cursor')
    .optional(),
  direction: z.enum(TRANSFER_DIRECTIONS).optional(),
  node: z.string().trim().min(1).max(NETWORK_PANEL_LIMITS.maxLabel).optional(),
})

/** Turns a stored values object into the shape the settings screen reads, with every bound applied. */
export function settingsFromRow(row: Partial<Record<keyof NetworkPanelSettings, unknown>> | null): NetworkPanelSettings {
  const fallback = DEFAULT_NETWORK_PANEL_SETTINGS
  if (!row) return { ...fallback }
  return {
    threads: clampInt(row.threads, fallback.threads, NETWORK_PANEL_LIMITS.minThreads, NETWORK_PANEL_LIMITS.maxThreads),
    autoStart: flag(row.autoStart, fallback.autoStart),
    background: flag(row.background, fallback.background),
    showChart: flag(row.showChart, fallback.showChart),
    saveHistory: flag(row.saveHistory, fallback.saveHistory),
    autoRefreshInfo: flag(row.autoRefreshInfo, fallback.autoRefreshInfo),
    maxDataBytes: clampInt(row.maxDataBytes, 0, 0, NETWORK_PANEL_LIMITS.maxDataBytes),
    maxSpeedBps: clampInt(row.maxSpeedBps, 0, 0, NETWORK_PANEL_LIMITS.maxSpeedBps),
    durationSec: durationFromValue(row.durationSec),
    direction: typeof row.direction === 'string' && (TRANSFER_DIRECTIONS as readonly string[]).includes(row.direction)
      ? (row.direction as NetworkPanelSettings['direction'])
      : fallback.direction,
    nodeId: typeof row.nodeId === 'string' && row.nodeId.length > 0 && row.nodeId.length <= 40
      ? row.nodeId
      : fallback.nodeId,
  }
}

function flag(value: unknown, fallback: boolean): boolean {
  if (value === 1 || value === true || value === '1') return true
  if (value === 0 || value === false || value === '0') return false
  return fallback
}

function durationFromValue(value: unknown): number {
  if (typeof value === 'number' && (DURATION_OPTIONS as readonly number[]).includes(value)) return value
  return DEFAULT_NETWORK_PANEL_SETTINGS.durationSec
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.floor(value)))
}