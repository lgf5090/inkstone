import { NAV_LIMITS } from '@shared/nav/model'
import { navApi } from './api'

const IMPORT_CHUNK = NAV_LIMITS.importLinksPerRequest

export interface ImportCounts {
  imported: number
  skipped: number
  remapped: number
}

export interface ChunkedImportPlan {
  links: Parameters<typeof navApi.importBookmarks>[0]['links']
  categories: Parameters<typeof navApi.importBookmarks>[0]['categories']
  skipExisting: boolean
  semanticDedup: boolean
}

export async function runChunkedImport(
  plan: ChunkedImportPlan,
  startOffset: number,
  initialCounts: ImportCounts,
  onProgress: (counts: ImportCounts, nextOffset: number | null) => void,
): Promise<ImportCounts> {
  const counts = { ...initialCounts }
  onProgress(counts, plan.links.length ? startOffset : null)
  if (!plan.links.length) {
    if (plan.categories.length && startOffset === 0) await navApi.importBookmarks({ categories: plan.categories, links: [], skipExisting: plan.skipExisting, semanticDedup: plan.semanticDedup })
    return counts
  }
  for (let index = startOffset; index < plan.links.length; index += IMPORT_CHUNK) {
    const result = await navApi.importBookmarks({
      categories: index === 0 ? plan.categories : [],
      links: plan.links.slice(index, index + IMPORT_CHUNK),
      skipExisting: plan.skipExisting,
      semanticDedup: plan.semanticDedup,
    })
    counts.imported += result.imported
    counts.skipped += result.skipped
    counts.remapped += result.remapped
    const next = index + IMPORT_CHUNK
    onProgress(counts, next < plan.links.length ? next : null)
  }
  return counts
}
