import type { InknoteNoteMeta, InknotePage } from '@shared/inknote/types'

const COVER_RETRY_DELAY = 10_000
const COVER_RENDER_WIDTH = 160
const COVER_JPEG_QUALITY = 0.72

interface CoverAsset {
  id: string
  url: string
}

export function createCoverManager(
  upload: (noteId: string, blob: Blob) => Promise<CoverAsset>,
  onUploaded: (noteId: string, asset: CoverAsset) => void,
) {
  const attemptAt = new Map<string, number>()
  const contentVersion = new Map<string, number>()
  const inFlight = new Set<string>()

  return {
    async uploadFirstPageCover(noteId: string, note: InknoteNoteMeta, page: InknotePage, version: number): Promise<void> {
      const last = attemptAt.get(noteId) ?? 0
      if (contentVersion.get(noteId) === version || inFlight.has(noteId) || Date.now() - last < COVER_RETRY_DELAY) return
      attemptAt.set(noteId, Date.now())
      inFlight.add(noteId)
      try {
        const [{ renderPageToCanvas }, { fontStackFor }] = await Promise.all([
          import('./engine/renderer'),
          import('../../lib/inknote/text-layout'),
        ])
        const canvas = renderPageToCanvas(page.content, note.paper, {
          width: note.pageWidth,
          height: note.pageHeight,
          contentWidth: note.contentWidth,
          contentHeight: note.contentHeight,
        }, COVER_RENDER_WIDTH, fontStackFor('system'))
        if (!canvas) return
        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob((value) => resolve(value), 'image/jpeg', COVER_JPEG_QUALITY))
        if (!blob) return
        const asset = await upload(noteId, blob)
        contentVersion.set(noteId, version)
        onUploaded(noteId, asset)
      } catch (error) {
        console.warn('[inkstone] Could not build the note cover; the next save retries:', error)
      } finally {
        inFlight.delete(noteId)
      }
    },
  }
}
