/** Protocol constants, payload types and encoding helpers for the Tencent Weiyun driver. */
import { DriverError, driverEntryMime, type DriverEntry } from './contract'

export const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
export const REFERER = 'https://www.weiyun.com'
export const PAGE_SIZE = 500
export const MAX_PAGES = 50
export const UPLOAD_CHUNK_SIZE = 1024 * 1024

export type Protocol = 'weiyunQdisk' | 'weiyunQdiskClient' | 'weiyunFileLibClient' | 'preUpload' | 'upload'

export interface WeiyunFile {
  file_id: string
  filename: string
  file_size?: number
  file_mtime?: number | string
  file_ctime?: number | string
  pdir_key?: string
}

export interface WeiyunFolder {
  dir_key: string
  dir_name: string
  dir_mtime?: number | string
  dir_ctime?: number | string
  pdir_key?: string
}

export interface WeiyunFolderPath extends WeiyunFolder {
  pdir_key: string
}

export interface WeiyunListData {
  dir_list?: WeiyunFolder[]
  file_list?: WeiyunFile[]
  finish_flag?: boolean
}

export interface WeiyunDownload {
  download_url: string
  cookie_name?: string
  cookie_value?: string
}

export interface WeiyunUploadChannel {
  id: number
  offset: number
  len: number
}

export interface WeiyunPreUpload {
  file_exist?: boolean
  upload_key?: string
  ex?: string
  channel_list?: WeiyunUploadChannel[]
}

export interface WeiyunPieceResult {
  upload_state?: number
  channel?: WeiyunUploadChannel
}

export interface ResolvedFolder {
  dirKey: string
  pdirKey: string
  dirName: string
}

export interface WeiyunEnvelope {
  ret?: number
  msg?: string
  data?: unknown
  result?: unknown
}

export function modifiedAt(value?: number | string): number {
  const raw = typeof value === 'string' ? Number.parseInt(value, 10) : value
  if (!raw || !Number.isFinite(raw)) return 0
  return raw < 1e10 ? raw * 1000 : raw
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let index = 0; index < bytes.length; index += 1) {
    binary += String.fromCharCode(bytes[index]!)
  }
  return btoa(binary)
}

/** A pure-TS SHA-1 whose intermediate state is exposed for the FTN block manifest. */
export class IncrementalSha1 {
  private h0 = 0x67452301
  private h1 = 0xefcdab89
  private h2 = 0x98badcfe
  private h3 = 0x10325476
  private h4 = 0xc3d2e1f0
  private readonly block = new Uint8Array(64)
  private blockLength = 0
  private totalBytes = 0
  private readonly words = new Int32Array(80)

  update(data: Uint8Array): this {
    this.totalBytes += data.length
    let offset = 0
    while (offset < data.length) {
      const needed = 64 - this.blockLength
      const copy = Math.min(needed, data.length - offset)
      this.block.set(data.subarray(offset, offset + copy), this.blockLength)
      this.blockLength += copy
      offset += copy
      if (this.blockLength === 64) {
        this.process(this.block)
        this.blockLength = 0
      }
    }
    return this
  }

  private process(block: Uint8Array): void {
    const words = this.words
    for (let index = 0; index < 16; index += 1) {
      const at = index * 4
      words[index] =
        (block[at]! << 24) | (block[at + 1]! << 16) | (block[at + 2]! << 8) | block[at + 3]!
    }
    for (let index = 16; index < 80; index += 1) {
      words[index] = rotateLeft(
        words[index - 3]! ^ words[index - 8]! ^ words[index - 14]! ^ words[index - 16]!,
        1,
      )
    }

    let a = this.h0
    let b = this.h1
    let c = this.h2
    let d = this.h3
    let e = this.h4
    for (let index = 0; index < 80; index += 1) {
      let f: number
      let k: number
      if (index < 20) {
        f = (b & c) | (~b & d)
        k = 0x5a827999
      } else if (index < 40) {
        f = b ^ c ^ d
        k = 0x6ed9eba1
      } else if (index < 60) {
        f = (b & c) | (b & d) | (c & d)
        k = 0x8f1bbcdc
      } else {
        f = b ^ c ^ d
        k = 0xca62c1d6
      }
      const sum = (rotateLeft(a, 5) + f + e + k + words[index]!) | 0
      e = d
      d = c
      c = rotateLeft(b, 30)
      b = a
      a = sum
    }
    this.h0 = (this.h0 + a) | 0
    this.h1 = (this.h1 + b) | 0
    this.h2 = (this.h2 + c) | 0
    this.h3 = (this.h3 + d) | 0
    this.h4 = (this.h4 + e) | 0
  }

