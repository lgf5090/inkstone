/**
 * How much prose each spine item of an EPUB holds.
 *
 * Progress and percentages are shares of the reading, not shares of the spine: a one-page preface
 * and a forty-page chapter are not equal slices. The lengths are measured once at import — cheaply,
 * by stripping markup from each chapter's source — and stored beside the book so old records without
 * them simply fall back to equal weights.
 */
import type { ZipArchive } from './zip'

const HIDDEN_TEXT = /<(script|style|noscript|head)\b[^>]*>[\s\S]*?<\/\1>/gi
const TAGS = /<[^>]*>/g
const ENTITIES: Record<string, string> = {
  '&nbsp;': ' ', '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&apos;': "'",
}

/** Approximate visible prose length of one chapter's markup. */
export function proseLength(raw: string): number {
  let text = raw.replace(HIDDEN_TEXT, ' ')
  text = text.replace(TAGS, ' ')
  for (const [entity, replacement] of Object.entries(ENTITIES)) text = text.split(entity).join(replacement)
  return text.replace(/\s+/g, '').length
}

/**
 * One weight per spine item, in spine order; undefined when every chapter is empty (nothing useful to
 * weight by). A chapter that cannot be read counts as zero so the rest of the book still weighs fairly.
 */
export async function measureSpineWeights(archive: ZipArchive, hrefs: string[]): Promise<number[] | undefined> {
  if (!hrefs.length) return undefined
  let total = 0
  const weights: number[] = []
  for (const href of hrefs) {
    let weight = 0
    try {
      weight = proseLength(await archive.readText(href))
    } catch (err) {
      // An unreadable chapter has no measurable prose; the others still carry the weights.
      console.warn('[reading] could not measure chapter length', href, err)
    }
    weights.push(weight)
    total += weight
  }
  return total > 0 ? weights : undefined
}