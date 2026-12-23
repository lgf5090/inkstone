/** RFC 4180 CSV row parsing shared by tools that import or export tabular text. */

export function escapeCsvField(value: string | null | undefined): string {
  if (value === null || value === undefined) return ''
  const text = String(value)
  if (text.includes('"') || text.includes(',') || text.includes('\n') || text.includes('\r')) {
    return `"${text.replace(/"/g, '""')}"`
  }
  return text
}

export function parseCSVRows(text: string): string[][] {
  const rows: string[][] = []
  let currentRow: string[] = []
  let currentField = ''
  let inQuotes = false
  let index = 0

  while (index < text.length) {
    const char = text[index]
    if (inQuotes) {
      if (char === '"') {
        if (index + 1 < text.length && text[index + 1] === '"') {
          currentField += '"'
          index += 2
          continue
        }
        inQuotes = false
        index += 1
        continue
      }
      currentField += char
      index += 1
      continue
    }
    if (char === '"') {
      inQuotes = true
      index += 1
      continue
    }
    if (char === ',') {
      currentRow.push(currentField)
      currentField = ''
      index += 1
      continue
    }
    if (char === '\r' || char === '\n') {
      if (char === '\r' && index + 1 < text.length && text[index + 1] === '\n') index += 1
      currentRow.push(currentField)
      rows.push(currentRow)
      currentRow = []
      currentField = ''
      index += 1
      continue
    }
    currentField += char
    index += 1
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField)
    rows.push(currentRow)
  }
  return rows.filter((row) => row.some((cell) => cell.length > 0))
}