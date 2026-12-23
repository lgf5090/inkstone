import { useEffect, useRef, useState } from 'react'
import { extractPaletteFromPixels } from '@shared/tools/color/quantize'
import { COLOR_ASSET_MAX_BYTES } from '@shared/tools/color/contract'
import type { PoeticColorInterpretation } from '@shared/tools/color/types'
import { t, type MessageKey } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'
import { useColorStudioStore } from '../store'

// Pre-packaged SVG sample image for quick testing
const SAMPLE_IMAGE_SVG = `data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400" viewBox="0 0 600 400"><defs><linearGradient id="g1" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="%23ff7e5f"/><stop offset="50%" stop-color="%23feb47b"/><stop offset="100%" stop-color="%2386a8e7"/></linearGradient><linearGradient id="g2" x1="0%" y1="100%" x2="100%" y2="0%"><stop offset="0%" stop-color="%232b5876"/><stop offset="100%" stop-color="%234e4376"/></linearGradient></defs><rect width="600" height="400" fill="url(%23g1)"/><circle cx="480" cy="120" r="80" fill="%23fbeeac" opacity="0.85"/><path d="M 0,280 Q 150,200 300,260 T 600,220 L 600,400 L 0,400 Z" fill="url(%23g2)"/><path d="M 0,330 Q 180,270 360,310 T 600,280 L 600,400 L 0,400 Z" fill="%231e3c72" opacity="0.9"/></svg>`

// The quantizer samples a histogram, not every pixel, so a larger bitmap buys nothing but decode time.
const EXTRACT_MAX_DIMENSION = 320

// The preview is held as a data URL in component state, so the picker stops where the server's asset
// endpoint stops instead of inventing a second ceiling.
const MAX_IMAGE_BYTES = COLOR_ASSET_MAX_BYTES

/** A refusal the panel can show: which message, and what it has to name to be useful. */
export interface ImageFileRejection {
  key: MessageKey
  params?: Record<string, string | number>
}

/**
 * Why a file cannot become an extraction source, or null when it can.
 *
 * `accept` is a filter the picker offers, not a check the app runs: a dragged-in file never passes through
 * it at all. Only raster formats the browser can decode without running a document are accepted — an SVG
 * from outside stays refused (the shipped sample is trusted, inline markup). The byte ceiling is what stops
 * a pathological drawing.
 */
const ALLOWED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

export function imageFileRejection(file: { type: string; size: number }): ImageFileRejection | null {
  if (!ALLOWED_IMAGE_TYPES.has(file.type)) return { key: 'tools.color.image.reject_not_image' }
  if (file.size > MAX_IMAGE_BYTES) {
    return {
      key: 'tools.color.image.reject_too_large',
      params: { max: Math.floor(MAX_IMAGE_BYTES / (1024 * 1024)) },
    }
  }
  return null
}

/**
 * State and side effects behind the image palette panel: file admission, decoding, extraction, naming,
 * saving and the poster modal flag. The view only renders what this hook returns.
 */
