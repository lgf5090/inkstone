import type { InknoteStroke } from '@shared/inknote/types'

export function appendStrokeSnapshot(before: string, stroke: InknoteStroke): string {
  const marker = '"strokes":['
  const start = before.indexOf(marker)
  if (start < 0) throw new Error('The page snapshot has no strokes array')
  let inString = false
  let escaped = false
  let depth = 1
  for (let index = start + marker.length; index < before.length; index++) {
    const character = before[index]
    if (inString) {
      if (escaped) escaped = false
      else if (character === '\\') escaped = true
      else if (character === '"') inString = false
      continue
    }
    if (character === '"') inString = true
    else if (character === '[' || character === '{') depth++
    else if (character === ']' || character === '}') {
      depth--
      if (depth === 0) {
        const empty = before[start + marker.length] === ']'
        const separator = empty ? '' : ','
        return `${before.slice(0, index)}${separator}${JSON.stringify(stroke)}${before.slice(index)}`
      }
    }
  }
  throw new Error('The page snapshot has an unterminated strokes array')
}
