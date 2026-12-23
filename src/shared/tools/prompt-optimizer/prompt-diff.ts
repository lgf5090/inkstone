/** Line and word diff based on longest common subsequence. */

export interface DiffPart {
  type: 'same' | 'add' | 'remove'
  value: string
}

function lcsDiff(a: string[], b: string[]): DiffPart[] {
  const rows = a.length
  const cols = b.length
  const table: Uint32Array[] = Array.from({ length: rows + 1 }, () => new Uint32Array(cols + 1))
  for (let i = rows - 1; i >= 0; i -= 1) {
    for (let j = cols - 1; j >= 0; j -= 1) {
      table[i]![j] = a[i] === b[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!)
    }
  }
  const parts: DiffPart[] = []
  let i = 0
  let j = 0
  while (i < rows && j < cols) {
    if (a[i] === b[j]) {
      parts.push({ type: 'same', value: a[i]! })
      i += 1
      j += 1
    } else if (table[i + 1]![j]! >= table[i]![j + 1]!) {
      parts.push({ type: 'remove', value: a[i]! })
      i += 1
    } else {
      parts.push({ type: 'add', value: b[j]! })
      j += 1
    }
  }
  while (i < rows) {
    parts.push({ type: 'remove', value: a[i]! })
    i += 1
  }
  while (j < cols) {
    parts.push({ type: 'add', value: b[j]! })
    j += 1
  }
  return mergeSame(parts)
}

function mergeSame(parts: DiffPart[]): DiffPart[] {
  const merged: DiffPart[] = []
  for (const part of parts) {
    const last = merged[merged.length - 1]
    if (last && last.type === part.type) last.value += part.value
    else merged.push({ ...part })
  }
  return merged
}

export function diffLines(before: string, after: string): DiffPart[] {
  return lcsDiff(before.split('\n'), after.split('\n'))
}

export function diffWords(before: string, after: string): DiffPart[] {
  // Split keeps whitespace so joining parts reproduces both texts.
  return lcsDiff(before.split(/(\s+)/).filter(Boolean), after.split(/(\s+)/).filter(Boolean))
}

export function diffStats(parts: DiffPart[]): { added: number; removed: number } {
  let added = 0
  let removed = 0
  for (const part of parts) {
    const count = part.value.split('\n').length
    if (part.type === 'add') added += count
    else if (part.type === 'remove') removed += count
  }
  return { added, removed }
}