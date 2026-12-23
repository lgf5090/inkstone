/** Accepted raster formats for the ID photo studio and batch tools. */
export const ID_PHOTO_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const
export const ID_PHOTO_IMAGE_ACCEPT = ID_PHOTO_IMAGE_TYPES.join(',')
export const ID_PHOTO_MAX_FILE_BYTES = 20 * 1024 * 1024
export const ID_PHOTO_MAX_IMAGE_EDGE = 6000

export type IdPhotoFileRejection = 'unsupported_type' | 'too_large'

export interface IdPhotoImageDimensions {
  width: number
  height: number
}

export function validateIdPhotoFile(file: Pick<File, 'type' | 'size'>): IdPhotoFileRejection | null {
  if (!(ID_PHOTO_IMAGE_TYPES as readonly string[]).includes(file.type)) return 'unsupported_type'
  if (file.size > ID_PHOTO_MAX_FILE_BYTES) return 'too_large'
  return null
}

/** Strips directory segments, control characters and filesystem-unsafe characters from a display/export name. */
export function sanitizeIdPhotoFileName(input: string): string {
  const base = input.replace(/^.*[\\/]/, '')
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[<>:"/\\|?*]+/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 80)
  return cleaned || 'photo'
}

/** Reads natural pixel dimensions from an image source without keeping the decoded image alive. */
export function probeImageDimensions(src: string): Promise<IdPhotoImageDimensions | null> {
  return new Promise((resolve) => {
    const img = new Image()
    img.onload = () => {
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        resolve({ width: img.naturalWidth, height: img.naturalHeight })
      } else {
        resolve(null)
      }
    }
    img.onerror = () => resolve(null)
    img.src = src
  })
}