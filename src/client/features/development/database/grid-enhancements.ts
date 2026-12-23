export interface PasteUpdate {
  row: number
  col: number
  value: unknown
}

export function parseClipboardMatrix(text: string, maxRows = 500, maxCols = 100): string[][] {
  const normalized = text.replace(/\r\n?/g, '\n')
  const lines = normalized.split('\n')
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  return lines.slice(0, maxRows).map((line) => line.split('\t').slice(0, maxCols))
}

function pasteValue(raw: string): unknown {
  if (raw === 'NULL') return null
  return raw
}

export function buildPasteUpdates(input: {
  rowCount: number
  columns: string[]
  readOnlyColumns: ReadonlySet<string>
  startRow: number
  startCol: number
  matrix: string[][]
}): PasteUpdate[] {
  const { rowCount, columns, readOnlyColumns, startRow, startCol, matrix } = input
  const updates: PasteUpdate[] = []
  for (let r = 0; r < matrix.length; r += 1) {
    const row = startRow + r
    if (row < 0 || row >= rowCount) continue
    const cells = matrix[r] ?? []
    for (let c = 0; c < cells.length; c += 1) {
      const col = startCol + c
      if (col < 0 || col >= columns.length) continue
      const name = columns[col]
      if (!name || readOnlyColumns.has(name)) continue
      updates.push({ row, col, value: pasteValue(cells[c] ?? '') })
    }
  }
  return updates
}

export function estimateColumnWidth(header: string, values: unknown[], maxSamples = 500): number {
  let longest = header.length
  for (let index = 0; index < Math.min(values.length, maxSamples); index += 1) {
    const value = values[index]
    if (value === null || value === undefined) continue
    const text = typeof value === 'string' ? value : String(value)
    if (text.length > longest) longest = text.length
    if (longest >= 60) break
  }
  return Math.max(72, Math.min(420, Math.round(longest * 7.5) + 32))
}