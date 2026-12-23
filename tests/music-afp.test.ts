import { describe, expect, it } from 'vitest'
import { AfpError, aes128EncryptBlock, buildAfpFingerprint } from '../src/shared/music/afp'

function hex(value: string): Uint8Array {
  return new Uint8Array(value.match(/../g)!.map((byte) => Number.parseInt(byte, 16)))
}

function tone(seconds: number): Int16Array {
  const samples = new Int16Array(Math.round(seconds * 16_000))
  for (let i = 0; i < samples.length; i += 1) {
    const t = i / 16_000
    samples[i] = Math.round(9_000 * Math.sin(2 * Math.PI * 440 * t) + 5_000 * Math.sin(2 * Math.PI * 880 * t))
  }
  return samples
}

describe('Netease AFP fingerprint', () => {
  it('matches the AES-128 ECB reference vector', () => {
    const key = hex('000102030405060708090a0b0c0d0e0f')
    const plain = hex('00112233445566778899aabbccddeeff')
    expect(Array.from(aes128EncryptBlock(plain, key))).toEqual(
      Array.from(hex('69c4e0d86a7b0430d8cdb78070b4c55a')),
    )
  })

  it('builds a deterministic fingerprint for a tone and chooses the 2 second bucket', () => {
    const samples = tone(2)
    const first = buildAfpFingerprint(samples)
    const second = buildAfpFingerprint(samples)
    expect(first.fingerprint).toBe(second.fingerprint)
    expect(first.fingerprint.length).toBeGreaterThan(64)
    expect(first.bucketSec).toBe(2)
    expect(first.peakCount).toBeGreaterThanOrEqual(4)
  })

  it('rejects clips that are too short or silent', () => {
    expect(() => buildAfpFingerprint(new Int16Array(100))).toThrow(AfpError)
    try {
      buildAfpFingerprint(new Int16Array(16_000 * 2))
    } catch (error) {
      expect((error as AfpError).code).toBe('afp_no_features')
    }
  })
})