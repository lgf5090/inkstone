/** One selection uploads at most this many files; the rest wait for a second selection. */
export const MEDIA_UPLOAD_LIMIT = 20
/** MIME types the media library accepts; the picker and the library page share one list. */
export const MEDIA_ACCEPT = 'image/png,image/jpeg,image/gif,image/webp,image/avif,audio/*,video/*,application/pdf,text/plain,application/zip'

/**
 * The files one upload actually processes.
 *
 * The counter that drives the button's loading state comes from this same list, so a selection of
 * 21 files cannot leave a remainder on the counter after the loop has finished.
 */
export function uploadBatch(files: FileList | File[] | null): File[] {
  return files ? Array.from(files).slice(0, MEDIA_UPLOAD_LIMIT) : []
}