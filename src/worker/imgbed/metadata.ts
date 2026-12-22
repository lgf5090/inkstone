import { StorageError } from './storage'

const JPEG_SIGNATURE = [0xff, 0xd8, 0xff]
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const RIFF_SIGNATURE = [0x52, 0x49, 0x46, 0x46]
const WEBP_SIGNATURE = [0x57, 0x45, 0x42, 0x50]

function startsWith(bytes: Uint8Array, signature: readonly number[]): boolean {
  return signature.every((value, index) => bytes[index] === value)
}

function invalidMetadata(): never {
  throw new StorageError('Image metadata is malformed', 415, 'invalid_file_type')
}

function stripJpeg(bytes: Uint8Array, allowTruncated: boolean): Uint8Array {
  const chunks: Uint8Array[] = [bytes.subarray(0, 2)]
  let offset = 2
  let cursor = 2
  while (cursor < bytes.length) {
    if (bytes[cursor] !== 0xff) {
      if (allowTruncated) {
        chunks.push(bytes.subarray(offset))
        return concat(chunks)
      }
      invalidMetadata()
    }
    while (cursor < bytes.length && bytes[cursor] === 0xff) cursor++
    if (cursor >= bytes.length) {
      if (allowTruncated) {
        chunks.push(bytes.subarray(offset))
        return concat(chunks)
      }
      invalidMetadata()
    }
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
    if (cursor + 2 > bytes.length) {
      if (allowTruncated) {
        chunks.push(bytes.subarray(offset))
        return concat(chunks)
      }
      invalidMetadata()
    }
    const length = (bytes[cursor]! << 8) | bytes[cursor + 1]!
    if (length < 2) invalidMetadata()
    if (cursor + length > bytes.length) {
      if (allowTruncated) {
        chunks.push(bytes.subarray(offset))
        return concat(chunks)
      }
      invalidMetadata()
    }
    const end = cursor + length
    if (marker !== 0xe1 && marker !== 0xed) chunks.push(bytes.subarray(offset, end))
    cursor = end
    offset = end
  }
  if (allowTruncated) return concat(chunks)
  invalidMetadata()
}

function stripWebp(bytes: Uint8Array, allowTruncated: boolean): Uint8Array {
  if (!startsWith(bytes, RIFF_SIGNATURE) || !startsWith(bytes.subarray(8), WEBP_SIGNATURE)) invalidMetadata()
  const chunks: Uint8Array[] = [bytes.subarray(0, 12)]
  let cursor = 12
  while (cursor < bytes.length) {
    if (cursor + 8 > bytes.length) {
      if (allowTruncated) {
        chunks.push(bytes.subarray(cursor))
        break
      }
      invalidMetadata()
    }
    const id = String.fromCharCode(bytes[cursor]!, bytes[cursor + 1]!, bytes[cursor + 2]!, bytes[cursor + 3]!)
    const size = (bytes[cursor + 4]! | (bytes[cursor + 5]! << 8) | (bytes[cursor + 6]! << 16) | (bytes[cursor + 7]! << 24)) >>> 0
    const dataEnd = cursor + 8 + size
    const paddedEnd = dataEnd + (size % 2)
    if (dataEnd > bytes.length) {
      if (allowTruncated) {
        chunks.push(bytes.subarray(cursor))
        break
      }
      invalidMetadata()
    }
    if (paddedEnd > bytes.length) {
      if (!allowTruncated) invalidMetadata()
      if (!['EXIF', 'XMP ', 'ICCP'].includes(id)) chunks.push(bytes.subarray(cursor))
      break
    }
    if (['EXIF', 'XMP ', 'ICCP'].includes(id)) {
      cursor = paddedEnd
      continue
    }
    if (id === 'VP8X' && size >= 1) {
      const chunk = bytes.slice(cursor, paddedEnd)
      chunk[8] = chunk[8]! & ~(0x20 | 0x08 | 0x04)
      chunks.push(chunk)
    } else {
      chunks.push(bytes.subarray(cursor, paddedEnd))
    }
    cursor = paddedEnd
  }
  const output = concat(chunks)
  const riffSize = output.length - 8
  output[4] = riffSize & 0xff
  output[5] = (riffSize >>> 8) & 0xff
  output[6] = (riffSize >>> 16) & 0xff
  output[7] = (riffSize >>> 24) & 0xff
  return output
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
    return stripJpeg(bytes, allowTruncated)
  }
  if (fileType === 'image/png') {
    if (!startsWith(bytes, PNG_SIGNATURE)) invalidMetadata()
    return stripPng(bytes, allowTruncated)
  }
  if (fileType === 'image/webp') return stripWebp(bytes, allowTruncated)
  return bytes
}
