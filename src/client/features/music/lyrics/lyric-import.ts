export const MUSIC_LYRIC_IMPORT_MAX_BYTES = 256 * 1024

export function decodeLyricBytes(bytes: Uint8Array): string {
  if (bytes.byteLength === 0) throw new Error('music_lyric_empty')
  if (bytes.byteLength > MUSIC_LYRIC_IMPORT_MAX_BYTES) throw new Error('music_lyric_too_large')
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    try {
      return new TextDecoder('gb18030').decode(bytes)
    } catch {
      throw new Error('music_lyric_encoding')
    }
  }
}