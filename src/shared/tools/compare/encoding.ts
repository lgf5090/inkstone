/**
 * Which character encoding a file is in, and how to read it without printing mojibake.
 *
 * A comparison tool that guesses and then draws mojibake is worse than one that says "I cannot read
 * this file", so detection only answers when it has evidence: a byte-order mark, a sample that the
 * strict UTF-8 decoder accepts, the null-byte pattern UTF-16 leaves, or a sample the strict GBK
 * decoder accepts. When none of those hold the answer is `null` and the screen asks the reader to
 * choose a decoder instead of drawing a guess.
 */

export const TEXT_ENCODINGS = ['utf-8', 'utf-16le', 'utf-16be', 'gbk'] as const
export type TextEncoding = (typeof TEXT_ENCODINGS)[number]

export type EncodingEvidence = 'bom' | 'utf8' | 'utf16' | 'gbk'

export interface EncodingDetection {
  encoding: TextEncoding | null
  evidence: EncodingEvidence | null
  /** Whether the decision rests on a mark in the file rather than on a successfully decoded sample. */
  confident: boolean
}

/** How many leading bytes detection may look at. The sample always ends on a character boundary. */
export const ENCODING_SAMPLE_BYTES = 64 * 1024

function isContinuation(byte: number | undefined): boolean {
  return byte !== undefined && (byte & 0xc0) === 0x80
}

/**
 * The leading 64 KB, pulled back to a UTF-8 character boundary.
 *
 * Cutting a sample mid-character makes a strict UTF-8 decoder reject a perfectly valid file and
 * fall through to GBK or `null`; the boundary is at most three bytes before the limit.
 */
export function encodingSample(bytes: Uint8Array): Uint8Array {
  if (bytes.byteLength <= ENCODING_SAMPLE_BYTES) return bytes
  let end = ENCODING_SAMPLE_BYTES
  let back = 0
  while (end > 0 && back < 4 && isContinuation(bytes[end])) {
    end--
    back++
  }
  return bytes.subarray(0, end)
}

function decodesStrictly(bytes: Uint8Array, encoding: TextEncoding): boolean {
  try {
    new TextDecoder(encoding, { fatal: true, ignoreBOM: false }).decode(bytes)
    return true
  } catch {
    return false
  }
}

/** UTF-16 without a BOM leaves a null byte beside every ASCII character; the side tells the order. */
export function utf16Pattern(bytes: Uint8Array): TextEncoding | null {
  if (bytes.byteLength < 4) return null
  const limit = Math.min(bytes.byteLength - (bytes.byteLength % 2), ENCODING_SAMPLE_BYTES)
  let evenNulls = 0
  let oddNulls = 0
  let pairs = 0
  for (let index = 0; index + 1 < limit; index += 2) {
    pairs++
    if (bytes[index] === 0) evenNulls++
    if (bytes[index + 1] === 0) oddNulls++
  }
  if (pairs === 0) return null
  // Require a clear majority on one side (and at least two nulls) so a short binary that happens to
  // contain one zero byte is not mistaken for wide text.
  if (evenNulls >= 2 && evenNulls / pairs > 0.5) return 'utf-16be'
  if (oddNulls >= 2 && oddNulls / pairs > 0.5) return 'utf-16le'
  return null
}

function hasUtf16Mark(bytes: Uint8Array): boolean {
  if (bytes.byteLength >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return true
  if (bytes.byteLength >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))) return true
  return false
}

/** A file this full of control characters is a binary, not a text with an unreadable decoder. */
export function looksBinary(bytes: Uint8Array): boolean {
  const sample = encodingSample(bytes)
  if (sample.byteLength === 0) return false
  // Wide-encoded text is full of null bytes; its mark or null-byte pattern is positive evidence of
  // text, and this check has to come before the control-character scan that would reject it.
  if (hasUtf16Mark(sample)) return false
  const wide = utf16Pattern(sample)
  if (wide && decodesStrictly(sample, wide)) return false
  let controls = 0
  for (let index = 0; index < sample.byteLength; index++) {
    const code = sample[index]!
    if (code === 0) return true
    // Tab, newline and carriage return are text; the rest of C0 is not.
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) controls++
  }
  return controls / sample.byteLength > 0.3
}

export function detectEncoding(bytes: Uint8Array): EncodingDetection {
  const sample = encodingSample(bytes)
  if (sample.byteLength >= 3 && sample[0] === 0xef && sample[1] === 0xbb && sample[2] === 0xbf) {
    return { encoding: 'utf-8', evidence: 'bom', confident: true }
  }
  if (sample.byteLength >= 2 && sample[0] === 0xff && sample[1] === 0xfe) {
    return { encoding: 'utf-16le', evidence: 'bom', confident: true }
  }
  if (sample.byteLength >= 2 && sample[0] === 0xfe && sample[1] === 0xff) {
    return { encoding: 'utf-16be', evidence: 'bom', confident: true }
  }

  // A UTF-16 file without a mark is full of null bytes, which `looksBinary` would call binary; the
  // order here is what keeps a wide-encoded text file readable rather than refused.
  const wide = utf16Pattern(sample)
  if (wide && decodesStrictly(sample, wide)) {
    return { encoding: wide, evidence: 'utf16', confident: false }
  }

  if (decodesStrictly(sample, 'utf-8')) {
    return { encoding: 'utf-8', evidence: 'utf8', confident: true }
  }

  if (!looksBinary(sample) && decodesStrictly(sample, 'gbk')) {
    return { encoding: 'gbk', evidence: 'gbk', confident: false }
  }

  return { encoding: null, evidence: null, confident: false }
}

/** The bytes as text. `fatal` keeps a wrong guess from being silently replaced with ``. */
export function decodeBytes(
  bytes: Uint8Array,
  encoding: TextEncoding,
  fatal = true,
): string {
  return new TextDecoder(encoding, { fatal, ignoreBOM: false }).decode(bytes)
}
