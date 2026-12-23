import { ATTIRE_PRESETS } from '@shared/tools/id-photo/presets'
import type { IdPhotoAdjustOptions, IdPhotoExportFormat, IdPhotoSpec } from '@shared/tools/id-photo/types'
import { applyBackdropMatte, applyImageFilters, renderBackground } from './background-matting'
import { calculateOptimalCrop, type FaceBoundingBox } from './face-align'
import { clampCrop, rotatedBounds } from './framing'
import { estimateHeadBox } from './head-estimate'
import { applySharpening, applySkinSmoothing } from './retouch-pipeline'

export interface ExportedPhoto {
  dataUrl: string
  bytes: number
  targetMet: boolean
}

export function svgViewBoxAspect(svg: string): number {
  const box = /viewBox=["']\s*[-\d.]+\s+[-\d.]+\s+([\d.]+)\s+([\d.]+)/.exec(svg)
  const width = box ? Number(box[1]) : 0
  const height = box ? Number(box[2]) : 0
  if (!(width > 0) || !(height > 0)) return ATTIRE_FALLBACK_ASPECT
  return width / height
}

export function attireRect(
  frameWidth: number,
  frameHeight: number,
  scale: number,
  offsetX: number,
  offsetY: number,
  aspect: number,
): { x: number; y: number; width: number; height: number } {
  const width = frameWidth * scale
  const height = width / (aspect > 0 ? aspect : ATTIRE_FALLBACK_ASPECT)
  return {
    width,
    height,
    x: (frameWidth - width) / 2 + offsetX,
    y: frameHeight - height + offsetY,
  }
}

export function dataUrlByteLength(dataUrl: string): number {
  const comma = dataUrl.indexOf(',')
  const payload = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl
  const padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0
  return Math.max(0, Math.floor((payload.length * 3) / 4) - padding)
}

const ATTIRE_FALLBACK_ASPECT = 4 / 3
const MIN_JPEG_QUALITY = 0.3
const MAX_JPEG_QUALITY = 0.95
const QUALITY_SEARCH_STEPS = 4
const FACE_DETECT_MAX_EDGE = 480

const faceBoxCache = new WeakMap<object, Map<number, FaceBoundingBox | null>>()
const attireImageCache = new Map<string, Promise<HTMLImageElement | null>>()

function detectFaceBox(
  sourceKey: object,
  layer: HTMLImageElement | HTMLCanvasElement,
  layerWidth: number,
  layerHeight: number,
  rotation: number,
): FaceBoundingBox | undefined {
  let byRotation = faceBoxCache.get(sourceKey)
  if (!byRotation) {
    byRotation = new Map()
    faceBoxCache.set(sourceKey, byRotation)
  }
  const cached = byRotation.get(rotation)
  if (cached !== undefined) return cached ?? undefined

  let detected: FaceBoundingBox | null = null
  try {
    const scale = Math.min(1, FACE_DETECT_MAX_EDGE / Math.max(layerWidth, layerHeight))
    const sampleWidth = Math.max(1, Math.round(layerWidth * scale))
    const sampleHeight = Math.max(1, Math.round(layerHeight * scale))
    const sampleCanvas = document.createElement('canvas')
    sampleCanvas.width = sampleWidth
    sampleCanvas.height = sampleHeight
    const ctx = sampleCanvas.getContext('2d', { willReadFrequently: true })
    if (ctx) {
      ctx.drawImage(layer, 0, 0, sampleWidth, sampleHeight)
      const data = ctx.getImageData(0, 0, sampleWidth, sampleHeight).data
      const box = estimateHeadBox(data, sampleWidth, sampleHeight)
      if (box) {
        detected = {
          x: box.x / scale,
          y: box.y / scale,
          width: box.width / scale,
          height: box.height / scale,
        }
      }
    }
  } catch {
    // Head detection is a best-effort auto-framing hint; an unavailable 2D read falls back to centre crop.
    detected = null
  }
  byRotation.set(rotation, detected)
  return detected ?? undefined
}

function loadAttireImage(id: string, previewSvg: string): Promise<HTMLImageElement | null> {
  const cached = attireImageCache.get(id)
  if (cached) return cached
  const pending = new Promise<HTMLImageElement | null>((resolve) => {
    const img = new Image()
    const svgBlob = new Blob([previewSvg], { type: 'image/svg+xml;charset=utf-8' })
    const url = URL.createObjectURL(svgBlob)
    img.onload = () => {
      URL.revokeObjectURL(url)
      resolve(img)
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      resolve(null)
    }
    img.src = url
  })
  attireImageCache.set(id, pending)
  void pending.then((img) => {
    if (!img) attireImageCache.delete(id)
  })
  return pending
}

export class IdPhotoEngine {
  private lastMatteApplied = true

  constructor(
    private readonly spec: IdPhotoSpec,
    private readonly options: IdPhotoAdjustOptions,
  ) {}

  /** False when automatic backdrop matting refused the frame and kept the original background. */
  get matteApplied(): boolean {
    return this.lastMatteApplied
  }

  private requireContext(canvas: HTMLCanvasElement, what: string): CanvasRenderingContext2D {
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) {
      throw new Error(`Canvas 2D context unavailable while rendering ${what}`)
    }
    return ctx
  }

  private rotateSourceLayer(
    sourceImage: HTMLImageElement | HTMLCanvasElement,
  ): HTMLImageElement | HTMLCanvasElement {
    const rotation = this.options.rotation ?? 0
    if (!rotation) return sourceImage

    const sourceWidth = 'naturalWidth' in sourceImage ? sourceImage.naturalWidth : sourceImage.width
    const sourceHeight =
      'naturalHeight' in sourceImage ? sourceImage.naturalHeight : sourceImage.height

    const radians = (rotation * Math.PI) / 180
    const bounds = rotatedBounds(sourceWidth, sourceHeight, rotation)
    const layer = document.createElement('canvas')
    layer.width = bounds.width
    layer.height = bounds.height

    const ctx = this.requireContext(layer, 'the rotated source layer')
    ctx.translate(layer.width / 2, layer.height / 2)
    ctx.rotate(radians)
    ctx.drawImage(sourceImage, -sourceWidth / 2, -sourceHeight / 2)
    return layer
  }

  /**
   * Renders the ID photo onto an HTMLCanvasElement with target dimensions and full adjustments.
   */
  async renderCanvas(
    sourceImage: HTMLImageElement | HTMLCanvasElement,
    overrideWidth?: number,
    overrideHeight?: number,
  ): Promise<HTMLCanvasElement> {
    const targetWidth = overrideWidth ?? this.spec.widthPx
    const targetHeight = overrideHeight ?? this.spec.heightPx

    const layer = this.rotateSourceLayer(sourceImage)
    const layerWidth = 'naturalWidth' in layer ? layer.naturalWidth : layer.width
    const layerHeight = 'naturalHeight' in layer ? layer.naturalHeight : layer.height

    let cropX = this.options.cropX
    let cropY = this.options.cropY
    let cropW = this.options.cropWidth
    let cropH = this.options.cropHeight

    if (cropX === undefined || cropY === undefined || !cropW || !cropH) {
      const faceBox = detectFaceBox(
        sourceImage,
        layer,
        layerWidth,
        layerHeight,
        this.options.rotation ?? 0,
      )
      const optimal = calculateOptimalCrop(
        layerWidth,
        layerHeight,
        targetWidth,
        targetHeight,
        faceBox,
        (this.spec.faceRatioMin + this.spec.faceRatioMax) / 2,
      )
      cropX = optimal.cropX
      cropY = optimal.cropY
      cropW = optimal.cropWidth
      cropH = optimal.cropHeight
    } else {
      const bounded = clampCrop(
        { cropX, cropY, cropWidth: cropW, cropHeight: cropH },
        { width: layerWidth, height: layerHeight },
      )
      cropX = bounded.cropX
      cropY = bounded.cropY
      cropW = bounded.cropWidth
      cropH = bounded.cropHeight
    }

    const portrait = document.createElement('canvas')
    portrait.width = targetWidth
    portrait.height = targetHeight
    const portraitCtx = this.requireContext(portrait, 'the portrait layer')

    portraitCtx.drawImage(layer, cropX, cropY, cropW, cropH, 0, 0, targetWidth, targetHeight)

    applyImageFilters(portraitCtx, targetWidth, targetHeight, {
      brightness: this.options.brightness,
      contrast: this.options.contrast,
      whitening: this.options.whitening,
    })

    const matte = portraitCtx.getImageData(0, 0, targetWidth, targetHeight)
    applySkinSmoothing(matte.data, targetWidth, targetHeight, this.options.smoothness)
    applySharpening(matte.data, targetWidth, targetHeight, this.options.sharpness)
    this.lastMatteApplied = applyBackdropMatte({
      data: matte.data,
      width: targetWidth,
      height: targetHeight,
      feather: this.options.feathering,
    })
    portraitCtx.putImageData(matte, 0, 0)

    const canvas = document.createElement('canvas')
    canvas.width = targetWidth
    canvas.height = targetHeight
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      throw new Error('Canvas 2D context unavailable while compositing the ID photo')
    }

    renderBackground(
      ctx,
      targetWidth,
      targetHeight,
      this.options.bgColor,
      this.options.bgType === 'gradient',
      this.options.bgGradientEndColor,
    )

    ctx.drawImage(portrait, 0, 0)

    if (this.options.attireId) {
      await this.drawAttire(ctx, targetWidth, targetHeight)
    }

    return canvas
  }

  private async drawAttire(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
  ): Promise<void> {
    const attire = ATTIRE_PRESETS.find((a) => a.id === this.options.attireId)
    if (!attire) return
    const img = await loadAttireImage(attire.id, attire.previewSvg)
    if (!img) return
    const rect = attireRect(
      width,
      height,
      this.options.attireScale ?? 1,
      this.options.attireOffsetX ?? 0,
      this.options.attireOffsetY ?? 0,
      svgViewBoxAspect(attire.previewSvg),
    )
    ctx.drawImage(img, rect.x, rect.y, rect.width, rect.height)
  }

  async exportDataUrl(
    sourceImage: HTMLImageElement | HTMLCanvasElement,
    format: IdPhotoExportFormat = 'jpg',
    targetMaxKb?: number,
  ): Promise<ExportedPhoto> {
    return this.encodeCanvas(await this.renderCanvas(sourceImage), format, targetMaxKb)
  }

  encodeCanvas(
    canvas: HTMLCanvasElement,
    format: IdPhotoExportFormat = 'jpg',
    targetMaxKb?: number,
  ): ExportedPhoto {
    const mime = format === 'png' ? 'image/png' : format === 'webp' ? 'image/webp' : 'image/jpeg'

    if (format === 'png' || !targetMaxKb) {
      const dataUrl = canvas.toDataURL(mime, 0.92)
      const bytes = dataUrlByteLength(dataUrl)
      return { dataUrl, bytes, targetMet: !targetMaxKb || bytes <= targetMaxKb * 1024 }
    }

    const limitBytes = targetMaxKb * 1024
    let minQ = MIN_JPEG_QUALITY
    let maxQ = MAX_JPEG_QUALITY
    let bestUrl = canvas.toDataURL(mime, maxQ)

    for (let i = 0; i < QUALITY_SEARCH_STEPS; i++) {
      const midQ = (minQ + maxQ) / 2
      const candidate = canvas.toDataURL(mime, midQ)
      if (dataUrlByteLength(candidate) <= limitBytes) {
        bestUrl = candidate
        minQ = midQ
      } else {
        maxQ = midQ
      }
    }

    const bytes = dataUrlByteLength(bestUrl)
    return { dataUrl: bestUrl, bytes, targetMet: bytes <= limitBytes }
  }

  /**
   * Exports rendered photo as a downloadable Blob.
   */
  async exportBlob(
    sourceImage: HTMLImageElement | HTMLCanvasElement,
    format: IdPhotoExportFormat = 'jpg',
    targetMaxKb?: number,
  ): Promise<Blob> {
    return this.encodeBlob(await this.renderCanvas(sourceImage), format, targetMaxKb)
  }

  async encodeBlob(
    canvas: HTMLCanvasElement,
    format: IdPhotoExportFormat = 'jpg',
    targetMaxKb?: number,
  ): Promise<Blob> {
    const mime = format === 'png' ? 'image/png' : format === 'webp' ? 'image/webp' : 'image/jpeg'
    const encode = (quality: number) =>
      new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (blob) => {
            if (blob) resolve(blob)
            else reject(new Error('Canvas toBlob failed'))
          },
          mime,
          quality,
        )
      })

    if (!targetMaxKb || format === 'png') return encode(0.92)

    const limitBytes = targetMaxKb * 1024
    let minQ = MIN_JPEG_QUALITY
    let maxQ = MAX_JPEG_QUALITY
    const initial = await encode(maxQ)
    if (initial.size <= limitBytes) return initial

    let bestOk: Blob | null = null
    let smallestOver: Blob = initial
    for (let step = 0; step < QUALITY_SEARCH_STEPS; step++) {
      const midQ = (minQ + maxQ) / 2
      const candidate = await encode(midQ)
      if (candidate.size <= limitBytes) {
        bestOk = candidate
        minQ = midQ
      } else {
        if (candidate.size < smallestOver.size) smallestOver = candidate
        maxQ = midQ
      }
    }

    return bestOk ?? smallestOver
  }

  /**
   * Copies the photo to system clipboard.
   */
  async copyToClipboard(sourceImage: HTMLImageElement | HTMLCanvasElement): Promise<boolean> {
    try {
      const blob = await this.exportBlob(sourceImage, 'png')
      await navigator.clipboard.write([
        new ClipboardItem({
          'image/png': blob,
        }),
      ])
      return true
    } catch {
      return false
    }
  }
}
