import { zlibSync } from 'fflate'

const AFP_SAMPLE_RATE = 8_000
const FFT_SIZE = 2048
const HOP_SIZE = 160
const BIN_START = 25
const BIN_END = 1023
const NUM_BINS = BIN_END - BIN_START + 1
const LOG_FLOOR = 1.119_209_3e-6
const VERSION_STR = 'hyai_1.2.0_client_1.0.0'
const AES_KEY = '4B97221F27F02907'
const SUPPORTED_BUCKETS = [2, 3, 4, 6, 9, 12, 15] as const

export class AfpError extends Error {
  constructor(readonly code: 'afp_too_short' | 'afp_no_features', message: string) {
    super(message)
    this.name = 'AfpError'
  }
}

function fftInPlace(re: Float64Array, im: Float64Array): void {
  const n = re.length
  let j = 0
  for (let i = 1; i < n; i += 1) {
    let bit = n >> 1
    while ((j & bit) !== 0) {
      j ^= bit
      bit >>= 1
    }
    j ^= bit
    if (i < j) {
      const tmpRe = re[i]!
      re[i] = re[j]!
      re[j] = tmpRe
      const tmpIm = im[i]!
      im[i] = im[j]!
      im[j] = tmpIm
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1
    const angle = (-2 * Math.PI) / len
    const wLenRe = Math.cos(angle)
    const wLenIm = Math.sin(angle)
    for (let i = 0; i < n; i += len) {
      let wRe = 1
      let wIm = 0
      for (let k = 0; k < half; k += 1) {
        const uRe = re[i + k]!
        const uIm = im[i + k]!
        const bRe = re[i + k + half]!
        const bIm = im[i + k + half]!
        const vRe = bRe * wRe - bIm * wIm
        const vIm = bRe * wIm + bIm * wRe
        re[i + k] = uRe + vRe
        im[i + k] = uIm + vIm
        re[i + k + half] = uRe - vRe
        im[i + k + half] = uIm - vIm
        const nextWRe = wRe * wLenRe - wIm * wLenIm
        wIm = wRe * wLenIm + wIm * wLenRe
        wRe = nextWRe
      }
    }
  }
}

function downsample16kTo8k(samples: Int16Array): Float32Array {
  if (samples.length < 2) return new Float32Array()
  const taps = 15
  const half = 7
  const kernel = new Float64Array(taps)
  const fc = 0.225
  let sum = 0
  for (let i = 0; i < taps; i += 1) {
    const n = i - half
    const sinc = Math.abs(n) < 1e-9 ? 2 * fc : Math.sin(2 * Math.PI * fc * n) / (Math.PI * n)
    const win = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (taps - 1)))
    kernel[i] = sinc * win
    sum += kernel[i]!
  }
  for (let i = 0; i < taps; i += 1) kernel[i] = (kernel[i]! / sum)
  const outLength = Math.floor(samples.length / 2)
  const out = new Float32Array(outLength)
  for (let o = 0; o < outLength; o += 1) {
    const center = o * 2
    let acc = 0
    for (let k = 0; k < taps; k += 1) {
      const sourceIndex = Math.max(0, Math.min(samples.length - 1, center + k - half))
      acc += (samples[sourceIndex]! / 32768) * kernel[k]!
    }
    out[o] = acc
  }
  return out
}

