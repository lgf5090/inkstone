import { sanitizeLyricText } from '@shared/music/lyric-text'

export const MUSIC_LYRIC_IMPORT_MAX_BYTES = 256 * 1024

/** GB18030 replacement characters above 2% indicate a wrong encoding rather than one stray byte. */
const MAX_REPLACEMENT_RATIO = 0.02

function hasBom(bytes: Uint8Array, a: number, b: number, c?: number): boolean {
  if (bytes[0] !== a || bytes[1] !== b) return false
  return c === undefined || bytes[2] === c
}

/** Decode NUL-dense bytes as UTF-16 when one byte-offset parity holds the vast majority of NULs. */
function nulParityEncoding(bytes: Uint8Array): 'utf-16le' | 'utf-16be' | null {
  let evenNuls = 0
  let oddNuls = 0
  for (let i = 0; i < bytes.length; i += 1) {
    if (bytes[i] !== 0) continue
    if (i % 2 === 0) evenNuls += 1
    else oddNuls += 1
  }
  if (Math.max(evenNuls, oddNuls) < 8) return null
  if (oddNuls >= evenNuls * 4) return 'utf-16le'
  if (evenNuls >= oddNuls * 4) return 'utf-16be'
  return null
}

function countReplacementChars(text: string): number {
  let count = 0
  for (const char of text) {
    if (char === '\uFFFD') count += 1
  }
  return count
}

function decodeStrict(bytes: Uint8Array, encoding: string): string {
  try {
    return sanitizeLyricText(new TextDecoder(encoding, { fatal: true }).decode(bytes))
  } catch {
    throw new Error('music_lyric_encoding')
  }
}

export function decodeLyricBytes(bytes: Uint8Array): string {
  if (bytes.byteLength === 0) throw new Error('music_lyric_empty')
  if (bytes.byteLength > MUSIC_LYRIC_IMPORT_MAX_BYTES) throw new Error('music_lyric_too_large')

  if (hasBom(bytes, 0xff, 0xfe)) return decodeStrict(bytes, 'utf-16le')
  if (hasBom(bytes, 0xfe, 0xff)) return decodeStrict(bytes, 'utf-16be')
  if (hasBom(bytes, 0xef, 0xbb, 0xbf)) return decodeStrict(bytes, 'utf-8')

  // Raw NUL bytes never belong in UTF-8 LRC text, so parity detection precedes a UTF-8 attempt
  // (ASCII-only UTF-16 without BOM would otherwise "succeed" as UTF-8 containing NULs).
  const parityEncoding = nulParityEncoding(bytes)
  if (parityEncoding) return decodeStrict(bytes, parityEncoding)

  try {
    return decodeStrict(bytes, 'utf-8')
  } catch {
    // Fall through to legacy GB18030 decoding with a strict replacement-character budget.
  }

  try {
    const decoded = sanitizeLyricText(new TextDecoder('gb18030').decode(bytes))
    const replacements = countReplacementChars(decoded)
    if (replacements > 0 && replacements / Math.max(1, decoded.length) > MAX_REPLACEMENT_RATIO) {
      throw new Error('music_lyric_encoding')
    }
    return decoded
  } catch (error) {
    if (error instanceof Error && error.message === 'music_lyric_encoding') throw error
    throw new Error('music_lyric_encoding')
  }
}
