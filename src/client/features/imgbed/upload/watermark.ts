import type { ImgbedWatermarkPosition, ImgbedWatermarkSettings } from '@shared/imgbed/settings'
import { t } from '../../../lib/i18n'

export function watermarkCoordinates(
  width: number,
  height: number,
  textWidth: number,
  textHeight: number,
  position: ImgbedWatermarkPosition,
  margin: number,
): { x: number; y: number } {
  const x = position === 'top-left' || position === 'bottom-left'
    ? margin
    : position === 'top-right' || position === 'bottom-right'
      ? width - textWidth - margin
      : (width - textWidth) / 2
  const y = position === 'top-left' || position === 'top-right'
    ? margin + textHeight
    : position === 'bottom-left' || position === 'bottom-right'
      ? height - margin
      : (height + textHeight) / 2
  return { x, y }
}

export async function applyUploadWatermark(file: File, settings: ImgbedWatermarkSettings): Promise<File> {
  const text = settings.text.trim()
  if (!settings.enabled || !text || !/^image\/(png|jpeg|webp)$/.test(file.type) || /\.gif$/i.test(file.name)) return file
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file)
  } catch {
    throw new Error(t('imgbed.error.watermark_failed'))
  }
  try {
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    const context = canvas.getContext('2d')
    if (!context) throw new Error(t('imgbed.error.watermark_failed'))
    context.drawImage(bitmap, 0, 0)
    const fontSize = Math.max(12, Math.min(settings.size, Math.floor(Math.min(canvas.width, canvas.height) / 6)))
    const margin = Math.max(8, Math.round(fontSize / 2))
    context.font = `600 ${fontSize}px system-ui, sans-serif`
    context.textBaseline = 'bottom'
    const metrics = context.measureText(text)
    const { x, y } = watermarkCoordinates(canvas.width, canvas.height, metrics.width, metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent, settings.position, margin)
    context.lineJoin = 'round'
    context.lineWidth = Math.max(2, Math.round(fontSize / 12))
    context.strokeStyle = 'rgba(0, 0, 0, 0.65)'
    context.fillStyle = `rgba(255, 255, 255, ${settings.opacity})`
    context.strokeText(text, x, y)
    context.fillText(text, x, y)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, file.type, 0.92))
    if (!blob) throw new Error(t('imgbed.error.watermark_failed'))
    return new File([blob], file.name, { type: file.type, lastModified: file.lastModified })
  } finally {
    bitmap.close()
  }
}
