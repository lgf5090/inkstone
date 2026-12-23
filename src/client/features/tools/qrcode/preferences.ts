import type { QrContentType, QrExportFormat } from '../../../../shared/tools/qrcode/types'
import { QR_EXPORT_SIZE_MAX, QR_EXPORT_SIZE_MIN } from '../../../../shared/tools/qrcode/schemas'

const DEFAULT_PRESET_KEY = 'inkstone.qr.defaultPresetId'
const RECENT_CONTENT_TYPE_KEY = 'inkstone.qr.recentContentType'
const RECENT_EXPORT_KEY = 'inkstone.qr.recentExport'

const CONTENT_TYPES: QrContentType[] = [
  'text',
  'url',
  'wifi',
  'vcard',
  'email',
  'phone',
  'geo',
  'vevent',
  'mecard',
]
const EXPORT_FORMATS: QrExportFormat[] = ['png', 'jpeg', 'svg', 'webp']

export interface RecentExportPreference {
  format: QrExportFormat
  size: number
  transparent: boolean
}

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage
  } catch {
    // Storage can be blocked by privacy settings; the preference simply stays session-only.
    return null
  }
}

export function readDefaultPresetId(): string | null {
  try {
    return storage()?.getItem(DEFAULT_PRESET_KEY) || null
  } catch {
    return null
  }
}

export function writeDefaultPresetId(presetId: string | null): void {
  try {
    if (presetId) storage()?.setItem(DEFAULT_PRESET_KEY, presetId)
    else storage()?.removeItem(DEFAULT_PRESET_KEY)
  } catch (error) {
    console.warn('[qrcode/preferences] failed to save default preset preference', error)
  }
}

export function readRecentContentType(): QrContentType | null {
  try {
    const value = storage()?.getItem(RECENT_CONTENT_TYPE_KEY)
    return CONTENT_TYPES.includes(value as QrContentType) ? (value as QrContentType) : null
  } catch {
    return null
  }
}

export function writeRecentContentType(contentType: QrContentType): void {
  try {
    storage()?.setItem(RECENT_CONTENT_TYPE_KEY, contentType)
  } catch (error) {
    console.warn('[qrcode/preferences] failed to save recent content type', error)
  }
}

export function readRecentExport(): RecentExportPreference | null {
  try {
    const raw = storage()?.getItem(RECENT_EXPORT_KEY)
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return null
    const record = parsed as Record<string, unknown>
    const format = record.format
    const size = record.size
    if (!EXPORT_FORMATS.includes(format as QrExportFormat)) return null
    if (typeof size !== 'number' || !Number.isFinite(size)) return null
    if (size < QR_EXPORT_SIZE_MIN || size > QR_EXPORT_SIZE_MAX) return null
    return {
      format: format as QrExportFormat,
      size: Math.round(size),
      transparent: record.transparent === true,
    }
  } catch {
    return null
  }
}

export function writeRecentExport(preference: RecentExportPreference): void {
  try {
    const normalized: RecentExportPreference = {
      format: EXPORT_FORMATS.includes(preference.format) ? preference.format : 'png',
      size: Math.min(QR_EXPORT_SIZE_MAX, Math.max(QR_EXPORT_SIZE_MIN, Math.round(preference.size))),
      transparent: preference.transparent === true,
    }
    storage()?.setItem(RECENT_EXPORT_KEY, JSON.stringify(normalized))
  } catch (error) {
    console.warn('[qrcode/preferences] failed to save recent export settings', error)
  }
}