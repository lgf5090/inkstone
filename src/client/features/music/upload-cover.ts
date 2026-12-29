/** Worker-aware cover normalization entry with a main-thread fallback for unsupported engines. */
import type { MusicMessageKey } from '@shared/music/i18n-keys'
import { prepareUploadCoverCore } from './upload-cover-core'
import { canUseUploadWorker, coverInWorker } from './upload-worker-client'
import { logger } from './logger'

export {
  MUSIC_COVER_MAX_EDGE,
  MUSIC_COVER_TARGET_BYTES,
  MUSIC_COVER_THUMB_EDGE,
  scaledCoverDimensions,
} from './upload-cover-core'

export async function prepareUploadCover(
  blob: Blob | null,
): Promise<{ blob: Blob | null; note: MusicMessageKey | null; thumb: Blob | null }> {
  if (blob && blob.size > 0 && canUseUploadWorker()) {
    try {
      return await coverInWorker(blob)
    } catch (error) {
      logger.warn('music/upload-cover', '[inkstone] Cover worker failed; normalizing on the main thread:', error)
    }
  }
  return prepareUploadCoverCore(blob)
}
