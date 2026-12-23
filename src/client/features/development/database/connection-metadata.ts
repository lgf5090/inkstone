import type { DatabaseConnectionView } from '@shared/development/database/types'
import { readJsonPreference, writeJsonPreference } from './preferences'

const STORAGE_KEY = 'inkstone.development.database.connection-metadata.v1'
export const CONNECTION_COLORS = ['accent', 'success', 'warning', 'danger'] as const
export const CONNECTION_GROUP_MAX_CHARS = 80
export const CONNECTION_ENVIRONMENT_MAX_CHARS = 40
export const CONNECTION_HEALTH_EVENT = 'inkstone:development-database:connection-health'

export type ConnectionColor = (typeof CONNECTION_COLORS)[number]

export const CONNECTION_HEALTH_HISTORY = 20

export interface ConnectionHealthPoint {
  ok: boolean
  latencyMs: number | null
  at: number
}

export interface ConnectionHealth extends ConnectionHealthPoint {
  history?: ConnectionHealthPoint[]
}

export interface ConnectionMetadata {
  group: string
  color: ConnectionColor
  environment: string
  lastUsedAt: number
  health: ConnectionHealth | null
}

export type ConnectionMetadataMap = Record<string, ConnectionMetadata>

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function metadataText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function readHealthPoint(value: unknown): ConnectionHealthPoint | null {
  if (!isRecord(value)) return null
  const at = typeof value.at === 'number' && Number.isFinite(value.at) ? Math.max(0, Math.floor(value.at)) : 0
  if (at === 0 || typeof value.ok !== 'boolean') return null
  const latencyMs = typeof value.latencyMs === 'number' && Number.isFinite(value.latencyMs)
    ? Math.max(0, Math.round(value.latencyMs))
    : null
  return { ok: value.ok, latencyMs, at }
}

function readHealth(value: unknown): ConnectionHealth | null {
  const point = readHealthPoint(value)
  if (!point || !isRecord(value)) return null
  const history = Array.isArray(value.history)
    ? value.history.map(readHealthPoint).filter((entry): entry is ConnectionHealthPoint => entry !== null).slice(-CONNECTION_HEALTH_HISTORY)
    : []
  return { ...point, history }
}

export function sanitizeConnectionMetadata(parsed: unknown): ConnectionMetadataMap {
  if (!isRecord(parsed)) return {}
  const next: ConnectionMetadataMap = Object.create(null) as ConnectionMetadataMap
  for (const [id, value] of Object.entries(parsed)) {
    if (!id || id.length > 200 || !isRecord(value)) continue
    const color = CONNECTION_COLORS.find((candidate) => candidate === value.color) ?? 'accent'
    const lastUsedAt = typeof value.lastUsedAt === 'number' && Number.isFinite(value.lastUsedAt)
      ? Math.max(0, Math.floor(value.lastUsedAt))
      : 0
    next[id] = {
      group: metadataText(value.group, CONNECTION_GROUP_MAX_CHARS),
      color,
      environment: metadataText(value.environment, CONNECTION_ENVIRONMENT_MAX_CHARS),
      lastUsedAt,
      health: readHealth(value.health),
    }
  }
  return next
}

export function readConnectionMetadata(): ConnectionMetadataMap {
  return sanitizeConnectionMetadata(readJsonPreference<unknown>(STORAGE_KEY, {}))
}

export function writeConnectionMetadata(metadata: ConnectionMetadataMap): void {
  writeJsonPreference(STORAGE_KEY, metadata)
}

/** Drops sidebar-only metadata when the server connection is deleted. */
export function forgetConnectionMetadata(id: string): void {
  const metadata = readConnectionMetadata()
  if (!(id in metadata)) return
  delete metadata[id]
  writeConnectionMetadata(metadata)
}

export function metadataFor(connection: DatabaseConnectionView, metadata: ConnectionMetadataMap): ConnectionMetadata {
  const stored = metadata[connection.id]
  return {
    group: stored?.group ?? '',
    color: stored?.color ?? 'accent',
    environment: stored?.environment || (connection.production ? 'production' : 'development'),
    lastUsedAt: stored?.lastUsedAt ?? 0,
    health: stored?.health ?? null,
  }
}

/** Records the outcome of the last connection test so the sidebar can show reachability. */
export function recordConnectionHealth(id: string, health: Omit<ConnectionHealth, 'at'>): void {
  const metadata = readConnectionMetadata()
  const current = metadata[id]
  const point: ConnectionHealthPoint = { ...health, at: Date.now() }
  const history = [...(current?.health?.history ?? [])]
  if (history.length === 0 && current?.health) history.push({ ok: current.health.ok, latencyMs: current.health.latencyMs, at: current.health.at })
  history.push(point)
  metadata[id] = {
    group: current?.group ?? '',
    color: current?.color ?? 'accent',
    environment: current?.environment ?? '',
    lastUsedAt: current?.lastUsedAt ?? 0,
    health: { ...point, history: history.slice(-CONNECTION_HEALTH_HISTORY) },
  }
  writeConnectionMetadata(metadata)
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(CONNECTION_HEALTH_EVENT))
}