export function useImagePalette() {
  const [imageSrc, setImageSrc] = useState<string>(SAMPLE_IMAGE_SVG)
  const [maxColors, setMaxColors] = useState<number>(8)
  const [dominantColor, setDominantColor] = useState<string>('#ff7e5f')
  const [extractedPalette, setExtractedPalette] = useState<string[]>([])
  const [isExtracting, setIsExtracting] = useState<boolean>(false)
  const isInterpreting = useColorStudioStore((s) => s.isInterpretingColors)
  const [interpretations, setInterpretations] = useState<PoeticColorInterpretation[]>([])
  const [isPosterModalOpen, setIsPosterModalOpen] = useState<boolean>(false)
  const [isDragging, setIsDragging] = useState<boolean>(false)

  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  // The decoded picture, keyed by source: the count slider used to re-decode a multi-megabyte file once
  // per step, and a slow decode of an earlier image could answer after a later one.
  const decodedRef = useRef<{ src: string; data: ImageData } | null>(null)
  const requestIdRef = useRef(0)
  // Which pick is the latest one: a slow decode of an earlier file must not replace a later picture.
  const selectionRef = useRef(0)

  const savePalette = useColorStudioStore((s) => s.savePalette)
  const interpretColors = useColorStudioStore((s) => s.interpretColors)

  const decodeToPixels = async (src: string): Promise<ImageData | null> => {
    if (decodedRef.current?.src === src) return decodedRef.current.data

    const img = new Image()
    img.crossOrigin = 'anonymous'
    const loaded = await new Promise<HTMLImageElement | null>((resolve) => {
      img.onload = () => resolve(img)
      img.onerror = () => resolve(null)
      img.src = src
    })
    if (!loaded) return null

    const canvas = canvasRef.current || document.createElement('canvas')
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) return null

    // Constrain processing dimensions for performance
    const maxDim = EXTRACT_MAX_DIMENSION
    let w = img.naturalWidth || img.width
    let h = img.naturalHeight || img.height
    if (w > maxDim || h > maxDim) {
      if (w > h) {
        h = Math.round((h * maxDim) / w)
        w = maxDim
      } else {
        w = Math.round((w * maxDim) / h)
        h = maxDim
      }
    }

    canvas.width = w
    canvas.height = h
    ctx.drawImage(img, 0, 0, w, h)

    let data: ImageData
    try {
      data = ctx.getImageData(0, 0, w, h)
    } catch {
      // A picture from another origin taints the canvas; the sample and every local file do not.
      return null
    }
    decodedRef.current = { src, data }
    return data
  }

  const runExtraction = (src: string, colorCount: number) => {
    const requestId = ++requestIdRef.current
    setIsExtracting(true)
    void decodeToPixels(src).then((data) => {
      if (requestId !== requestIdRef.current) return
      if (!data) {
        setIsExtracting(false)
        useUi.getState().toast({ title: t('tools.color.toast.extract_failed'), tone: 'danger' })
        return
      }
      try {
        const result = extractPaletteFromPixels(data.data, colorCount)
        setDominantColor(result.dominant)
        setExtractedPalette(result.palette)
      } catch {
        useUi.getState().toast({ title: t('tools.color.toast.extract_failed'), tone: 'danger' })
      } finally {
        setIsExtracting(false)
      }
    })
  }

  const readImageFile = (file: File) => {
    const rejection = imageFileRejection(file)
    if (rejection) {
      useUi.getState().toast({ title: t(rejection.key, rejection.params), tone: 'danger' })
      return
    }
    const selection = ++selectionRef.current
    const reader = new FileReader()
    reader.onload = (event) => {
      const result = event.target?.result as string
      if (!result) return
      // Decode before swapping the preview: a file that cannot become pixels must leave the picture the
      // reader was already working with in place, and say why instead of failing silently.
      void decodeToPixels(result).then((data) => {
        if (selection !== selectionRef.current) return
        if (!data) {
          useUi.getState().toast({ title: t('tools.color.image.decode_failed'), tone: 'danger' })
          return
        }
        setImageSrc(result)
        setInterpretations([])
      })
    }
    reader.onerror = () => {
      if (selection !== selectionRef.current) return
      useUi.getState().toast({ title: t('tools.color.toast.extract_failed'), tone: 'danger' })
    }
    reader.readAsDataURL(file)
  }

  useEffect(() => {
    if (imageSrc) {
      runExtraction(imageSrc, maxColors)
    }
  }, [imageSrc, maxColors])

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (file) readImageFile(file)
    // The same file picked twice must re-run: without the reset the change event never fires.
    e.target.value = ''
  }

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault()
    setIsDragging(true)
  }

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault()
    setIsDragging(false)
  }

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault()
    setIsDragging(false)
    const file = e.dataTransfer.files?.[0]
    if (file) readImageFile(file)
  }

  const handleRequestInterpretations = async () => {
    const allColors = [dominantColor, ...extractedPalette]
    if (allColors.length === 0) return
    const result = await interpretColors(allColors)
    if (result) setInterpretations(result.items)
  }

  const handleSavePalette = async () => {
    const allColors = [dominantColor, ...extractedPalette]
    const items = allColors.map((hex) => {
      const found = interpretations.find((item) => item.hex.toLowerCase() === hex.toLowerCase())
      return {
        hex,
        name: found ? found.name : undefined,
      }
    })
    await savePalette(
      t('tools.color.image.palette_title'),
      items,
      'image',
      ['image-extract', 'palette'],
      t('tools.color.image.palette_desc'),
    )
  }

  return {
    imageSrc,
    maxColors,
    setMaxColors,
    dominantColor,
    extractedPalette,
    isExtracting,
    isInterpreting,
    interpretations,
    isPosterModalOpen,
    setIsPosterModalOpen,
    isDragging,
    fileInputRef,
    canvasRef,
    handleFileChange,
    handleDragOver,
    handleDragLeave,
    handleDrop,
    handleRequestInterpretations,
    handleSavePalette,
  }
}