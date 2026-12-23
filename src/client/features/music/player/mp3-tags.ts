export interface Mp3TagPayload {
  title: string
  artists: string
  album: string
  lyrics?: string
  cover?: { mime: string; data: Uint8Array }
}

const TEXT_ENCODING_UTF16_BOM = 0x01
const PICTURE_TYPE_FRONT_COVER = 0x03

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0)
  const result = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    result.set(part, offset)
    offset += part.byteLength
  }
  return result
}

function asciiBytes(value: string): Uint8Array {
  const bytes = new Uint8Array(value.length)
  for (let index = 0; index < value.length; index += 1) bytes[index] = value.charCodeAt(index) & 0x7f
  return bytes
}

function utf16Bytes(value: string): Uint8Array {
  const bytes = new Uint8Array(value.length * 2)
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    bytes[index * 2] = code & 0xff
    bytes[index * 2 + 1] = (code >> 8) & 0xff
  }
  return bytes
}

function utf16WithBom(value: string): Uint8Array {
  return concatBytes([new Uint8Array([0xff, 0xfe]), utf16Bytes(value)])
}

function synchsafe(size: number): Uint8Array {
  return new Uint8Array([
    (size >> 21) & 0x7f,
    (size >> 14) & 0x7f,
    (size >> 7) & 0x7f,
    size & 0x7f,
  ])
}

function frame(id: string, content: Uint8Array): Uint8Array {
  const header = new Uint8Array(10)
  header.set(asciiBytes(id), 0)
  header[4] = (content.byteLength >> 24) & 0xff
  header[5] = (content.byteLength >> 16) & 0xff
  header[6] = (content.byteLength >> 8) & 0xff
  header[7] = content.byteLength & 0xff
  return concatBytes([header, content])
}

function textFrame(id: string, value: string): Uint8Array {
  if (!value.trim()) return new Uint8Array()
  return frame(id, concatBytes([
    new Uint8Array([TEXT_ENCODING_UTF16_BOM]),
    utf16WithBom(value.trim()),
    new Uint8Array([0, 0]),
  ]))
}

function coverFrame(cover: Mp3TagPayload['cover']): Uint8Array {
  if (!cover || cover.data.byteLength === 0) return new Uint8Array()
  const mime = /^image\/(jpeg|png)$/i.test(cover.mime) ? cover.mime.toLowerCase() : 'image/jpeg'
  return frame('APIC', concatBytes([
    new Uint8Array([0x00]),
    asciiBytes(mime),
    new Uint8Array([0x00, PICTURE_TYPE_FRONT_COVER, 0x00]),
    cover.data,
  ]))
}

function lyricsFrame(lyrics: string | undefined): Uint8Array {
  if (!lyrics?.trim()) return new Uint8Array()
  return frame('USLT', concatBytes([
    new Uint8Array([TEXT_ENCODING_UTF16_BOM]),
    asciiBytes('xxx'),
    new Uint8Array([0xff, 0xfe, 0x00, 0x00]),
    utf16WithBom(lyrics.trim()),
  ]))
}

function existingId3Size(bytes: Uint8Array): number {
  if (bytes.byteLength < 10 || bytes[0] !== 0x49 || bytes[1] !== 0x44 || bytes[2] !== 0x33) return 0
  const size = ((bytes[6]! & 0x7f) << 21) | ((bytes[7]! & 0x7f) << 14) | ((bytes[8]! & 0x7f) << 7) | (bytes[9]! & 0x7f)
  const footer = (bytes[5]! & 0x10) !== 0 ? 10 : 0
  return Math.min(bytes.byteLength, 10 + size + footer)
}

export function stripExistingId3v2(bytes: Uint8Array): Uint8Array {
  return bytes.slice(existingId3Size(bytes))
}

export function buildId3v23Tag(payload: Mp3TagPayload): Uint8Array {
  const frames = [
    textFrame('TIT2', payload.title),
    textFrame('TPE1', payload.artists),
    textFrame('TALB', payload.album),
    coverFrame(payload.cover),
    lyricsFrame(payload.lyrics),
  ]
  const body = concatBytes(frames)
  const header = concatBytes([
    asciiBytes('ID3'),
    new Uint8Array([0x03, 0x00, 0x00]),
    synchsafe(body.byteLength),
  ])
  return concatBytes([header, body])
}

export function writeMp3Tags(bytes: Uint8Array, payload: Mp3TagPayload): Uint8Array {
  return concatBytes([buildId3v23Tag(payload), stripExistingId3v2(bytes)])
}

export function sniffCoverMime(bytes: Uint8Array): string {
  if (bytes.byteLength >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return 'image/png'
  }
  return 'image/jpeg'
}