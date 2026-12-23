import jsQR from 'jsqr'
import { organizerColorContrast } from '../../../../../shared/organizer-colors'
import type { QrStylingOptions } from '../../../../../shared/tools/qrcode/types'
import { resolveQuietZoneCells } from './qr-engine'
import { getQrModuleCount } from './qr-toolkit-engine'
import type { MessageKey } from '../../../../../shared/locales/en-US'

/** ECC levels restore roughly this fraction of codewords; a logo larger than it breaks the code. */
const ECC_TOLERANCE: Record<string, number> = { L: 0.07, M: 0.15, Q: 0.25, H: 0.3 }

/** WCAG contrast under this value is where QR readers start failing on coloured codes. */
export const MIN_CONTRAST_RATIO = 3
/** ISO/IEC 18004's recommended minimum quiet zone. */
export const RECOMMENDED_QUIET_CELLS = 4
/** A printed module smaller than this stops being resolvable by typical phone cameras. */
export const MIN_MODULE_MM = 0.4
const PRINT_DPI = 300

function relativeLuminance(color: string): number | null {
  const hex = color.trim().match(/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/)
  if (!hex) return null
  const raw = hex[1].length === 3 ? hex[1].split('').map((c) => c + c).join('') : hex[1]
  const channels = [0, 2, 4].map((i) => parseInt(raw.slice(i, i + 2), 16) / 255)
  const linear = channels.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
}

export interface ScannabilityReport {
  ecc: string
  modules: number
  version: number
  quietCells: number
  /** Null means the pair is not two plain colours, which is unknown rather than a pass. */
  contrastRatio: number | null
  logoAreaRatio: number
  eccTolerance: number
  modulePx: number
  moduleMm: number
  /** True when the background is darker than the dots (reader support varies by app). */
  inverted: boolean
  /** True when a decorative effect rewrites module geometry and needs a real-device scan. */
  decorativeTransform: boolean
  /** True when a bitmap background sits behind the modules and color contrast is unknown. */
  backgroundImage: boolean
  issues: MessageKey[]
}

function hasDecorativeTransform(options: QrStylingOptions): boolean {
  const tk = options.toolkitOptions ?? {}
  if (tk.marginNoise && tk.marginNoiseSpace === 'none') return true
  if (tk.effect && tk.effect !== 'none') return true
  if (Math.abs(tk.transformPerspectiveX ?? 0) > 0.15 || Math.abs(tk.transformPerspectiveY ?? 0) > 0.15) {
    return true
  }
  return Boolean(tk.renderPointsType && tk.renderPointsType !== 'all')
}

const reportCache = new WeakMap<QrStylingOptions, Map<string, ScannabilityReport>>()

/**
 * Measures the code the way a reader will meet it: the contrast it has to resolve, the white border
 * around it, how much of the symbol the logo covers relative to what the chosen error correction can
 * afford, and how big one module ends up at the export size and in print. `printWidthMm` is the
 * physical width the code will be printed at; when omitted, the export is assumed to be printed at
 * 300 DPI. Results are memoised per options object because preview, info modal and fullscreen all
 * ask for the exact same report.
 */
export function assessScannability(
  options: QrStylingOptions,
  payload: string,
  exportSizePx: number,
  printWidthMm?: number
): ScannabilityReport {
  let byOptions = reportCache.get(options)
  if (!byOptions) {
    byOptions = new Map()
    reportCache.set(options, byOptions)
  }
  const cacheKey = `${payload}\u0000${exportSizePx}\u0000${printWidthMm ?? ''}`
  const cached = byOptions.get(cacheKey)
  if (cached) return cached
  const report = computeScannability(options, payload, exportSizePx, printWidthMm)
  byOptions.set(cacheKey, report)
  return report
}

function computeScannability(
  options: QrStylingOptions,
  payload: string,
  exportSizePx: number,
  printWidthMm?: number
): ScannabilityReport {
  const ecc = options.errorCorrectionLevel || 'Q'
  const modules = getQrModuleCount(payload || ' ', ecc)
  const quietCells = resolveQuietZoneCells(options.margin)
  const background = options.backgroundOptions?.color || '#ffffff'

  // A gradient can hide an unreadable stop, so the weakest pair of stops is the one that counts.
  const dotColors = [
    options.dotsOptions?.color,
    ...(options.dotsOptions?.gradient?.colorStops?.map((stop) => stop.color) || []),
  ].filter((color): color is string => Boolean(color))
  const pairs = dotColors
    .map((color) => organizerColorContrast(color, background))
    .filter((ratio): ratio is number => ratio !== null)
  const contrastRatio = pairs.length ? Math.min(...pairs) : null

  const logoRatio = options.logoOptions?.size ?? options.imageOptions?.sizeRatio ?? 0
  const hasLogo = Boolean(
    options.logoOptions?.src || options.logoOptions?.url || options.logoOptions?.dataUrl || options.logoOptions?.logoId
  )
  const logoAreaRatio = hasLogo ? logoRatio * logoRatio : 0
  const eccTolerance = ECC_TOLERANCE[ecc] ?? 0.15

  const totalCells = modules + quietCells * 2
  const modulePx = exportSizePx > 0 ? exportSizePx / totalCells : 0
  const moduleMm =
    printWidthMm && printWidthMm > 0
      ? printWidthMm / totalCells
      : (modulePx / PRINT_DPI) * 25.4

  const primaryDot = options.dotsOptions?.color || '#000000'
  const dotLum = relativeLuminance(primaryDot)
  const bgLum = relativeLuminance(background)
  const inverted = dotLum !== null && bgLum !== null && bgLum < dotLum
  const decorativeTransform = hasDecorativeTransform(options)
  const backgroundImage = Boolean(options.backgroundOptions?.image)

  const issues: MessageKey[] = []
  if (contrastRatio !== null && contrastRatio < MIN_CONTRAST_RATIO) issues.push('tools.qrcode.check.low_contrast')
  if (inverted) issues.push('tools.qrcode.check.inverted_colors')
  if (backgroundImage) issues.push('tools.qrcode.check.background_image')
  if (quietCells < RECOMMENDED_QUIET_CELLS) issues.push('tools.qrcode.check.small_quiet_zone')
  if (logoAreaRatio > eccTolerance) issues.push('tools.qrcode.check.logo_too_large')
  if (moduleMm < MIN_MODULE_MM) issues.push('tools.qrcode.check.small_module')
  if (decorativeTransform) issues.push('tools.qrcode.check.decorative_transform')

  return {
    ecc,
    modules,
    version: Math.round((modules - 17) / 4),
    quietCells,
    contrastRatio,
    logoAreaRatio,
    eccTolerance,
    modulePx,
    moduleMm,
    inverted,
    decorativeTransform,
    backgroundImage,
    issues,
  }
}

export type DecodeCheck = 'readable' | 'unreadable' | 'unknown'

/**
 * Decodes the rendered code with the same library the scanner uses. Returns 'unknown' rather than a
 * verdict when the pixel data cannot be read, so a surface never claims more than it measured.
 */
export function decodeRenderedCode(canvas: HTMLCanvasElement): DecodeCheck {
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx || !canvas.width || !canvas.height) return 'unknown'
  try {
    const image = ctx.getImageData(0, 0, canvas.width, canvas.height)
    const code = jsQR(image.data, image.width, image.height, { inversionAttempts: 'attemptBoth' })
    return code && code.data ? 'readable' : 'unreadable'
  } catch {
    return 'unknown'
  }
}
