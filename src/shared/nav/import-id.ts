const ID_PART_OFFSETS = [0x811c9dc5, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35]

function hashPart(input: string, offset: number): string {
  let hash = offset >>> 0
  for (let index = 0; index < input.length; index++) {
    hash ^= input.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(36).padStart(7, '0')
}

export function importIdFactory(seed: string): () => string {
  let index = 0
  return () => {
    const input = `${seed}:${index++}`
    return ID_PART_OFFSETS.map((offset) => hashPart(input, offset)).join('').slice(0, 26)
  }
}

export async function importSeed(text: string): Promise<string> {
  const subtle = (globalThis as { crypto?: { subtle?: { digest(algorithm: string, data: Uint8Array): Promise<ArrayBuffer> } } }).crypto?.subtle
  if (subtle) {
    const digest = await subtle.digest('SHA-256', new TextEncoder().encode(text))
    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  }
  // A self-hosted instance may be opened over plain HTTP on a LAN, where SubtleCrypto is unavailable.
  return ID_PART_OFFSETS.map((offset) => hashPart(text, offset)).join('')
}