function adaptClip8k(pcm: Float32Array): { clip: Float32Array; bucketSec: number } {
  const minSamples = Math.floor(AFP_SAMPLE_RATE * 1.6)
  if (pcm.length < minSamples) throw new AfpError('afp_too_short', 'Captured audio is too short')
  const maxSamples = AFP_SAMPLE_RATE * 16
  const slice = pcm.length > maxSamples ? pcm.subarray(pcm.length - maxSamples) : pcm
  const durationSec = slice.length / AFP_SAMPLE_RATE
  let bestBucket = 0
  let bestDiff = Number.POSITIVE_INFINITY
  for (const bucket of SUPPORTED_BUCKETS) {
    const diff = Math.abs(durationSec - bucket)
    if (diff <= 0.98 && (diff < bestDiff - 1e-6 || (Math.abs(diff - bestDiff) <= 1e-6 && bucket > bestBucket))) {
      bestBucket = bucket
      bestDiff = diff
    }
  }
  if (bestBucket > 0) return { clip: slice, bucketSec: bestBucket }
  for (const bucket of SUPPORTED_BUCKETS) {
    if (bucket > durationSec) {
      const targetSec = Math.max(bucket - 0.9, durationSec)
      const targetLength = Math.ceil(targetSec * AFP_SAMPLE_RATE)
      const padded = new Float32Array(targetLength)
      padded.set(slice)
      return { clip: padded, bucketSec: bucket }
    }
  }
  return { clip: slice, bucketSec: 15 }
}

function hammingWindow(): Float64Array {
  const window = new Float64Array(FFT_SIZE)
  for (let n = 0; n < FFT_SIZE; n += 1) {
    window[n] = 0.54 - 0.46 * Math.cos((2 * Math.PI * n) / (FFT_SIZE - 1))
  }
  return window
}

interface AfpPeak {
  bin: number
  frame: number
  level: number
}

function extractPeaks(pcm: Float32Array): AfpPeak[] {
  if (pcm.length < FFT_SIZE) throw new AfpError('afp_too_short', 'Captured audio is too short')
  const numFrames = Math.floor((pcm.length - FFT_SIZE) / HOP_SIZE) + 1
  if (numFrames < 5) throw new AfpError('afp_too_short', 'Captured audio is too short')
  const window = hammingWindow()
  const re = new Float64Array(FFT_SIZE)
  const im = new Float64Array(FFT_SIZE)
  const mat = new Float32Array(NUM_BINS * numFrames)
  let sum = 0
  for (let frame = 0; frame < numFrames; frame += 1) {
    const base = frame * HOP_SIZE
    for (let i = 0; i < FFT_SIZE; i += 1) {
      re[i] = pcm[base + i]! * window[i]!
      im[i] = 0
    }
    fftInPlace(re, im)
    for (let b = 0; b < NUM_BINS; b += 1) {
      const k = BIN_START + b
      const mag = Math.sqrt(re[k]! * re[k]! + im[k]! * im[k]!)
      const value = Math.log(Math.max(mag, LOG_FLOOR))
      mat[b * numFrames + frame] = value
      sum += value
    }
  }
  const mean = sum / mat.length
  for (let i = 0; i < mat.length; i += 1) mat[i] = mat[i]! - mean

  const candidates: Array<{ b: number; t: number; v: number }> = []
  for (let b = 1; b < NUM_BINS - 1; b += 1) {
    const prev = (b - 1) * numFrames
    const curr = b * numFrames
    const next = (b + 1) * numFrames
    let t = 1
    while (t + 1 < numFrames) {
      const v = mat[curr + t]!
      const neighbors = [
        mat[prev + t - 1]!, mat[prev + t]!, mat[prev + t + 1]!,
        mat[curr + t - 1]!, mat[curr + t + 1]!,
        mat[next + t - 1]!, mat[next + t]!, mat[next + t + 1]!,
      ]
      const isMax = v > 0 && neighbors.every((value) => v >= value) && neighbors.some((value) => v > value)
      if (isMax) {
        candidates.push({ b, t, v })
        t += 2
      } else {
        t += 1
      }
    }
  }

  const peaks: AfpPeak[] = []
  for (const candidate of candidates) {
    const b0 = Math.max(0, candidate.b - 10)
    const b1 = Math.min(NUM_BINS - 1, candidate.b + 10)
    const t0 = Math.max(0, candidate.t - 5)
    const t1 = Math.min(numFrames - 1, candidate.t + 5)
    let nbSum = 0
    let nbCount = 0
    for (let nb = b0; nb <= b1; nb += 1) {
      const row = nb * numFrames
      for (let nt = t0; nt <= t1; nt += 1) {
        nbSum += mat[row + nt]!
        nbCount += 1
      }
    }
    const nbMean = nbSum / Math.max(1, nbCount)
    if (!(nbMean > 2 || candidate.v - nbMean > 1)) continue

    const rb0 = Math.max(0, candidate.b - 30)
    const rb1 = Math.min(NUM_BINS - 1, candidate.b + 30)
    const rt0 = Math.max(0, candidate.t - 8)
    const rt1 = Math.min(numFrames - 1, candidate.t + 8)
    let suppressed = false
    for (let nb = rb0; nb <= rb1 && !suppressed; nb += 1) {
      const row = nb * numFrames
      for (let nt = rt0; nt <= rt1; nt += 1) {
        if (mat[row + nt]! > candidate.v) {
          suppressed = true
          break
        }
      }
    }
    if (!suppressed) peaks.push({ bin: candidate.b + BIN_START, frame: candidate.t, level: candidate.v })
  }
  if (peaks.length < 4) {
    throw new AfpError('afp_no_features', 'Not enough musical features detected')
  }
  peaks.sort((left, right) => left.frame - right.frame || left.bin - right.bin)
  return peaks
}

