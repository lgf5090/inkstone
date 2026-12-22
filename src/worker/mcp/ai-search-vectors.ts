/** Embedding response parsing, vector math and snippet helpers for MCP semantic search. */
import { toPlainText } from '@shared/markdown-utils'
import { truncateText } from '@shared/text-utils'

export const AI_EMBEDDING_DIMS = 1024

/** Handles both the `{ data: [{ embedding }] }` and `{ shape, data }` shapes. */
export function extractEmbedding(result: unknown): Float32Array {
  const data = (result as { data?: unknown } | null)?.data
  if (Array.isArray(data)) {
    const first = data[0] as { embedding?: unknown } | unknown[] | undefined
    if (first && typeof first === 'object' && !Array.isArray(first)) {
      const embedding = (first as { embedding?: unknown }).embedding
      if (Array.isArray(embedding)) return Float32Array.from(embedding as number[])
    } else if (Array.isArray(first)) {
      return Float32Array.from(first as number[])
    }
  }
  throw new Error('Unexpected embedding response shape')
}
export function extractEmbeddings(result: unknown, expected: number): Float32Array[] {
  const data = (result as { data?: unknown } | null)?.data
  if (Array.isArray(data) && data.length === expected) {
    return data.map((entry) => extractEmbedding({ data: [entry] }))
  }
  throw new Error('Unexpected embedding response shape')
}


export function encodeVector(vector: Float32Array): ArrayBuffer {
  return new Float32Array(vector).buffer
}

export function decodeVector(buffer: ArrayBuffer): Float32Array {
  const view = new Float32Array(buffer)
  return view.length === AI_EMBEDDING_DIMS ? view : view.slice(0, AI_EMBEDDING_DIMS)
}

export function vectorNorm(v: Float32Array): number {
  let sum = 0
  for (let i = 0; i < v.length; i++) {
    sum += v[i]! * v[i]!
  }
  return Math.sqrt(sum)
}

export function cosineSimilarityPrecomputed(
  a: Float32Array,
  normA: number,
  b: Float32Array,
  knownNormB?: number,
): number {
  if (normA === 0) return 0
  const length = Math.min(a.length, b.length)
  let dot = 0
  let normBSquare = 0
  for (let index = 0; index < length; index++) {
    dot += a[index]! * b[index]!
    if (knownNormB === undefined) normBSquare += b[index]! * b[index]!
  }
  const denominator = normA * (knownNormB ?? Math.sqrt(normBSquare))
  return denominator === 0 ? 0 : dot / denominator
}

export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  const normA = vectorNorm(a)
  return cosineSimilarityPrecomputed(a, normA, b)
}

export function semanticSnippet(excerpt: string, radius = 90): string {
  const plain = toPlainText(excerpt).replace(/\s+/g, ' ').trim()
  if (!plain) return ''
  return truncateText(plain, radius * 2) + (plain.length > radius * 2 ? '…' : '')
}
