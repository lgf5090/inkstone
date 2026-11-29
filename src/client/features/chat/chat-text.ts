export function leadingProse(source: string): string {
  const line = source.split(/\r?\n/).map((row) => row.trim()).find(Boolean) ?? ''
  return line
    .replace(/^#{1,6}\s+/, '')
    .replace(/^>\s?/, '')
    .replace(/^([-*+]|\d+[.)])\s+/, '')
    .replace(/[*_`~]/g, '')
    .trim()
}
