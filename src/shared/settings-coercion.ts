/** Coercion helpers for reading untrusted settings values. */
export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

export function enumValue<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fallback: T,
): T {
  return typeof value === 'string' && allowed.includes(value as T) ? (value as T) : fallback
}

/**
 * A hand-typed accent colour, or the previous one.
 *
 * Settings arrive as JSON a reader can edit anywhere, so the value is matched rather than trusted: a stray
 * `#` would otherwise reach `--accent` and silently leave the interface without a highlight colour.
 */
export function isAccentColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/.test(value.toLowerCase())
}

export function accentColorValue(value: unknown, fallback: string): string {
  return isAccentColor(value) ? value.toLowerCase() : fallback
}

export function booleanValue(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

export function numberInRange(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback
}

export function integerInRange(value: unknown, min: number, max: number, fallback: number): number {
  return Math.round(numberInRange(value, min, max, fallback))
}
