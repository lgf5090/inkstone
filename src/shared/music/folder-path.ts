/** Validation helpers for logical R2 file names and folder paths. */

const MAX_DISPLAY_NAME_LENGTH = 255
const MAX_SEGMENT_LENGTH = 128
const MAX_FOLDER_LENGTH = 512
const FORBIDDEN_NAME_PATTERN = /[\\/\u0000-\u001f\u007f]/
const FORBIDDEN_SEGMENT_PATTERN = /[\u0000-\u001f\u007f\\]/

/**
 * Normalizes a user supplied folder path.
 * Returns null when the path escapes the root, contains empty segments or exceeds length limits.
 */
export function normalizeFolderPath(input: unknown, allowRoot = false): string | null {
  if (typeof input !== 'string') return null
  const trimmed = input.trim().replace(/^\/+|\/+$/g, '')
  if (!trimmed) return allowRoot ? '' : null
  if (trimmed.length > MAX_FOLDER_LENGTH) return null
  const segments = trimmed.split('/')
  if (segments.some((segment) => !segment || segment === '.' || segment === '..' || segment.length > MAX_SEGMENT_LENGTH || FORBIDDEN_SEGMENT_PATTERN.test(segment))) {
    return null
  }
  return segments.join('/')
}

/** Returns the trimmed display name or null when it is blank, too long or contains separators/control chars. */
export function normalizeDisplayName(input: unknown): string | null {
  if (typeof input !== 'string') return null
  const trimmed = input.trim()
  if (!trimmed || trimmed.length > MAX_DISPLAY_NAME_LENGTH || FORBIDDEN_NAME_PATTERN.test(trimmed)) return null
  return trimmed
}