  stateHex(): string {
    let hex = ''
    for (const word of [this.h0, this.h1, this.h2, this.h3, this.h4]) {
      hex += (word & 0xff).toString(16).padStart(2, '0')
      hex += ((word >>> 8) & 0xff).toString(16).padStart(2, '0')
      hex += ((word >>> 16) & 0xff).toString(16).padStart(2, '0')
      hex += ((word >>> 24) & 0xff).toString(16).padStart(2, '0')
    }
    return hex
  }

  digestHex(): string {
    const clone = new IncrementalSha1()
    clone.h0 = this.h0
    clone.h1 = this.h1
    clone.h2 = this.h2
    clone.h3 = this.h3
    clone.h4 = this.h4
    clone.block.set(this.block)
    clone.blockLength = this.blockLength
    clone.totalBytes = this.totalBytes

    const padLength = clone.blockLength < 56 ? 56 - clone.blockLength : 120 - clone.blockLength
    const pad = new Uint8Array(padLength + 8)
    pad[0] = 0x80
    const hi = Math.floor(clone.totalBytes / 0x20000000)
    const lo = (clone.totalBytes * 8 & 0xffffffff) >>> 0
    const view = new DataView(pad.buffer, pad.byteOffset + padLength, 8)
    view.setUint32(0, hi, false)
    view.setUint32(4, lo, false)
    clone.update(pad)

    return [clone.h0, clone.h1, clone.h2, clone.h3, clone.h4]
      .map((word) => (word >>> 0).toString(16).padStart(8, '0'))
      .join('')
  }
}

export function rotateLeft(value: number, shift: number): number {
  return (value << shift) | (value >>> (32 - shift))
}

export function folderEntry(folder: WeiyunFolder): DriverEntry {
  return {
    name: folder.dir_name,
    kind: 'folder',
    size: 0,
    modifiedAt: modifiedAt(folder.dir_mtime ?? folder.dir_ctime),
    ref: folder.dir_key,
    mime: 'application/octet-stream',
  }
}

export function fileEntry(file: WeiyunFile): DriverEntry {
  return {
    name: file.filename,
    kind: 'file',
    size: Number(file.file_size) || 0,
    modifiedAt: modifiedAt(file.file_mtime ?? file.file_ctime),
    ref: file.file_id,
    mime: driverEntryMime(file.filename),
  }
}

export function retError(code: number, message: string, fallback: string): DriverError {
  const detail = message || fallback
  if (code === 401 || code === 403) return DriverError.auth(`Weiyun refused the cookie: ${detail}`)
  if (code === 404) return DriverError.notFound(detail)
  if (code === 429) return DriverError.rateLimited(detail)
  return DriverError.upstream(detail)
}

export function downloadStatusError(status: number): DriverError {
  if (status === 401 || status === 403) return DriverError.auth(`Weiyun refused the download (HTTP ${status})`)
  if (status === 404) return DriverError.notFound('The download address was not found (HTTP 404)')
  if (status === 429) return DriverError.rateLimited('The download was rate limited')
  return DriverError.upstream(`Weiyun download failed (HTTP ${status})`)
}

export function bodyOf(result: unknown): unknown {
  if (!result || typeof result !== 'object') return undefined
  const body = (result as { rsp_body?: { RspMsg_body?: unknown } }).rsp_body
  return body?.RspMsg_body
}