const AES_SBOX = new Uint8Array([
  0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
  0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
  0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
  0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
  0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
  0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
  0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
  0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
  0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
  0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
  0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
  0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
  0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
  0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
  0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
  0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16,
])
const AES_RCON = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36]

function xtime(value: number): number {
  return ((value << 1) ^ ((value & 0x80) ? 0x1b : 0)) & 0xff
}

function aesKeySchedule(key: Uint8Array): Uint8Array {
  const expanded = new Uint8Array(176)
  expanded.set(key)
  let bytesGenerated = 16
  let rconIndex = 0
  const temp = new Uint8Array(4)
  while (bytesGenerated < 176) {
    temp.set(expanded.subarray(bytesGenerated - 4, bytesGenerated))
    if (bytesGenerated % 16 === 0) {
      const first = temp[0]!
      temp[0] = AES_SBOX[temp[1]!]! ^ AES_RCON[rconIndex++]!
      temp[1] = AES_SBOX[temp[2]!]!
      temp[2] = AES_SBOX[temp[3]!]!
      temp[3] = AES_SBOX[first]!
    }
    for (let i = 0; i < 4 && bytesGenerated < 176; i += 1) {
      expanded[bytesGenerated] = expanded[bytesGenerated - 16]! ^ temp[i]!
      bytesGenerated += 1
    }
  }
  return expanded
}

export function aes128EncryptBlock(block: Uint8Array, key: Uint8Array): Uint8Array {
  if (block.length !== 16 || key.length !== 16) throw new Error('AES-128 requires 16-byte blocks and keys')
  const roundKeys = aesKeySchedule(key)
  const state = new Uint8Array(block)
  for (let i = 0; i < 16; i += 1) state[i] = state[i]! ^ roundKeys[i]!
  for (let round = 1; round <= 10; round += 1) {
    for (let i = 0; i < 16; i += 1) state[i] = AES_SBOX[state[i]!]!
    const shifted = new Uint8Array([
      state[0]!, state[5]!, state[10]!, state[15]!,
      state[4]!, state[9]!, state[14]!, state[3]!,
      state[8]!, state[13]!, state[2]!, state[7]!,
      state[12]!, state[1]!, state[6]!, state[11]!,
    ])
    state.set(shifted)
    if (round < 10) {
      for (let c = 0; c < 4; c += 1) {
        const offset = c * 4
        const a = state[offset]!
        const b = state[offset + 1]!
        const c1 = state[offset + 2]!
        const d = state[offset + 3]!
        const xor = a ^ b ^ c1 ^ d
        state[offset] = a ^ xor ^ xtime(a ^ b)
        state[offset + 1] = b ^ xor ^ xtime(b ^ c1)
        state[offset + 2] = c1 ^ xor ^ xtime(c1 ^ d)
        state[offset + 3] = d ^ xor ^ xtime(d ^ a)
      }
    }
    for (let i = 0; i < 16; i += 1) state[i] = state[i]! ^ roundKeys[round * 16 + i]!
  }
  return state
}

