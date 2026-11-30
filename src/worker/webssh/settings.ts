// Account-level WebSSH settings. Recording is off unless this row explicitly enables it, so a
// deployment that never writes `webssh_settings` produces no recordings and no R2 objects.
// First-connection host-key trust defaults off: an unseen key must be confirmed explicitly, while a
// changed or revoked key remains blocked regardless of this setting.
// Egress defaults are the third group: the account chooses a region policy, while each host can
// override it and remember the region that last connected.

import type { WebsshRecordingSettingsView } from '@shared/webssh/types'
import { ApiError } from '../lib/errors'
import { WEBSSH_RECORDING_RETENTION_DAYS } from './constants'
import {
  defaultEgressSettings,
  normalizeEgressSettingsInput,
  parseEgressSettings,
  websshEgressSettingsView,
  type WebsshEgressSettings,
} from './egress'

export interface WebsshSettings {
  recording: {
    enabled: boolean
  }
  hostKeys: {
    autoTrustFirst: boolean
  }
  egress: WebsshEgressSettings
}

function defaults(): WebsshSettings {
  return { recording: { enabled: false }, hostKeys: { autoTrustFirst: false }, egress: defaultEgressSettings() }
}

/** The private-target escape hatch is valid only on a local development origin. */
export function readWebsshDevAllowPrivateHosts(value: string | undefined, requestHost?: string): boolean {
  if (value !== '1' && value !== 'true') return false
  if (requestHost) {
    const hostname = requestHost.toLowerCase()
    const local = hostname === 'localhost' || hostname.endsWith('.localhost')
      || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]'
    if (!local) {
      throw new ApiError(503, 'server_misconfigured', 'The WebSSH private-host development switch is not allowed on this origin')
    }
  }
  return true
}

/** Tolerant of hand-edited or older JSON: recording and first-key auto-trust stay off unless enabled. */
export function parseWebsshSettings(raw: string | null | undefined): WebsshSettings {
  if (!raw) return defaults()
  try {
    const value = JSON.parse(raw) as {
      recording?: { enabled?: unknown }
      hostKeys?: { autoTrustFirst?: unknown }
      egress?: unknown
    }
    return {
      recording: { enabled: value?.recording?.enabled === true },
      hostKeys: { autoTrustFirst: value?.hostKeys?.autoTrustFirst === true },
      egress: parseEgressSettings(value?.egress),
    }
  } catch {
    return defaults()
  }
}

export async function readWebsshSettings(db: D1Database, userId: string): Promise<WebsshSettings> {
  const row = await db
    .prepare(`SELECT settings FROM webssh_settings WHERE user_id = ?1`)
    .bind(userId)
    .first<{ settings: string }>()
  return parseWebsshSettings(row?.settings)
}

export async function isWebsshRecordingEnabled(db: D1Database, userId: string): Promise<boolean> {
  return (await readWebsshSettings(db, userId)).recording.enabled
}

export async function isWebsshAutoTrustFirst(db: D1Database, userId: string): Promise<boolean> {
  return (await readWebsshSettings(db, userId)).hostKeys.autoTrustFirst
}

async function writeWebsshSettings(
  db: D1Database,
  userId: string,
  settings: WebsshSettings,
  now: number,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO webssh_settings (user_id, settings, updated_at)
       VALUES (?1, ?2, ?3)
       ON CONFLICT(user_id) DO UPDATE SET settings = excluded.settings, updated_at = excluded.updated_at`,
    )
    .bind(userId, JSON.stringify(settings), now)
    .run()
}

/** Merges one field so saving recording settings cannot silently reset the host-key switch. */
export async function setWebsshRecordingEnabled(
  db: D1Database,
  userId: string,
  enabled: boolean,
  now: number,
): Promise<void> {
  const current = await readWebsshSettings(db, userId)
  await writeWebsshSettings(db, userId, { ...current, recording: { enabled } }, now)
}

export async function setWebsshAutoTrustFirst(
  db: D1Database,
  userId: string,
  autoTrustFirst: boolean,
  now: number,
): Promise<void> {
  const current = await readWebsshSettings(db, userId)
  await writeWebsshSettings(db, userId, { ...current, hostKeys: { autoTrustFirst } }, now)
}

export async function setWebsshEgressSettings(
  db: D1Database,
  userId: string,
  input: unknown,
  now: number,
): Promise<WebsshSettings> {
  const current = await readWebsshSettings(db, userId)
  const egress = normalizeEgressSettingsInput(input, current.egress)
  const next: WebsshSettings = { ...current, egress }
  await writeWebsshSettings(db, userId, next, now)
  return next
}

export function websshRecordingSettingsView(
  enabled: boolean,
  autoTrustFirst: boolean,
): WebsshRecordingSettingsView {
  return {
    recording: { enabled, retentionDays: WEBSSH_RECORDING_RETENTION_DAYS },
    hostKeys: { autoTrustFirst },
  }
}

export function websshEgressView(settings: WebsshSettings) {
  return websshEgressSettingsView(settings.egress)
}
