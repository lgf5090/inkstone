/** Deterministic pseudo-random generator so a seed reproduces the same test profile. */

export interface Rng {
  next(): number
  int(min: number, max: number): number
  pick<T>(items: readonly T[]): T
  bool(): boolean
}

function xmur3(value: string): () => number {
  let h = 1779033703 ^ value.length
  for (let i = 0; i < value.length; i += 1) {
    h = Math.imul(h ^ value.charCodeAt(i), 3432918353)
    h = (h << 13) | (h >>> 19)
  }
  return () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507)
    h = Math.imul(h ^ (h >>> 13), 3266489909)
    return (h ^= h >>> 16) >>> 0
  }
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function createRng(seed: string): Rng {
  const seedFn = xmur3(seed)
  const next = mulberry32(seedFn())
  return {
    next,
    int(min, max) {
      if (!Number.isFinite(min) || !Number.isFinite(max)) return min
      const low = Math.ceil(Math.min(min, max))
      const high = Math.floor(Math.max(min, max))
      return low + Math.floor(next() * (high - low + 1))
    },
    pick(items) {
      if (items.length === 0) throw new Error('Cannot pick from an empty list')
      return items[Math.floor(next() * items.length)]
    },
    bool() {
      return next() >= 0.5
    },
  }
}

export function randomSeed(): string {
  const time = Date.now().toString(36)
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(8)
    crypto.getRandomValues(bytes)
    const tail = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
    return `addr_${time}_${tail}`
  }
  return `addr_${time}_${Math.random().toString(36).slice(2, 10)}`
}

export function deriveAddressSeed(base: string, index: number): string {
  return `${base}:${index}`
}

export function randomDigits(rng: Rng, count: number): string {
  let value = ''
  for (let i = 0; i < count; i += 1) value += String(rng.int(0, 9))
  return value
}

export function randomLetters(rng: Rng, count: number, alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'): string {
  let value = ''
  for (let i = 0; i < count; i += 1) value += alphabet[rng.int(0, alphabet.length - 1)]
  return value
}

export function pad2(value: number): string {
  return String(value).padStart(2, '0')
}