function encodeBase64(bytes: Uint8Array): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  let output = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!
    const b = i + 1 < bytes.length ? bytes[i + 1]! : 0
    const c = i + 2 < bytes.length ? bytes[i + 2]! : 0
    const triple = (a << 16) | (b << 8) | c
    output += alphabet[(triple >> 18) & 63]!
    output += alphabet[(triple >> 12) & 63]!
    output += i + 1 < bytes.length ? alphabet[(triple >> 6) & 63]! : '='
    output += i + 2 < bytes.length ? alphabet[triple & 63]! : '='
  }
  return output
}

class ByteWriter {
  private parts: Uint8Array[] = []
  private length = 0

  bytes(value: Uint8Array | number[]): void {
    const array = value instanceof Uint8Array ? value : new Uint8Array(value)
    this.parts.push(array)
    this.length += array.length
  }

  ascii(value: string): void {
    this.bytes(Array.from(value, (char) => char.charCodeAt(0) & 0x7f))
  }

  u32(value: number): void {
    this.bytes([value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff])
  }

  i32(value: number): void {
    this.u32(value >>> 0)
  }

  f32(value: number): void {
    const buffer = new ArrayBuffer(4)
    new DataView(buffer).setFloat32(0, value, true)
    this.bytes(new Uint8Array(buffer))
  }

  finish(): Uint8Array {
    const result = new Uint8Array(this.length)
    let offset = 0
    for (const part of this.parts) {
      result.set(part, offset)
      offset += part.length
    }
    return result
  }
}

export interface AfpFingerprintResult {
  fingerprint: string
  bucketSec: number
  peakCount: number
}

export function buildAfpFingerprint(samples16k: Int16Array): AfpFingerprintResult {
  const raw8k = downsample16kTo8k(samples16k)
  let peak = 0
  for (const sample of raw8k) peak = Math.max(peak, Math.abs(sample))
  if (peak > 1e-4 && peak < 0.25) {
    const gain = Math.min(32, 0.75 / peak)
    for (let i = 0; i < raw8k.length; i += 1) raw8k[i] = Math.max(-1, Math.min(1, raw8k[i]! * gain))
  }
  const { clip, bucketSec } = adaptClip8k(raw8k)
  const peaks = extractPeaks(clip)
  const versionBytes = new TextEncoder().encode(VERSION_STR)
  const writer = new ByteWriter()
  writer.u32(versionBytes.length)
  writer.bytes(versionBytes)
  writer.u32(0)
  writer.f32(0)
  writer.f32(clip.length / AFP_SAMPLE_RATE)
  writer.ascii('FPVER')
  writer.u32(versionBytes.length)
  writer.bytes(versionBytes)
  writer.ascii('Peak')
  writer.u32(peaks.length)
  for (const item of peaks) {
    writer.i32(item.bin)
    writer.i32(item.frame)
    writer.f32(item.level)
  }
  const compressed = zlibSync(writer.finish(), { level: 6 })
  const pad = 16 - (compressed.length % 16)
  const padded = new Uint8Array(compressed.length + pad)
  padded.set(compressed)
  padded.fill(pad, compressed.length)
  const key = new TextEncoder().encode(AES_KEY)
  const encrypted = new Uint8Array(padded.length)
  for (let offset = 0; offset < padded.length; offset += 16) {
    encrypted.set(aes128EncryptBlock(padded.subarray(offset, offset + 16), key), offset)
  }
  return { fingerprint: encodeBase64(encrypted), bucketSec, peakCount: peaks.length }
}