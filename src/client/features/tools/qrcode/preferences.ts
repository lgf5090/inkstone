const DEFAULT_PRESET_KEY = 'inkstone.qr.defaultPresetId'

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