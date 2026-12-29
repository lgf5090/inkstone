/**
 * Strip BOM markers, NUL bytes and illegal C0/C1 control characters while keeping `\n`, `\r` and `\t`.
 * Shared by client-side `.lrc` byte decoding and the server-side `saveLyric` trust boundary.
 */
export function sanitizeLyricText(value: string): string {
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\uFEFF]/g, '')
}
