import { StorageError } from './storage'

const JPEG_SIGNATURE = [0xff, 0xd8, 0xff]
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

function startsWith(bytes: Uint8Array, signature: readonly number[]): boolean {
  return signature.every((value, index) => bytes[index] === value)
}

function invalidMetadata(): never {
  throw new StorageError('Image metadata is malformed', 415, 'invalid_file_type')
}

function stripJpeg(bytes: Uint8Array): Uint8Array {
  const chunks: Uint8Array[] = [bytes.subarray(0, 2)]
  let offset = 2
  let cursor = 2
  while (cursor < bytes.length) {
    if (bytes[cursor] !== 0xff) invalidMetadata()
    while (cursor < bytes.length && bytes[cursor] === 0xff) cursor++
    if (cursor >= bytes.length) invalidMetadata()
    const marker = bytes[cursor++]!
    if (marker === 0xd9) {
      chunks.push(bytes.subarray(offset, bytes.length))
      return concat(chunks)
    }
    if (marker === 0xda) {
      chunks.push(bytes.subarray(offset, bytes.length))
      return concat(chunks)
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue
    if (cursor + 2 > bytes.length) invalidMetadata()
    const length = (bytes[cursor]! << 8) | bytes[cursor + 1]!
    if (length < 2 || cursor + length > bytes.length) invalidMetadata()
    const end = cursor + length
    if (marker !== 0xe1 && marker !== 0xed) chunks.push(bytes.subarray(offset, end))
    cursor = end
    offset = end
  }
  invalidMetadata()
}

function stripPng(bytes: Uint8Array, allowTruncated: boolean): Uint8Array {
  const chunks: Uint8Array[] = [bytes.subarray(0, PNG_SIGNATURE.length)]
  let cursor = PNG_SIGNATURE.length
  while (cursor < bytes.length) {
    if (cursor + 12 > bytes.length) {
      if (allowTruncated) {
        chunks.push(bytes.subarray(cursor))
        return concat(chunks)
      }
      invalidMetadata()
    }
    const length = (bytes[cursor]! * 0x1000000) + (bytes[cursor + 1]! << 16) + (bytes[cursor + 2]! << 8) + bytes[cursor + 3]!
    const type = String.fromCharCode(...bytes.subarray(cursor + 4, cursor + 8))
    const end = cursor + 12 + length
    if (end > bytes.length) {
      if (allowTruncated) {
        chunks.push(bytes.subarray(cursor))
        return concat(chunks)
      }
      invalidMetadata()
    }
    if (!['eXIf', 'tEXt', 'zTXt', 'iTXt'].includes(type)) chunks.push(bytes.subarray(cursor, end))
    cursor = end
    if (type === 'IEND') return concat(chunks)
  }
  if (allowTruncated) return concat(chunks)
  invalidMetadata()
}

function concat(chunks: readonly Uint8Array[]): Uint8Array {
  const length = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  const output = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) {
    output.set(chunk, offset)
    offset += chunk.length
  }
  return output
}

export function stripImageMetadata(bytes: Uint8Array, fileType: string, allowTruncated = false): Uint8Array {
  if (fileType === 'image/jpeg') {
    if (!startsWith(bytes, JPEG_SIGNATURE)) invalidMetadata()
    return stripJpeg(bytes)
  }
  if (fileType === 'image/png') {
    if (!startsWith(bytes, PNG_SIGNATURE)) invalidMetadata()
    return stripPng(bytes, allowTruncated)
  }
  return bytes
}
