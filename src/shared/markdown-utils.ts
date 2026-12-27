/** Provides pure Markdown analysis shared by the browser and Worker runtimes. */
import { isEscaped } from './markdown-tags'
export function stripCodeRegions(text: string): string {
  const lines = text.split('\n')
  let inFence = false
  let fenceChar = ''
  let fenceLen = 0

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const m = /^[ \t]{0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (m) {
      const marker = m[1]!
      const ch = marker[0]!
      if (!inFence && !(ch === '`' && m[2]!.includes('`'))) {
        inFence = true
        fenceChar = ch
        fenceLen = marker.length
        lines[i] = ''
        continue
      }
      if (ch === fenceChar && marker.length >= fenceLen && !m[2]!.trim()) {
        inFence = false
        lines[i] = ''
        continue
      }
    }
    if (inFence) {
      lines[i] = ''
      continue
    }
    lines[i] = line.replace(/`+[^`\n]*`+/g, (s) => ' '.repeat(s.length))
  }
  return stripObsidianComments(lines.join('\n'))
}

export function stripObsidianComments(text: string): string {
  let out = ''
  let copied = 0
  let start = -1
  for (let index = 0; index < text.length - 1; index++) {
    if (!text.startsWith('%%', index) || isEscaped(text, index)) continue
    if (start < 0) {
      start = index
    } else {
      out += text.slice(copied, start) + text.slice(start, index + 2).replace(/[^\r\n]/g, ' ')
      copied = index + 2
      start = -1
    }
    index++
  }
  if (start >= 0) {
    out += text.slice(copied, start) + text.slice(start).replace(/[^\r\n]/g, ' ')
    return out
  }
  return copied === 0 ? text : out + text.slice(copied)
}

export * from './markdown-frontmatter'
export * from './markdown-tags'
export * from './markdown-links'
export * from './markdown-text'
