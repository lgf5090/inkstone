/**
 * Handing bytes to the reader as a file.
 *
 * Three surfaces download (a conflict copy, an import/export file, a response body, a run report), and
 * each had grown its own object-URL dance. The one rule that matters is the revoke: without it every
 * download pins the whole blob for the life of the page.
 */
export function downloadBlob(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(url)
}

export function downloadJson(filename: string, value: unknown): void {
  downloadBlob(filename, new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }))
}

/** `<name>-YYYY-MM-DD.json`, the shape every API Tester export uses. */
export function datedJsonName(prefix: string): string {
  return `${prefix}-${new Date().toISOString().slice(0, 10)}.json`
}
